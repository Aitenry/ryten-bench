import * as fs from 'fs'
import * as path from 'path'
import { BrowserWindow } from 'electron'
import logger from 'electron-log'
import { safeSend } from '../safe-send'
import {
  getFileChange,
  insertFileChange,
  keepPendingChanges,
  listFileChanges,
  listFileChangesByPathKey,
  listPendingChanges,
  listPendingChangesOfFile,
  listProtectedSnapshotIds,
  markChangesStatus,
  markFileChangeSnapshot,
  obsoleteChangesAfter,
  obsoletePendingFileChangesUnderPath,
  rebaseFileChangePaths,
  type FileChangeRow
} from '../database/mapper/harness/file-change'
import { changeStats } from './line-diff'
import {
  canonicalPathFallback,
  inferChangeKind,
  isPathInsideKey,
  pathKey,
  snapshotSides,
  toChangeView,
  type ApplyReviewInput,
  type ApplyReviewResult,
  type ChangeContentResult,
  type ChangeSnapshot,
  type FileChangeKind,
  type FileChangeSource,
  type FileChangeStatus,
  type FileChangeView,
  type RevertChangeOptions,
  type RevertChangeResult
} from './file-change-core'

export type {
  ApplyReviewInput,
  ApplyReviewResult,
  ChangeContentResult,
  FileChangeView,
  FileChangesResult,
  KeepChangesResult,
  PendingChangesResult,
  RevertChangeOptions,
  RevertChangeResult
} from './file-change-core'

/**
 * File change history (the single entry point for "what did the model change, can it be
 * traced and rolled back").
 *
 * Why it exists: before this, every write the model made to the workspace was **invisible** —
 * the disk content changed, the editor tab still showed the old text, and the user could see
 * neither a diff nor a way to revert a change.
 *
 * Three hard constraints (from the user's own words: "every change must have a diff, it must
 * be traceable and revertible"):
 * 1. **Traceable**: every change writes one DB row (who, which tool, which session, when,
 *    +N −M); the text snapshots are stored on disk and only metadata and stats stay in the DB;
 * 2. **Revertible**: undo = write the pre-change snapshot back to disk; reverting a change
 *    also invalidates the changes after it (semantics of "go back to before that change",
 *    no three-way merge);
 * 3. **Unobtrusive**: no record when the content is unchanged; binary/oversized files record
 *    metadata only (`has_before=false`) and the UI honestly shows "cannot revert" instead of
 *    pretending.
 *
 * Snapshots live in userData rather than the workspace: the workspace is mounted as a virtual
 * '/', writing there would pollute the user's project and would also show up in the model's own
 * ls/glob results (the same consideration as tool-output-store).
 *
 * This module is the **only** writer of change records/snapshots (abstraction entry point); the
 * pure decisions (kind, reviewability, path identity, result shapes) live in
 * `./file-change-core.ts` so they can be unit-tested without electron/fs/db.
 */

/**
 * Total snapshot file limit (oldest by mtime are evicted, but **never** a snapshot referenced by
 * a pending or kept record — see pruneSnapshots).
 */
const MAX_SNAPSHOT_FILES = 3000
/** Minimum interval between pruning passes (the old code ran a full directory stat after every write) */
const PRUNE_INTERVAL_MS = 60_000
/** Time window (ms) for deciding "this disk change is a tool write just recorded" */
const RECENT_WRITE_WINDOW_MS = 4000

/**
 * Main process → renderer event channels (send-only, no ipcMain handlers).
 *
 * Channel names are always `harness:<original flat name>` (change review belongs to the "AI
 * assistant"); the renderer subscribes through the preload system bridge, so no whitelist
 * registration is needed.
 */
export const WORKSPACE_CHANGE_RECORDED = 'harness:workspace-change-recorded'
export const WORKSPACE_CHANGES_UPDATED = 'harness:workspace-changes-updated'

let historyRoot = ''
let lastPruneAt = 0

