/**
 * Snapshot replacement shared by every dataset applier.
 *
 * A snapshot lists the entities a dataset should contain. Applying it means:
 * 1. never delete an entity that still has an unsent local change (the snapshot predates it);
 * 2. map the remaining `data_entity_map` rows through the dataset's own delete function;
 * 3. upsert every entity in the snapshot (the caller does this, because only the domain knows how
 *    to materialise a payload).
 *
 * Steps 1–2 were copy-pasted into eleven appliers. Keeping the "do not delete pending rows" guard
 * here makes the data-loss rule single-sourced: a fix or a new exception only has to change this
 * file, not every dataset.
 */
import { and, eq, sql, type SQL } from 'drizzle-orm'
import { data_entity_map } from '../../../../database/schema/data-platform.ts'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { PgliteTransaction } from '../sync-store.ts'

/** One `data_entity_map` row of the dataset being replaced. */
export interface SnapshotRowRef {
  /** Portable identity shared by all devices. */
  syncId: string
  /** Local serial key or content hash, depending on the dataset. */
  localId: string
}

/**
 * Deletes the mapped rows that the snapshot no longer contains.
 *
 * @param deleteOne Domain-specific removal. It must tolerate rows that are already gone (snapshot
 *   application is retried after a crash).
 * @param mappedWhere Optional extra predicate for datasets that share `data_entity_map` with rows
 *   that are not entities of this applier (for example wiki directory mappings).
 */
export async function pruneSnapshotRows(
  tx: PgliteTransaction,
  dataset: DatasetId,
  entities: readonly RemoteChange[],
  deleteOne: (tx: PgliteTransaction, row: SnapshotRowRef) => Promise<void>,
  mappedWhere?: SQL
): Promise<void> {
  const present = new Set(entities.map((entity) => entity.entityId))

  // Never delete an entity that still has an unsent local change: the snapshot predates it.
  const pending = await tx.execute(sql`
    select entity_id from data_change
    where dataset = ${dataset} and state in ('pending', 'inflight')
  `)
  for (const row of pending.rows as Array<{ entity_id: string }>) {
    present.add(row.entity_id)
  }

  const datasetFilter = eq(data_entity_map.dataset, dataset)
  const mapped = await tx
    .select({ syncId: data_entity_map.sync_id, localId: data_entity_map.local_id })
    .from(data_entity_map)
    .where(mappedWhere ? and(datasetFilter, mappedWhere) : datasetFilter)

  for (const row of mapped) {
    if (present.has(row.syncId)) continue
    await deleteOne(tx, row)
  }
}
