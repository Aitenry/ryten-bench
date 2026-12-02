/**
 * Reads of the `data_forgotten` tombstone table, shared by the sync store (which must skip inbound
 * upserts) and the local synced-entity adapter (which writes the markers).
 *
 * The helpers take a transaction handle so a caller can check a whole page/snapshot inside the
 * same transaction that applies it: the forgotten set and the applied cursor can never disagree.
 */
import { and, eq } from 'drizzle-orm'
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'
import { data_forgotten } from '../../../database/schema/data-platform.ts'
import type { PgliteTransaction } from './sync-store.ts'

/** True when the entity was forgotten locally and must not be resurrected by a pull. */
export async function isEntityForgotten(
  tx: PgliteTransaction,
  dataset: DatasetId,
  syncId: string
): Promise<boolean> {
  const rows = await tx
    .select({ syncId: data_forgotten.sync_id })
    .from(data_forgotten)
    .where(and(eq(data_forgotten.dataset, dataset), eq(data_forgotten.sync_id, syncId)))
    .limit(1)
  return rows.length > 0
}

/** Every forgotten entity id of one dataset, for filtering a snapshot in one query. */
export async function forgottenEntityIds(
  tx: PgliteTransaction,
  dataset: DatasetId
): Promise<Set<string>> {
  const rows = await tx
    .select({ syncId: data_forgotten.sync_id })
    .from(data_forgotten)
    .where(eq(data_forgotten.dataset, dataset))
  return new Set(rows.map((row) => row.syncId))
}
