import { and, desc, eq, gt, inArray, or, sql } from 'drizzle-orm'
import { withOrm, type Orm } from '../../orm'
import { file_change } from '../../schema'

/** File change record row (fields inferred from the schema) */
export type FileChangeRow = typeof file_change.$inferSelect

/** Input for inserting a change record (statistics and snapshot flags are computed by the caller) */
export interface FileChangeInsert {
  workspace_id: number
  path: string
  rel_path: string
  kind: FileChangeRow['kind']
  source: FileChangeRow['source']
  topic_id?: number | null
  call_id?: string | null
  status?: FileChangeRow['status']
  has_before: boolean
  has_after: boolean
  added: number
  removed: number
  before_bytes: number
  after_bytes: number
  note?: string | null
}

/** Insert a change record and return the full persisted row */
async function insertFileChange(input: FileChangeInsert): Promise<FileChangeRow> {
  return withOrm('insertFileChange', async (db: Orm) => {
    const [row] = await db
      .insert(file_change)
      .values({
        workspace_id: input.workspace_id,
        path: input.path,
        rel_path: input.rel_path,
        kind: input.kind,
        source: input.source,
        topic_id: input.topic_id ?? null,
        call_id: input.call_id ?? null,
        status: input.status ?? 'pending',
        has_before: input.has_before ? 1 : 0,
        has_after: input.has_after ? 1 : 0,
        added: input.added,
        removed: input.removed,
        before_bytes: input.before_bytes,
        after_bytes: input.after_bytes,
        note: input.note ?? null,
        // Records persisted directly in a "processed" state (e.g. review results) also record the processing time
        ...(input.status && input.status !== 'pending' ? { reviewed_at: sql`now()` } : {})
      })
      .returning()
    return row
  })
}

/**
 * All **reviewable** pending changes in a workspace (ascending by time, so the earliest can be used
 * for whole-file rollback).
 *
 * "Reviewable" is the same rule as `isReviewableChange` in file-change-core.ts, expressed in SQL so
 * bookkeeping-only rows (command-captured records without a before image, oversized/binary files)
 * never leave the database: they used to be fetched and filtered in JS, which made the query
 * unbounded as unreviewed trace rows accumulated. A hard LIMIT is a safety net; the ordered list is
 * still complete for any realistic review queue.
 */
async function listPendingChanges(workspaceId: number): Promise<FileChangeRow[]> {
  return withOrm('listPendingChanges', async (db: Orm) => {
    return db
      .select()
      .from(file_change)
      .where(
        and(
          eq(file_change.workspace_id, workspaceId),
          eq(file_change.status, 'pending'),
          or(
            and(eq(file_change.has_before, 1), eq(file_change.has_after, 1)),
            and(eq(file_change.kind, 'create'), eq(file_change.has_after, 1)),
            and(eq(file_change.kind, 'delete'), eq(file_change.has_before, 1))
          )
        )
      )
      .orderBy(file_change.id)
      .limit(2000)
  })
}

/** Change history for a file (descending, newest first) */
async function listFileChanges(filePath: string, limit = 60): Promise<FileChangeRow[]> {
  return withOrm('listFileChanges', async (db: Orm) => {
    return db
      .select()
      .from(file_change)
      .where(eq(file_change.path, filePath))
      .orderBy(desc(file_change.id))
      .limit(limit)
  })
}

/**
 * Persist the snapshot flags after the snapshot file was actually written.
 *
 * Kept as its own statement (instead of passing the flags to the insert) because the file write
 * happens after the row exists: the id is the snapshot file name. The caller must broadcast the
 * final flags, not the pre-write row (see file-history.ts).
 */
async function markFileChangeSnapshot(
  id: number,
  flags: { hasBefore: boolean; hasAfter: boolean }
): Promise<void> {
  await withOrm('markFileChangeSnapshot', async (db) => {
    await db
      .update(file_change)
      .set({ has_before: flags.hasBefore ? 1 : 0, has_after: flags.hasAfter ? 1 : 0 })
      .where(eq(file_change.id, id))
  })
}

/**
 * Mark only rows that are still `pending` as kept.
 *
 * The conditional status predicate is intentional: a stale renderer list (double click, another
 * window, a revert that already obsoleted the row) must not resurrect a processed record.
 * Returns how many rows actually changed.
 */
async function keepPendingChanges(ids: number[]): Promise<number> {
  if (ids.length === 0) return 0
  return withOrm('keepPendingChanges', async (db) => {
    const rows = await db
      .update(file_change)
      .set({ status: 'kept', reviewed_at: sql`now()` })
      .where(and(inArray(file_change.id, ids), eq(file_change.status, 'pending')))
      .returning({ id: file_change.id })
    return rows.length
  })
}

/**
 * Snapshot ids that pruning must never delete: anything still shown in the review queue or in the
 * kept history (a kept row is still revertible from "revert to here"). Only terminal rows
 * (`reverted`/`obsolete`) may be evicted.
 */
async function listProtectedSnapshotIds(): Promise<number[]> {
  return withOrm('listProtectedSnapshotIds', async (db) => {
    const rows = await db
      .select({ id: file_change.id })
      .from(file_change)
      .where(or(eq(file_change.status, 'pending'), eq(file_change.status, 'kept')))
    return rows.map((row) => row.id)
  })
}

/**
 * Case/separator-insensitive history lookup (Windows only fallback).
 *
 * Rows recorded before the canonical-path change may hold the model's casing (`/Src/App.tsx`
 * while the directory is `src`). The new recorder stores `realpath` casing, but history written
 * by older builds must stay reachable, otherwise the user sees "no history" for a file that was
 * edited before the upgrade.
 */