/** Configure the snapshot root directory (called on plugin install; empty string = snapshots disabled, all features fall back to "no snapshot") */
export function configureFileHistory(dir: string): void {
  historyRoot = dir
}

/* ── Path identity ────────────────────────────────────────────────────────── */

/**
 * Real on-disk casing for a file (Windows-safe path identity).
 *
 * The model may write `/Src/App.tsx` while the directory is `src`: the write succeeds on a
 * case-insensitive filesystem, but later lookups from the explorer use the real casing. Recording
 * the canonical path is what keeps the pending badge/history attached to the file the user opens.
 * For deleted files `realpath` fails, so resolve the nearest existing ancestor and keep the file
 * name as given.
 */
async function canonicalizePath(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath)
  try {
    return await fs.promises.realpath(resolved)
  } catch {
    try {
      const parent = await fs.promises.realpath(path.dirname(resolved))
      return path.join(parent, path.basename(resolved))
    } catch {
      return canonicalPathFallback(resolved)
    }
  }
}

/** POSIX-style path relative to the workspace root */
function toRelPath(workspaceRoot: string, realPath: string): string {
  const rel = path.relative(workspaceRoot, realPath)
  return rel.split(path.sep).join('/')
}

/* ── Recently-written dedupe ──────────────────────────────────────────────── */

/** Recently tool-written files (canonical path → timestamp); lets the file watcher dedupe so one write is not recorded twice */
const recentlyWritten = new Map<string, number>()

/** Mark "this path was just written by a tool" (called automatically inside recordFileChange) */
export function markPathWritten(realPath: string): void {
  recentlyWritten.set(pathKey(realPath), Date.now())
  if (recentlyWritten.size > 500) {
    const cutoff = Date.now() - RECENT_WRITE_WINDOW_MS
    for (const [key, ts] of recentlyWritten) {
      if (ts < cutoff) recentlyWritten.delete(key)
    }
  }
}

/** Whether this path was just written by a tool (the file watcher skips it to avoid duplicate records / refreshes) */
export function isRecentlyWritten(realPath: string): boolean {
  const key = pathKey(realPath)
  const ts = recentlyWritten.get(key)
  if (ts === undefined) return false
  if (Date.now() - ts > RECENT_WRITE_WINDOW_MS) {
    recentlyWritten.delete(key)
    return false
  }
  return true
}

/* ── Broadcasts ───────────────────────────────────────────────────────────── */

/** Payload of `workspace-changes-updated`: a coarse "refetch the affected surfaces" signal */
export interface ChangesUpdatedEvent {
  ids: number[]
  status?: FileChangeStatus
  path?: string
  /** Number of later changes invalidated by a revert */
  obsolete?: number
  /** Extra reason (e.g. snapshot eviction) so the UI can explain why a diff disappeared */
  reason?: 'snapshot-pruned'
}

/** Broadcast to all windows (renderers refresh tab content, diff views and explorer badges from it) */
function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) safeSend(win.webContents, channel, payload)
  }
}

/* ── Snapshots ────────────────────────────────────────────────────────────── */

function snapshotFile(id: number): string {
  return path.join(historyRoot, `${id}.json`)
}

/**
 * Write a snapshot atomically (tmp + rename) and return whether it actually succeeded.
 *
 * Non-atomic writes used to leave a truncated JSON after a crash; every read then failed and the
 * renderer silently fell back to an empty original ("whole file added"). The versioned payload
 * lets the reader tell "old/foreign format" apart from real content.
 */
async function writeSnapshot(snapshot: ChangeSnapshot): Promise<boolean> {
  if (!historyRoot) return false
  const target = snapshotFile(snapshot.changeId)
  const tmp = `${target}.tmp-${process.pid}`
  try {
    await fs.promises.mkdir(historyRoot, { recursive: true })
    await fs.promises.writeFile(tmp, JSON.stringify(snapshot), 'utf-8')
    await fs.promises.rename(tmp, target)
    return true
  } catch (err) {
    logger.warn('[FileHistory] Failed to write snapshot:', err)
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined)
    return false
  }
}

