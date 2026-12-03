/**
 * Shared helpers for inbound entities that cannot be materialised yet.
 *
 * A remote change may arrive before the local rows it references exist (the datasets are pulled
 * independently, and a backup restore may list a referencing dataset first). Two kinds of state are
 * needed to survive that:
 *
 * 1. a **mapping marker** in `data_entity_map` whose `local_id` is `pending:<syncId>`, so the entity
 *    keeps its portable identity and a replay can find it again (the marker embeds the portable id
 *    because the table's primary key is `(dataset, local_id)` and several entities of one dataset
 *    can be deferred at the same time); and
 * 2. the **canonical payload** in `data_deferred_entity`, because a deferred entity cannot be
 *    reconstructed from the local key (message bodies are unbounded, unlike the small
 *    `notes.document-links` key that encodes its payload in the marker).
 *
 * The entity materialises as soon as its references resolve; the marker is then repointed at the
 * real local row and the deferred payload row is deleted. A tombstone for a still-deferred entity
 * removes both.
 */
import { sql } from 'drizzle-orm'
import type { PgliteTransaction } from '../sync-store.ts'

/** Prefix of the `data_entity_map.local_id` marker of an entity waiting for its references. */
export const DEFERRED_LOCAL_ID_PREFIX = 'pending:'

/** Marker local id of one deferred entity; unique per portable id within the dataset. */
export function deferredLocalId(syncId: string): string {
  return `${DEFERRED_LOCAL_ID_PREFIX}${syncId}`
}

/** True when a mapping's local id is the deferral marker instead of a real row key. */
export function isDeferredLocalId(localId: string): boolean {
  return localId.startsWith(DEFERRED_LOCAL_ID_PREFIX)
}

/** Reads the mapping of a portable entity id, or `null` when it has never been seen locally. */
export async function findEntityMapping(
  tx: PgliteTransaction,
  dataset: string,
  syncId: string
): Promise<string | null> {
  const rows = await tx.execute(sql`
    select local_id from data_entity_map
    where dataset = ${dataset} and sync_id = ${syncId}
    limit 1
  `)
  return (rows.rows as Array<{ local_id: string }>)[0]?.local_id ?? null
}

/**
 * Writes the mapping of a portable id to a local key.
 *
 * Re-pointing an existing mapping (a deferred marker becoming a real row, or a stale mapping after a
 * partial loss) is a repair, not a new identity, so any other local key holding this portable id is
 * removed first. The `(dataset, local_id)` upsert keeps the table to one row per local key.
 */
export async function ensureEntityMapping(
  tx: PgliteTransaction,
  dataset: string,
  localId: string,
  syncId: string
): Promise<void> {
  const current = await findEntityMapping(tx, dataset, syncId)
  if (current === localId) return
  if (current !== null) {
    await tx.execute(sql`
      delete from data_entity_map
      where dataset = ${dataset} and sync_id = ${syncId} and local_id <> ${localId}
    `)
  }
  await tx.execute(sql`
    insert into data_entity_map (dataset, local_id, sync_id)
    values (${dataset}, ${localId}, ${syncId})
    on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
  `)
}

/** Deletes one mapping row by its portable id (tombstone, corruption cleanup, snapshot removal). */
export async function deleteEntityMapping(
  tx: PgliteTransaction,
  dataset: string,
  syncId: string
): Promise<void> {
  await tx.execute(sql`
    delete from data_entity_map where dataset = ${dataset} and sync_id = ${syncId}
  `)
}

/**
 * Remembers a received but not-yet-materialisable entity: marker mapping plus its canonical payload.
 *
 * Re-deferring an entity that is already deferred overwrites the payload (the latest change wins),
 * so a burst of updates while a reference is missing converges on the newest value.
 */
export async function deferEntity(
  tx: PgliteTransaction,
  dataset: string,
  syncId: string,
  payload: string
): Promise<void> {
  await ensureEntityMapping(tx, dataset, deferredLocalId(syncId), syncId)
  await tx.execute(sql`
    insert into data_deferred_entity (dataset, sync_id, payload)
    values (${dataset}, ${syncId}, ${payload})
    on conflict (dataset, sync_id) do update set payload = excluded.payload
  `)
}

/** Reads the deferred canonical payload, or `null` when the entity is not deferred. */
export async function readDeferredPayload(
  tx: PgliteTransaction,
  dataset: string,
  syncId: string
): Promise<string | null> {
  const rows = await tx.execute(sql`
    select payload from data_deferred_entity
    where dataset = ${dataset} and sync_id = ${syncId}
    limit 1
  `)
  return (rows.rows as Array<{ payload: string }>)[0]?.payload ?? null
}

/** Drops the deferred payload row of an entity that has materialised or been deleted. */
export async function clearDeferredPayload(
  tx: PgliteTransaction,
  dataset: string,
  syncId: string
): Promise<void> {
  await tx.execute(sql`
    delete from data_deferred_entity where dataset = ${dataset} and sync_id = ${syncId}
  `)
}

/** Every deferred entity of one dataset, in insertion order. */
export async function listDeferredEntities(
  tx: PgliteTransaction,
  dataset: string
): Promise<Array<{ syncId: string; payload: string }>> {
  const rows = await tx.execute(sql`
    select sync_id, payload from data_deferred_entity
    where dataset = ${dataset}
    order by created_at, sync_id
  `)
  return (rows.rows as Array<{ sync_id: string; payload: string }>).map((row) => ({
    syncId: row.sync_id,
    payload: row.payload
  }))
}