async function listFileChangesByPathKey(filePath: string, limit = 60): Promise<FileChangeRow[]> {
  const key = filePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return withOrm('listFileChangesByPathKey', async (db) => {
    return db
      .select()
      .from(file_change)
      .where(sql`lower(replace(${file_change.path}, '\\', '/')) = ${key}`)
      .orderBy(desc(file_change.id))
      .limit(limit)
  })
}

/** A single change record */
async function getFileChange(id: number): Promise<FileChangeRow | null> {
  return withOrm('getFileChange', async (db: Orm) => {
    const rows = await db.select().from(file_change).where(eq(file_change.id, id)).limit(1)
    return rows[0] ?? null
  })
}

/**
 * Batch-set review status (kept / reverted / obsolete).
 * Both revert and obsolete write reviewed_at: the timeline must show when a record was processed.
 */
async function markChangesStatus(ids: number[], status: FileChangeRow['status']): Promise<number> {
  if (ids.length === 0) return 0
  return withOrm('markChangesStatus', async (db: Orm) => {
    const reviewed = status === 'kept' || status === 'reverted' || status === 'obsolete'
    const rows = await db
      .update(file_change)
      .set({
        status,
        ...(reviewed ? { reviewed_at: sql`now()` } : {})
      })
      .where(inArray(file_change.id, ids))
      .returning({ id: file_change.id })
    return rows.length
  })
}

/**
 * Mark pending-review records on the same file that are "later than a given change" as obsolete.
 *
 * Revert means "go back to before this change": it discards all changes after it as well, so those
 * records can no longer be traced back individually (the file content is no longer their prior state).
 */
async function obsoleteChangesAfter(filePath: string, changeId: number): Promise<number> {
  return withOrm('obsoleteChangesAfter', async (db: Orm) => {
    const rows = await db
      .update(file_change)
      .set({ status: 'obsolete', reviewed_at: sql`now()` })
      .where(
        and(
          eq(file_change.path, filePath),
          gt(file_change.id, changeId),
          eq(file_change.status, 'pending')
        )
      )
      .returning({ id: file_change.id })
    return rows.length
  })
}

/** Pending-review changes for a file (ascending, earliest first) */
async function listPendingChangesOfFile(filePath: string): Promise<FileChangeRow[]> {
  return withOrm('listPendingChangesOfFile', async (db: Orm) => {
    return db
      .select()
      .from(file_change)
      .where(and(eq(file_change.path, filePath), eq(file_change.status, 'pending')))
      .orderBy(file_change.id)
  })
}

export interface RebaseFileChangePathsInput {
  oldPath: string
  newPath: string
  oldRelPath: string
  newRelPath: string
  isDirectory: boolean
}

/**
 * Move every change-history row of a renamed file (or everything below a renamed directory) to
 * the new path, keeping review badges and revert/apply targets attached to the renamed entry.
 */
async function rebaseFileChangePaths(input: RebaseFileChangePathsInput): Promise<number> {
  return withOrm('rebaseFileChangePaths', async (db) => {
    const separator = input.oldPath.includes('\\') ? '\\' : '/'
    const oldPrefix = `${input.oldPath}${separator}`
    const when = input.isDirectory
      ? sql`(${file_change.path} = ${input.oldPath} OR substr(${file_change.path}, 1, ${oldPrefix.length}) = ${oldPrefix})`
      : sql`${file_change.path} = ${input.oldPath}`
    const nextPath = input.isDirectory
      ? sql<string>`${input.newPath} || substr(${file_change.path}, ${input.oldPath.length + 1})`
      : sql<string>`${input.newPath}`
    const nextRelPath = input.isDirectory
      ? sql<string>`${input.newRelPath} || substr(${file_change.rel_path}, ${input.oldRelPath.length + 1})`
      : sql<string>`${input.newRelPath}`
    const rows = await db
      .update(file_change)
      .set({ path: nextPath, rel_path: nextRelPath })
      .where(when)
      .returning({ id: file_change.id })
    return rows.length
  })
}

/**
 * Mark pending-review rows of a deleted file (or below a deleted directory) as obsolete.
 *
 * The deleted target no longer exists, so keeping pending rows would leave badges and review
 * counts pointing at an invisible entry; the historical rows remain in the table.
 */
async function obsoletePendingFileChangesUnderPath(input: {
  workspaceId: number
  targetPath: string
  isDirectory: boolean
}): Promise<number[]> {
  return withOrm('obsoletePendingFileChangesUnderPath', async (db) => {
    const separator = input.targetPath.includes('\\') ? '\\' : '/'
    const prefix = `${input.targetPath}${separator}`
    const pathCondition = input.isDirectory
      ? sql`(${file_change.path} = ${input.targetPath} OR substr(${file_change.path}, 1, ${prefix.length}) = ${prefix})`
      : sql`${file_change.path} = ${input.targetPath}`
    const rows = await db
      .update(file_change)
      .set({ status: 'obsolete', reviewed_at: sql`now()` })
      .where(
        and(
          eq(file_change.workspace_id, input.workspaceId),
          eq(file_change.status, 'pending'),
          pathCondition
        )
      )
      .returning({ id: file_change.id })
    return rows.map((row) => row.id)
  })
}

export {
  insertFileChange,
  listPendingChanges,
  listFileChanges,
  listFileChangesByPathKey,
  listPendingChangesOfFile,
  getFileChange,
  markChangesStatus,
  markFileChangeSnapshot,
  keepPendingChanges,
  listProtectedSnapshotIds,
  obsoleteChangesAfter,
  rebaseFileChangePaths,
  obsoletePendingFileChangesUnderPath
}