type SnapshotRead =
  | { ok: true; snapshot: ChangeSnapshot }
  | { ok: false; reason: 'snapshot-missing' | 'snapshot-corrupt' }

/** Read + validate one snapshot; every failure mode is explicit (never coerced to "empty content") */
async function readSnapshot(id: number): Promise<SnapshotRead> {
  if (!historyRoot) return { ok: false, reason: 'snapshot-missing' }
  try {
    const raw = await fs.promises.readFile(snapshotFile(id), 'utf-8')
    const parsed = JSON.parse(raw) as Partial<ChangeSnapshot>
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, reason: 'snapshot-corrupt' }
    }
    // Legacy snapshots (before versioning) were plain `{ before, after }` objects: accept them,
    // otherwise every pre-upgrade diff would suddenly report "snapshot corrupt".
    if (parsed.version === undefined && 'before' in parsed && 'after' in parsed) {
      return {
        ok: true,
        snapshot: {
          version: 1,
          changeId: id,
          workspaceId: 0,
          path: '',
          before: typeof parsed.before === 'string' ? parsed.before : null,
          after: typeof parsed.after === 'string' ? parsed.after : null
        }
      }
    }
    if (
      parsed.version !== 1 ||
      typeof parsed.changeId !== 'number' ||
      typeof parsed.workspaceId !== 'number' ||
      typeof parsed.path !== 'string' ||
      (parsed.before !== null && typeof parsed.before !== 'string') ||
      (parsed.after !== null && typeof parsed.after !== 'string')
    ) {
      return { ok: false, reason: 'snapshot-corrupt' }
    }
    return { ok: true, snapshot: parsed as ChangeSnapshot }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: false, reason: 'snapshot-missing' }
    }
    logger.warn('[FileHistory] Failed to read snapshot:', err)
    return { ok: false, reason: 'snapshot-corrupt' }
  }
}

/**
 * Snapshot total size control: beyond the limit, evict the oldest **terminal** snapshots.
 *
 * Pending/kept snapshots are never evicted: those are exactly the ones the user still needs for
 * review/revert. Eviction is throttled and broadcast, so the UI can say "diff no longer available
 * (storage cleanup)" instead of the record vanishing silently.
 */
async function pruneSnapshots(force = false, maxFilesOverride?: number): Promise<void> {
  if (!historyRoot) return
  const now = Date.now()
  if (!force && now - lastPruneAt < PRUNE_INTERVAL_MS) return
  lastPruneAt = now
  const maxFiles =
    typeof maxFilesOverride === 'number' && maxFilesOverride > 0
      ? maxFilesOverride
      : MAX_SNAPSHOT_FILES
  try {
    const names = await fs.promises.readdir(historyRoot)
    const jsonNames = names.filter((name) => name.endsWith('.json'))
    if (jsonNames.length <= maxFiles) return
    const stats = await Promise.all(
      jsonNames.map(async (name) => {
        const full = path.join(historyRoot, name)
        const st = await fs.promises.stat(full).catch(() => null)
        return { name, full, mtime: st?.mtimeMs ?? 0 }
      })
    )
    stats.sort((a, b) => a.mtime - b.mtime)
    const protectedIds = new Set(await listProtectedSnapshotIds())
    const toDrop = stats.filter((item) => {
      const id = Number(item.name.replace(/\.json$/, ''))
      return Number.isFinite(id) && !protectedIds.has(id)
    })
    const drop = toDrop.slice(0, Math.max(0, jsonNames.length - maxFiles))
    if (drop.length === 0) return
    const droppedIds: number[] = []
    for (const item of drop) {
      const id = Number(item.name.replace(/\.json$/, ''))
      await fs.promises.unlink(item.full).catch(() => undefined)
      if (Number.isFinite(id)) droppedIds.push(id)
    }
    if (droppedIds.length > 0) {
      logger.info(`[FileHistory] Pruned ${droppedIds.length} terminal snapshot(s)`)
      // The row keeps its history but loses the images; make it honestly non-reviewable.
      for (const id of droppedIds) {
        await markFileChangeSnapshot(id, { hasBefore: false, hasAfter: false }).catch(
          () => undefined
        )
      }
      broadcast(WORKSPACE_CHANGES_UPDATED, {
        ids: droppedIds,
        reason: 'snapshot-pruned'
      } satisfies ChangesUpdatedEvent)
    }
  } catch (err) {
    logger.warn('[FileHistory] Failed to prune snapshots:', err)
  }
}

