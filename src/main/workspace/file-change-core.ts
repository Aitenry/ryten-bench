import * as path from 'path'

/**
 * Pure helpers and the shared result contract of the file-change review pipeline.
 *
 * Why this module exists: change recording, the pending list, the review IPC and the diff view
 * all need the same few decisions — what kind of change is this, can it be shown/reverted, what
 * does the renderer receive, how are paths compared. They used to live inline in
 * `file-history.ts` (which imports electron/fs/db and therefore cannot be unit-tested) and in the
 * IPC handler, so each caller re-derived them slightly differently. They now live here, with
 * **no fs / electron / database imports**, so `tests/file-change-core.test.mts` can exercise them
 * directly.
 *
 * `file-history.ts` remains the single service entry point that performs IO; this module only
 * decides.
 */

/* ── Domain types ─────────────────────────────────────────────────────────── */

export type FileChangeKind = 'create' | 'modify' | 'delete'
export type FileChangeStatus = 'pending' | 'kept' | 'reverted' | 'obsolete'
export type FileChangeSource = 'write_file' | 'edit_file' | 'execute' | 'external' | 'review'

/** Change view consumed by the renderer (preload transparently forwards it via the IPC bridge) */
export interface FileChangeView {
  id: number
  /** Workspace that owns the change (used by the renderer to ignore cross-workspace events) */
  workspaceId: number
  /** Absolute path (used as the tab key and for explorer highlighting) */
  path: string
  /** Workspace-relative path (for display + ownership checks) */
  relPath: string
  kind: FileChangeKind
  source: FileChangeSource
  status: FileChangeStatus
  topicId: number | null
  callId: string | null
  added: number
  removed: number
  /** Rough estimate (`exact === false` in the record); the UI should mark such numbers as approximations */
  exact: boolean
  beforeBytes: number
  afterBytes: number
  hasBefore: boolean
  hasAfter: boolean
  /**
   * Whether this change has **comparable content** (i.e. the diff view can render something).
   *
   * This is the class of bug the user reported on 2026-09-23: "some files clearly did not
   * change, yet the page says they changed and opening them shows no diff" — records captured
   * by the file watcher during command execution have **no preceding snapshot**
   * (`has_before=false`), so they carry a pending-review badge in the explorer but open to
   * just "cannot revert". Such records are downgraded to **bookkeeping only** (excluded from
   * the review queue) and the broadcast payload carries the same honest flag so the renderer can
   * filter live events too.
   */
  reviewable: boolean
  createdAt: string | null
  reviewedAt: string | null
}

/**
 * `changed` marks a synchronous historical change: the value was written by something outside the
 * async record pipeline (e.g. the user's own save) and is shown in the record list, but never
 * enters the pending-review queue.
 */
export type SnapshotRole = 'before' | 'after'

/** Snapshot file JSON. Versioned so a future format change can be detected instead of silently
 * producing a fake "whole file added" diff (the old reader cast JSON blindly). */
export interface ChangeSnapshot {
  version: 1
  changeId: number
  workspaceId: number
  path: string
  before: string | null
  after: string | null
}

/* ── Snapshot policy ──────────────────────────────────────────────────────── */

/** Per-side snapshot character limit: beyond this only metadata is recorded */
export const MAX_SNAPSHOT_CHARS = 1_200_000

/** Structural subset of a change row used by the pure view mapping */
export interface ChangeRowLike {
  id: number
  workspace_id: number
  path: string
  rel_path: string
  kind: FileChangeKind
  source: FileChangeSource
  status: FileChangeStatus
  topic_id: number | null
  call_id: string | null
  has_before: number
  has_after: number
  added: number
  removed: number
  before_bytes: number
  after_bytes: number
  created_at: string | null
  reviewed_at: string | null
}

/** Infer create/modify/delete when the caller did not pass an explicit kind */
export function inferChangeKind(
  before: string | null,
  after: string | null,
  explicit?: FileChangeKind
): FileChangeKind {
  if (explicit) return explicit
  if (before === null && after !== null) return 'create'
  if (after === null) return 'delete'
  return 'modify'
}

/** Whether one side can be stored in a snapshot at all */
export function isSnapshotableText(text: string | null): boolean {
  return text !== null && text.length <= MAX_SNAPSHOT_CHARS && !text.includes('\u0000')
}

/**
 * Which snapshot sides to store for a change.
 *
 * Deletes never have an after image, creates never have a before image (their diff is the whole
 * file as an addition); a modify stores whichever sides are snapshotable. A side that exceeds the
 * limit keeps `has_*=false`, and `isReviewable` then honestly excludes the record from review.
 */
export function snapshotSides(
  kind: FileChangeKind,
  before: string | null,
  after: string | null
): { before: boolean; after: boolean } {
  return {
    before: kind !== 'create' && isSnapshotableText(before),
    after: kind !== 'delete' && isSnapshotableText(after)
  }
}

