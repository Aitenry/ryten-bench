/**
 * PGlite implementation of the `SyncedEntityStore` port (per-item removal and its list read model).
 *
 * ## Forget transaction
 *
 * One transaction performs every local half of "remove one synced item":
 * 1. the outbox tombstone is recorded (same `ChangeRecorder` the mapper delete path uses);
 * 2. the domain row is removed through the dataset applier, which is the single place that knows
 *    what deleting an entity means (documents also delete their body and graph references);
 * 3. the identity mapping is restored as a tombstone: the applier drops it on delete, but a
 *    forgotten entity must stay addressable so a repeated `forget` is idempotent and the id is
 *    never reused;
 * 4. a `data_forgotten` marker is written; the sync store checks it and ignores inbound upserts.
 *
 * The outbox change stays `pending`, so an account without the forget endpoint (or a failed call)
 * still converges: the delete is pushed and the local marker keeps winning on pull.
 *
 * `list` only ever reads the two datasets that have a domain table and an applier (documents and
 * todos), and joins through `data_entity_map`, so unmapped rows and plugin data are never exposed.
 */
import { and, eq, sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'
import type { Orm } from '../../../database/orm.ts'
import { data_change, data_entity_map } from '../../../database/schema/data-platform.ts'
import type { ChangeRecorder } from '../../app/change-recorder.ts'
import type { RemoteChange } from '../../ports/cloud.ts'
import {
  SYNCED_ENTITY_LIST_LIMIT,
  SyncedEntityError,
  isForgettableDataset,
  type SyncedEntityStore,
  type SyncedEntitySummary
} from '../../ports/synced-entities.ts'
import type { DatasetApplier } from './sync-store.ts'
import { isEntityForgotten } from './forgotten.ts'

export interface PgliteSyncedEntityStoreOptions {
  /** Resolves the live drizzle handle; production passes `getOrm`. */
  readonly getDb: () => Promise<Orm>
  /** The dataset applier registry: the only code that knows how to remove a domain row. */
  readonly appliers: DatasetApplier
  /** Process-wide recorder; the delete tombstone is written in the forget transaction. */
  readonly recorder: ChangeRecorder
}

interface ListRow {
  entity_id: string
  title: string | null
  updated_at: string | null
}

function requireForgettable(dataset: string): DatasetId {
  if (!isForgettableDataset(dataset)) {
    throw new SyncedEntityError(
      'unsupported-dataset',
      `Dataset "${dataset}" does not support per-entity removal in this build`
    )
  }
  return dataset
}

export class PgliteSyncedEntityStore implements SyncedEntityStore {
  private readonly getDb: () => Promise<Orm>
  private readonly appliers: DatasetApplier
  private readonly recorder: ChangeRecorder

  constructor(options: PgliteSyncedEntityStoreOptions) {
    if (!options || typeof options !== 'object') {
      throw new Error('PgliteSyncedEntityStore requires an options object')
    }
    if (typeof options.getDb !== 'function') {
      throw new Error('PgliteSyncedEntityStore requires a getDb function')
    }
    if (!options.appliers || typeof options.appliers.apply !== 'function') {
      throw new Error('PgliteSyncedEntityStore requires a dataset applier')
    }
    this.getDb = options.getDb
    this.appliers = options.appliers
    this.recorder = options.recorder
  }

  async list(dataset: DatasetId): Promise<readonly SyncedEntitySummary[]> {
    const id = requireForgettable(dataset)
    const db = await this.getDb()
    // Raw SQL for the same reason the appliers use it: the domain schema modules use extensionless
    // imports that plain-Node tests cannot resolve. The join keeps the list to mapped entities only.
    const result = await db.execute(
      id === 'notes.documents'
        ? sql`
            select m.sync_id as entity_id, d.title as title, d.updated_at as updated_at
            from data_entity_map m
            join documents d on d.id = cast(m.local_id as integer)
            where m.dataset = ${id}
            order by d.updated_at desc nulls last, d.id desc
            limit ${SYNCED_ENTITY_LIST_LIMIT}
          `
        : sql`
            select m.sync_id as entity_id, t.title as title, t.updated_at as updated_at
            from data_entity_map m
            join todo_items t on t.id = cast(m.local_id as integer)
            where m.dataset = ${id}
            order by t.updated_at desc nulls last, t.id desc
            limit ${SYNCED_ENTITY_LIST_LIMIT}
          `
    )
    return (result.rows as unknown as ListRow[]).map((row) => ({
      entityId: row.entity_id,
      title: row.title ?? '',
      updatedAt: row.updated_at
    }))
  }

  forget(dataset: DatasetId, entityId: string): Promise<{ created: boolean }> {
    const id = requireForgettable(dataset)
    return this.getDb().then((db) =>
      db.transaction(async (tx) => {
        // A repeated forget (or a forget after the tombstone survived a mapping change) is a no-op:
        // the local work was already done, only the account purge may still be retried by the caller.
        if (await isEntityForgotten(tx, id, entityId)) return { created: false }

        const mapping = await tx
          .select({ localId: data_entity_map.local_id })
          .from(data_entity_map)
          .where(and(eq(data_entity_map.dataset, id), eq(data_entity_map.sync_id, entityId)))
          .limit(1)
        const localId = mapping[0]?.localId
        if (localId === undefined) {
          throw new SyncedEntityError(
            'entity-not-found',
            `No local entity ${entityId} is mapped for dataset ${id}`
          )
        }

        // 1. Record the tombstone. The recorder resolves the same sync id through the mapping that
        //    the applier is about to drop, so it must run before the applier.
        const recorded = await this.recorder.recordDelete(tx, {
          dataset: id,
          localId,
          baseCursor: 0
        })

        // 2. Remove the domain row through the dataset's own delete path.
        await this.appliers.apply(tx, this.toRemoteDelete(id, entityId, recorded))

        // 3. Restore the mapping as a tombstone (the applier deleted it). It keeps the sync id
        //    addressable for idempotent forgets and prevents the id from being reused.
        await tx.execute(sql`
          insert into data_entity_map (dataset, local_id, sync_id, deleted_at)
          values (${id}, ${localId}, ${entityId}, now())
          on conflict (dataset, local_id) do nothing
        `)

        // 4. The local half of the forget: inbound upserts for this entity are ignored from now on.
        await tx.execute(sql`
          insert into data_forgotten (dataset, sync_id)
          values (${id}, ${entityId})
          on conflict (dataset, sync_id) do nothing
        `)
        return { created: true }
      })
    )
  }

  async confirmForgotten(dataset: DatasetId, entityId: string): Promise<void> {
    const id = requireForgettable(dataset)
    const db = await this.getDb()
    // The account forgot the entity, so the queued tombstone must not be pushed any more (a push
    // would recreate a change for an entity that is supposed to be gone). Only pending rows are
    // touched: an already inflight batch is a push that is already on its way.
    await db
      .update(data_change)
      .set({ state: 'acked', updated_at: sql`now()` })
      .where(
        and(
          eq(data_change.dataset, id),
          eq(data_change.entity_id, entityId),
          eq(data_change.op, 'delete'),
          eq(data_change.state, 'pending')
        )
      )
  }

  /**
   * Builds the synthetic remote delete the applier consumes. `seq`, `hlc`, payload and hash come
   * from the recorded outbox change; an applier only reads dataset/entityId/op on a delete.
   */
  private toRemoteDelete(
    dataset: DatasetId,
    entityId: string,
    recorded: { hlc: string; payload: string; payloadHash: string }
  ): RemoteChange {
    return {
      seq: 0,
      dataset,
      entityId,
      op: 'delete',
      hlc: recorded.hlc,
      payload: recorded.payload,
      payloadHash: recorded.payloadHash
    }
  }
}

/** Production factory: one store over the live ORM, the applier registry and the shared recorder. */
export function createPgliteSyncedEntityStore(
  options: PgliteSyncedEntityStoreOptions
): PgliteSyncedEntityStore {
  return new PgliteSyncedEntityStore(options)
}