/**
 * Run the snapshot eviction pass immediately (storage maintenance / offline tests).
 *
 * `maxFiles` overrides the production limit so tests do not have to create 3000 snapshot files; the
 * protection rule (never evict a snapshot referenced by a pending or kept change) is unchanged and
 * is what the regression test asserts.
 */
export async function pruneFileHistorySnapshots(force = true, maxFiles?: number): Promise<void> {
  await pruneSnapshots(force, maxFiles)
}

/* ── Recording ────────────────────────────────────────────────────────────── */

/** Input for recording one change */
export interface RecordFileChangeInput {
  workspaceId: number
  /** Workspace root directory (used to compute the relative path) */
  workspaceRoot: string
  /** Absolute file path */
  realPath: string
  /** Content before the change; null means the file did not exist before */
  before: string | null
  /** Content after the change; null means the file no longer exists (deleted) */
  after: string | null
  /**
   * Change kind. Inferred from existence before/after when omitted; changes captured by the
   * file watcher have no preceding snapshot and must pass kind explicitly, otherwise a
   * "modify" would be misjudged as a "create".
   */
  kind?: FileChangeKind
  source: FileChangeSource
  /** Initial review status; defaults to pending (model changes wait for user review by default) */
  status?: FileChangeStatus
  topicId?: number | null
  callId?: string | null
  note?: string | null
  /**
   * Precomputed diff size (optional).
   *
   * The tool write path (fs-backend) already has the before/after content in hand, and **the
   * card needs the same numbers**, so it computes once and passes them in and they are not
   * recomputed here; callers that do not pass them (file watcher, review save) compute via
   * `changeStats`, with exactly the same definition.
   */
  stats?: { added: number; removed: number; exact?: boolean }
}

/**
 * Deleting a file the model created and the user never reviewed has no net effect on the
 * workspace.
 *
 * The user report: four temporary test scripts were created for a check, then deleted. The
 * deletion was recorded as another pending change on top of the creation, so the file rows showed
 * "2x", the review queue kept growing, and the deleted files stayed "pending review" instead of
 * being cleaned up.
 *
 * Supersede the whole unreviewed create chain and record nothing: the file did not exist before
 * it, and it does not exist after. Once the user has **kept** any state of the file it is part of
 * the accepted tree, so a later deletion is a real change and must be recorded normally.
 */
async function supersedeUnreviewedCreateOnDelete(
  workspaceId: number,
  realPath: string
): Promise<boolean> {
  const exactPending = await listPendingChangesOfFile(realPath)
  // Windows: the model may delete `/src/App.tsx` while the create was recorded as `/src/app.tsx`
  // (or vice versa). realpath() cannot recover the on-disk casing of a file that is already gone,
  // so fall back to the case-insensitive history index.
  const fallbackPending =
    process.platform === 'win32'
      ? (await listFileChangesByPathKey(realPath)).filter(
          (row) => row.workspace_id === workspaceId && row.status === 'pending'
        )
      : []
  const pendingById = new Map(
    [...exactPending, ...fallbackPending].map((row) => [row.id, row] as const)
  )
  const pending = [...pendingById.values()]
    .filter((row) => row.workspace_id === workspaceId)
    .sort((a, b) => a.id - b.id)
  const first = pending[0]
  if (!first || first.kind !== 'create') return false

  const exactHistory = await listFileChanges(realPath)
  const fallbackHistory =
    process.platform === 'win32' ? await listFileChangesByPathKey(realPath) : []
  const historyById = new Map(
    [...exactHistory, ...fallbackHistory].map((row) => [row.id, row] as const)
  )
  const history = [...historyById.values()].filter((row) => row.workspace_id === workspaceId)
  if (history.some((row) => row.id >= first.id && row.status === 'kept')) return false

  const ids = pending.map((row) => row.id)
  try {
    await markChangesStatus(ids, 'obsolete')
  } catch (err) {
    logger.warn('[FileHistory] Failed to supersede the create records of a deleted file:', err)
    return false
  }
  broadcast(WORKSPACE_CHANGES_UPDATED, {
    ids,
    status: 'obsolete',
    path: realPath,
    obsolete: ids.length
  } satisfies ChangesUpdatedEvent)
  logger.info(
    `[FileHistory] Deleted an unreviewed new file; superseded ${ids.length} pending change(s): ${realPath}`
  )
  return true
}