/**
 * Whether this record can render a diff in the review UI.
 *
 * Criterion (prefer fewer prompts over a badge that opens to nothing):
 * - Has both sides → renderable (the normal write_file / edit_file / review case);
 * - Create with an after image → renderable (the whole content is an addition);
 * - Delete with a before image → renderable (the whole content is a removal);
 * - Everything else (captured by the watcher during command execution, snapshot pruned,
 *   binary/oversized file had no snapshot) → **not renderable**: such records are still stored
 *   for traceability, but never pollute the review queue or show a fake badge.
 */
export function isReviewableChange(args: {
  kind: FileChangeKind
  hasBefore: boolean
  hasAfter: boolean
}): boolean {
  const { kind, hasBefore, hasAfter } = args
  if (hasBefore && hasAfter) return true
  if (kind === 'create' && hasAfter) return true
  if (kind === 'delete' && hasBefore) return true
  return false
}

/** row (plus the flags actually persisted) → renderer view */
export function toChangeView(row: ChangeRowLike, exact = true): FileChangeView {
  const hasBefore = row.has_before === 1
  const hasAfter = row.has_after === 1
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    path: row.path,
    relPath: row.rel_path,
    kind: row.kind,
    source: row.source,
    status: row.status,
    topicId: row.topic_id ?? null,
    callId: row.call_id ?? null,
    added: row.added,
    removed: row.removed,
    exact,
    beforeBytes: row.before_bytes,
    afterBytes: row.after_bytes,
    hasBefore,
    hasAfter,
    reviewable: isReviewableChange({ kind: row.kind, hasBefore, hasAfter }),
    createdAt: row.created_at ?? null,
    reviewedAt: row.reviewed_at ?? null
  }
}

/* ── Path identity ────────────────────────────────────────────────────────── */

/**
 * Canonical comparison key for an absolute path: resolved, forward slashes, case-folded on
 * Windows. The change table stores the **real on-disk casing** (the service calls `realpath` when
 * recording), so history/review lookups compare canonical keys instead of raw strings — the old
 * code compared exact strings, which silently lost badges/history when the model wrote
 * `/Src/App.tsx` while the directory is `src`, or after a storage-root move.
 */
export function pathKey(value: string): string {
  const resolved = path.resolve(value).replace(/\\/g, '/')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** Whether `target` is `root` or inside it (canonical comparison) */
export function isPathInsideKey(root: string, target: string): boolean {
  const r = pathKey(root)
  const t = pathKey(target)
  return t === r || t.startsWith(r.endsWith('/') ? r : `${r}/`)
}

/**
 * Best-effort canonical path for a file that may already be gone (use before recording).
 * When the file exists, callers should prefer `fs.realpath` first and fall back to this.
 */
export function canonicalPathFallback(filePath: string): string {
  return path.resolve(filePath)
}

/* ── Shared result contract (main → renderer) ─────────────────────────────── */

/** Before/after content of one change. A missing snapshot is explicit, never silently empty. */
export type ChangeContentResult =
  | { available: true; before: string | null; after: string | null }
  | {
      available: false
      reason: 'record-missing' | 'snapshot-missing' | 'snapshot-corrupt' | 'error'
    }

/** Review result of "revert this change" */
export type RevertChangeResult =
  | { ok: true; path: string; content: string | null; deleted: boolean }
  | {
      ok: false
      code: 'not-found' | 'no-snapshot' | 'file-changed' | 'write-failed'
      message?: string
    }

/** Review result of "write the per-hunk review result" */
export type ApplyReviewResult =
  | { ok: true }
  | { ok: false; code: 'invalid-path' | 'write-failed' | 'not-pending'; message?: string }

/** Review result of "keep" */
export type KeepChangesResult =
  | { ok: true; count: number }
  | { ok: false; message?: string }

/** Pending-list result (an error must be distinguishable from "nothing pending") */
export type PendingChangesResult =
  | { ok: true; changes: FileChangeView[] }
  | { ok: false; message?: string }

/** Per-file history result */
export type FileChangesResult =
  | { ok: true; changes: FileChangeView[] }
  | { ok: false; message?: string }

/** Payload for `workspace-apply-review` (the diff view passes the ids it actually displayed) */
export interface ApplyReviewInput {
  filePath: string
  content: string
  /**
   * Pending change ids the user actually reviewed. Only these are marked kept; changes the UI did
   * not show stay pending instead of being silently blessed.
   */
  changeIds?: number[]
}

/** Options for `workspace-change-revert` */
export interface RevertChangeOptions {
  /** Overwrite a file that no longer matches the recorded `after` snapshot (user confirmed) */
  force?: boolean
}