/**
 * Record one file change.
 *
 * - Unchanged content (before === after) returns null immediately, producing no noise record;
 * - Deleting a file whose only changes are an **unreviewed** create chain records nothing: the
 *   create rows are marked obsolete instead (net-zero temporary file, see
 *   supersedeUnreviewedCreateOnDelete);
 * - Binary / oversized files record metadata only (has_before / has_after set to false);
 * - The snapshot is written **before** the flags are persisted, so the broadcast view carries the
 *   real `reviewable` flag (the old order computed it from the pre-write row, where it was always
 *   false, and the renderer then showed "ghost" pending entries for command records);
 * - On success, broadcast `workspace-change-recorded` to the renderer.
 */
export async function recordFileChange(
  input: RecordFileChangeInput
): Promise<FileChangeView | null> {
  const { before, after } = input
  if (before !== null && after !== null && before === after) return null

  const realPath = await canonicalizePath(input.realPath)
  const canonicalRoot = await canonicalizePath(input.workspaceRoot)
  const kind = inferChangeKind(before, after, input.kind)

  // A create + delete pair with no kept state in between is a no-op: clean up the pending create
  // instead of adding a second review entry for a file that never entered the workspace.
  if (kind === 'delete' && (await supersedeUnreviewedCreateOnDelete(input.workspaceId, realPath))) {
    markPathWritten(realPath)
    return null
  }

  const beforeText = before ?? ''
  const afterText = after ?? ''
  const beforeBytes = Buffer.byteLength(beforeText, 'utf-8')
  const afterBytes = Buffer.byteLength(afterText, 'utf-8')
  // Single source of truth: create/delete/modify semantics all live in changeStats (reuse it when the caller already computed)
  const detailed = input.stats
    ? { added: input.stats.added, removed: input.stats.removed, exact: input.stats.exact ?? true }
    : changeStats(before, after)
  const stats = { added: detailed.added, removed: detailed.removed }
  const exact = detailed.exact

  const sides = snapshotSides(kind, before, after)

  let row: FileChangeRow
  try {
    row = await insertFileChange({
      workspace_id: input.workspaceId,
      path: realPath,
      rel_path: toRelPath(canonicalRoot, realPath),
      kind,
      source: input.source,
      status: input.status ?? 'pending',
      topic_id: input.topicId ?? null,
      call_id: input.callId ?? null,
      has_before: false,
      has_after: false,
      added: stats.added,
      removed: stats.removed,
      before_bytes: beforeBytes,
      after_bytes: afterBytes,
      note: input.note ?? null
    })
  } catch (err) {
    logger.error('[FileHistory] Failed to write change record:', err)
    return null
  }

  markPathWritten(realPath)

  const wrote = await writeSnapshot({
    version: 1,
    changeId: row.id,
    workspaceId: input.workspaceId,
    path: realPath,
    before: sides.before ? before : null,
    after: sides.after ? after : null
  })
  const hasBefore = wrote && sides.before
  const hasAfter = wrote && sides.after
  if (wrote) {
    try {
      await markFileChangeSnapshot(row.id, { hasBefore, hasAfter })
    } catch (err) {
      // The row stays non-reviewable (no images) — honest, and the next read reports the
      // snapshot as missing instead of pretending the file was empty.
      logger.warn('[FileHistory] Failed to persist snapshot flags:', err)
    }
  }
  if (!wrote) {
    logger.warn(
      `[FileHistory] Change #${row.id} recorded without a snapshot (${input.source}); diff/revert unavailable`
    )
  }

  const view = toChangeView(
    {
      ...row,
      path: realPath,
      rel_path: toRelPath(canonicalRoot, realPath),
      has_before: hasBefore ? 1 : 0,
      has_after: hasAfter ? 1 : 0
    },
    exact
  )
  void pruneSnapshots()
  broadcast(WORKSPACE_CHANGE_RECORDED, view)
  return view
}

/* ── Queries ──────────────────────────────────────────────────────────────── */

/**
 * Pending-review changes of one workspace (ascending: earliest first, which is the reference
 * for whole-file rollback).
 *
 * **Only changes that can render a diff are returned** (see isReviewableChange): records captured
 * by the watcher during command execution or missing snapshots are still stored for traceability
 * but are excluded from this list — otherwise the user would see "it says changed, but opening
 * it shows no diff". `rootDir` additionally scopes the list to the active workspace directory.
 */
export async function listWorkspacePendingChanges(
  workspaceId: number,
  rootDir?: string
): Promise<FileChangeView[]> {
  const rows = await listPendingChanges(workspaceId)
  // Canonicalize the root too: the workspace path in settings can be an 8.3/short or differently
  // cased path while recorded paths are realpath-cased, and a raw prefix compare would silently
  // drop every pending change.
  const root = rootDir ? await canonicalizePath(rootDir) : undefined
  return rows
    .map((row) => toChangeView(row))
    .filter((view) => view.reviewable && (!root || isPathInsideKey(root, view.path)))
}

/** Change history of a single file (newest first) */
export async function listFileChangeHistory(
  filePath: string,
  limit = 60
): Promise<FileChangeView[]> {
  const canonical = await canonicalizePath(filePath)
  let rows = await listFileChanges(canonical, limit)
  // Legacy rows may predate the canonical-path recorder: on Windows their casing can differ.
  if (rows.length === 0 && process.platform === 'win32') {
    rows = await listFileChangesByPathKey(canonical, limit)
  }
  return rows.map((row) => toChangeView(row))
}

/**
 * Keep change-history rows attached after the explorer renames a file or directory.
 *
 * Returns the number of rebased rows. The broadcast (when anything moved) asks renderers to
 * refetch pending badges; paths outside the renamed branch are untouched.
 */
export async function rebaseFileHistoryPaths(
  workspaceRoot: string,
  oldPath: string,
  newPath: string,
  isDirectory: boolean
): Promise<number> {
  const [canonicalRoot, canonicalOld, canonicalNew] = await Promise.all([
    canonicalizePath(workspaceRoot),
    canonicalizePath(oldPath),
    canonicalizePath(newPath)
  ])
  const count = await rebaseFileChangePaths({
    oldPath: canonicalOld,
    newPath: canonicalNew,
    oldRelPath: toRelPath(canonicalRoot, canonicalOld),
    newRelPath: toRelPath(canonicalRoot, canonicalNew),
    isDirectory
  })
  if (count > 0) {
    broadcast(WORKSPACE_CHANGES_UPDATED, {
      ids: []
    } satisfies ChangesUpdatedEvent)
    logger.info(
      `[FileHistory] Rebased ${count} change record(s): ${canonicalOld} -> ${canonicalNew}`
    )
  }
  return count
}

/**
 * Clear pending-review badges for an entry the user deleted from the explorer.
 *
 * The rows stay for traceability as `obsolete`; only pending records of the active workspace
 * under the deleted path are touched.
 */
export async function obsoleteFileHistoryUnderPath(
  workspaceId: number,
  targetPath: string,
  isDirectory: boolean
): Promise<number> {
  // The caller already scoped the delete to the active workspace; canonicalize the target so it
  // matches recorded row paths (POSIX realpath / Windows casing).
  const canonicalTarget = await canonicalizePath(targetPath)
  const ids = await obsoletePendingFileChangesUnderPath({
    workspaceId,
    targetPath: canonicalTarget,
    isDirectory
  })
  if (ids.length > 0) {
    broadcast(WORKSPACE_CHANGES_UPDATED, {
      ids,
      status: 'obsolete'
    } satisfies ChangesUpdatedEvent)
    logger.info(
      `[FileHistory] Obsoleted ${ids.length} pending change(s) under deleted path: ${canonicalTarget}`
    )
  }
  return ids.length
}

/** Read the before/after content of one change (for the diff view) */
export async function readFileChangeContent(id: number): Promise<ChangeContentResult> {
  const row = await getFileChange(id)
  if (!row) return { available: false, reason: 'record-missing' }
  const read = await readSnapshot(id)
  if (!read.ok) return { available: false, reason: read.reason }
  return { available: true, before: read.snapshot.before, after: read.snapshot.after }
}

/* ── Review actions ───────────────────────────────────────────────────────── */

/** Pending changes of one file, oldest first (canonical path comparison) */
async function pendingOfFile(workspaceId: number, filePath: string): Promise<FileChangeView[]> {
  // listWorkspacePendingChanges is workspace-wide; filter by canonical path identity, not raw strings
  const key = pathKey(filePath)
  const all = await listWorkspacePendingChanges(workspaceId)
  return all.filter((view) => pathKey(view.path) === key).sort((a, b) => a.id - b.id)
}

/** Review: keep (no disk change, only clear the pending-review flag) */
export async function keepFileChanges(ids: number[]): Promise<number> {
  const count = await keepPendingChanges(ids)
  if (count > 0) {
    broadcast(WORKSPACE_CHANGES_UPDATED, { ids, status: 'kept' } satisfies ChangesUpdatedEvent)
  }
  return count
}

/** Read the current disk content; `undefined` means the read failed for a reason other than ENOENT */
async function readCurrentOrNull(filePath: string): Promise<string | null | undefined> {
  try {
    return await fs.promises.readFile(filePath, 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    return undefined
  }
}

/**
 * Review: revert one change (back to the content before it).
 *
 * - Later pending-review changes to the same file are invalidated too (`obsolete`);
 * - Reverting a `create` change = delete the file; otherwise = write `before` back to disk;
 * - **Conflict check**: unless `force`, a modify/delete-revert refuses to overwrite content that
 *   no longer matches the recorded `after` image, and a create-revert refuses to delete a file
 *   the user has changed since. This used to be a silent data-loss path;
 * - Returns typed errors so the UI can offer "overwrite anyway / keep my version".
 */
export async function revertFileChange(
  id: number,
  options: RevertChangeOptions = {}
): Promise<RevertChangeResult> {
  const row = await getFileChange(id)
  if (!row) return { ok: false, code: 'not-found' }
  const content = await readFileChangeContent(id)
  if (!content.available) return { ok: false, code: 'no-snapshot' }

  const canRevertCreate = row.kind === 'create'
  if (!canRevertCreate && content.before === null) return { ok: false, code: 'no-snapshot' }
  if (canRevertCreate && (row.has_after !== 1 || content.after === null)) {
    // Without the after image we cannot prove the file is still the created version; deleting it
    // would be unrecoverable.
    return { ok: false, code: 'no-snapshot' }
  }

  const current = await readCurrentOrNull(row.path)
  if (current === undefined) return { ok: false, code: 'write-failed' }

  if (!options.force) {
    if (canRevertCreate) {
      if (current === null) return { ok: false, code: 'not-found' }
      if (current !== content.after) return { ok: false, code: 'file-changed' }
    } else if (row.kind === 'delete') {
      if (current !== null) return { ok: false, code: 'file-changed' }
    } else if (current === null) {
      return { ok: false, code: 'file-changed' }
    } else if (content.after === null) {
      // No after image (oversized/binary): the current content cannot be verified against the
      // record, so overwriting requires an explicit force.
      return { ok: false, code: 'file-changed' }
    } else if (current !== content.after) {
      return { ok: false, code: 'file-changed' }
    }
  }

  try {
    if (row.kind === 'create') {
      await fs.promises.rm(row.path, { force: true })
      markPathWritten(row.path)
    } else {
      await fs.promises.mkdir(path.dirname(row.path), { recursive: true })
      await fs.promises.writeFile(row.path, content.before ?? '', 'utf-8')
      markPathWritten(row.path)
    }
  } catch (err) {
    logger.error('[FileHistory] Failed to revert:', err)
    return { ok: false, code: 'write-failed', message: (err as Error).message }
  }

  await markChangesStatus([id], 'reverted')
  const obsolete = await obsoleteChangesAfter(row.path, id)
  broadcast(WORKSPACE_CHANGES_UPDATED, {
    ids: [id],
    status: 'reverted',
    path: row.path,
    obsolete
  } satisfies ChangesUpdatedEvent)
  logger.info(
    `[FileHistory] Reverted change #${id} (${row.rel_path}), invalidated ${obsolete} later change(s)`
  )
  return {
    ok: true,
    path: row.path,
    content: row.kind === 'create' ? null : (content.before ?? ''),
    deleted: row.kind === 'create'
  }
}

/**
 * Persist the "diff review result": write the content the user selected back to the file and mark
 * **only the reviewed changes** as kept.
 *
 * `changeIds` is the set the diff view actually displayed (normally the latest pending change
 * plus any older ones the user explicitly inspected); unseen newer changes stay pending instead
 * of being silently blessed. A synthetic `review` record documents what the review left on disk.
 */
export async function applyReviewChange(
  workspaceId: number,
  workspaceRoot: string,
  input: ApplyReviewInput
): Promise<ApplyReviewResult> {
  const realPath = await canonicalizePath(input.filePath)
  const canonicalRoot = await canonicalizePath(workspaceRoot)
  if (!isPathInsideKey(canonicalRoot, realPath)) {
    return { ok: false, code: 'invalid-path' }
  }
  const pending = await pendingOfFile(workspaceId, realPath)
  const reviewed =
    input.changeIds && input.changeIds.length > 0
      ? pending.filter((view) => input.changeIds!.includes(view.id))
      : pending
  const latest = pending.length > 0 ? pending[pending.length - 1] : null

  const current = await readCurrentOrNull(realPath)
  try {
    await fs.promises.mkdir(path.dirname(realPath), { recursive: true })
    await fs.promises.writeFile(realPath, input.content, 'utf-8')
    markPathWritten(realPath)
  } catch (err) {
    logger.error('[FileHistory] Failed to apply review result:', err)
    return { ok: false, code: 'write-failed', message: (err as Error).message }
  }

  // Record the review write itself (traceability): the review result is a change too.
  if (current !== undefined && current !== input.content) {
    await recordFileChange({
      workspaceId,
      workspaceRoot: canonicalRoot,
      realPath,
      before: current,
      after: input.content,
      source: 'review',
      status: 'kept',
      topicId: latest?.topicId ?? null,
      callId: latest?.callId ?? null,
      note: 'review'
    })
  }
  if (reviewed.length > 0) await keepFileChanges(reviewed.map((view) => view.id))
  return { ok: true }
}

/** Record a "review result write" (kept status; retained for callers that only need the record) */
export async function recordReviewWrite(input: {
  workspaceId: number
  workspaceRoot: string
  realPath: string
  before: string | null
  after: string | null
  topicId?: number | null
  callId?: string | null
}): Promise<void> {
  await recordFileChange({ ...input, source: 'review', status: 'kept' })
}
