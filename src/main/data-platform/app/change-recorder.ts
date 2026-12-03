/**
 * Records a local domain write into the transactional outbox.
 *
 * A repository calls `record` inside the same transaction that wrote the entity, passing the
 * dataset, the local row key and the canonical value. The recorder:
 * 1. resolves (or creates) the portable `sync_id` for that local key in `data_entity_map`;
 * 2. serialises the value canonically and hashes it;
 * 3. stamps a local HLC and appends the change to `data_change`.
 *
 * Because everything happens in the caller's transaction, a crash persists either the domain
 * write plus its change or neither.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../shared/data-platform/datasets.ts'
import {
  buildChange,
  buildChangeForValue,
  type ChangeOp,
  type ChangeRecord
} from '../domain/change.ts'
import { encodeHlc, type HlcClock } from '../domain/hlc.ts'
import type { PgliteTransaction } from '../adapters/local/sync-store.ts'

export type RecorderTransaction = PgliteTransaction

export interface RecordUpsertInput {
  dataset: DatasetId
  /** Local key of the row (stringified serial id, or the natural key for content-addressed rows). */
  localId: string
  value: unknown
  /** Server cursor the edit was made against; defaults to 0 (new/offline entity). */
  baseCursor?: number
  /**
   * Explicit HLC instead of a fresh local tick.
   *
   * Used only by the legacy-data migration: imported data must sort **before** any real change, so a
   * concurrent remote edit wins the LWW conflict and the stale import is dropped instead of
   * overwriting the account with a historical revision.
   */
  hlc?: string
}

export interface RecordUpsertPayloadInput {
  dataset: DatasetId
  /** Local key of the row (stringified serial id, or the natural key for content-addressed rows). */
  localId: string
  /**
   * Canonical payload that is already serialised. Needed for the one dataset whose canonical form
   * is not JSON: `notes.images`, whose payload is the raw data URL the md5 identity is derived from.
   */
  payload: string
  /** Server cursor the edit was made against; defaults to 0 (new/offline entity). */
  baseCursor?: number
}

export interface RecordDeleteInput {
  dataset: DatasetId
  localId: string
  baseCursor?: number
}

export interface ChangeRecorderOptions {
  /** Shared with the sync engine, so a local edit always follows observed remote time. */
  clock: HlcClock
}

export class ChangeRecorder {
  private readonly clock: HlcClock

  constructor(options: ChangeRecorderOptions) {
    this.clock = options.clock
  }

  /** Returns the portable id, creating the mapping row on first write. */
  async syncIdFor(
    tx: RecorderTransaction,
    dataset: DatasetId,
    localId: string
  ): Promise<{ syncId: string; created: boolean }> {
    const rows = await tx.execute(sql`
      select sync_id from data_entity_map
      where dataset = ${dataset} and local_id = ${localId}
      limit 1
    `)
    const existing = (rows.rows as Array<{ sync_id: string }>)[0]
    if (existing) return { syncId: existing.sync_id, created: false }
    const syncId = randomUUID()
    await tx.execute(sql`
      insert into data_entity_map (dataset, local_id, sync_id)
      values (${dataset}, ${localId}, ${syncId})
      on conflict (dataset, local_id) do nothing
    `)
    // A concurrent writer may have inserted the same key first.
    const confirmed = await tx.execute(sql`
      select sync_id from data_entity_map
      where dataset = ${dataset} and local_id = ${localId}
      limit 1
    `)
    const stored = (confirmed.rows as Array<{ sync_id: string }>)[0]
    return { syncId: stored?.sync_id ?? syncId, created: true }
  }

  async recordUpsert(tx: RecorderTransaction, input: RecordUpsertInput): Promise<ChangeRecord> {
    const { syncId } = await this.syncIdFor(tx, input.dataset, input.localId)
    const change = buildChangeForValue({
      dataset: input.dataset,
      entityId: syncId,
      op: 'upsert',
      baseCursor: input.baseCursor,
      hlc: input.hlc ?? this.stamp(),
      value: input.value
    })
    await this.append(tx, change)
    return change
  }

  /**
   * Appends an upsert whose canonical payload is not JSON.
   *
   * `recordUpsert` runs `canonicalJson(value)`, which is right for every JSON entity but would wrap
   * the `notes.images` data URL in quotes and break the md5 identity derived from it. This variant
   * keeps the caller-provided payload bytes while resolving the portable id and stamping the HLC
   * exactly like `recordUpsert`.
   */
  async recordUpsertPayload(
    tx: RecorderTransaction,
    input: RecordUpsertPayloadInput
  ): Promise<ChangeRecord> {
    const { syncId } = await this.syncIdFor(tx, input.dataset, input.localId)
    const change = buildChange({
      dataset: input.dataset,
      entityId: syncId,
      op: 'upsert',
      baseCursor: input.baseCursor,
      hlc: this.stamp(),
      payload: input.payload
    })
    await this.append(tx, change)
    return change
  }

  async recordDelete(tx: RecorderTransaction, input: RecordDeleteInput): Promise<ChangeRecord> {
    const rows = await tx.execute(sql`
      select sync_id from data_entity_map
      where dataset = ${input.dataset} and local_id = ${input.localId}
      limit 1
    `)
    const existing = (rows.rows as Array<{ sync_id: string }>)[0]
    const syncId =
      existing?.sync_id ?? (await this.syncIdFor(tx, input.dataset, input.localId)).syncId
    const change = buildChangeForValue({
      dataset: input.dataset,
      entityId: syncId,
      op: 'delete' satisfies ChangeOp,
      baseCursor: input.baseCursor,
      hlc: this.stamp(),
      value: {}
    })
    await this.append(tx, change)
    return change
  }

  private stamp(): string {
    return encodeHlc(this.clock.tick())
  }

  private async append(tx: RecorderTransaction, change: ChangeRecord): Promise<void> {
    await tx.execute(sql`
      insert into data_change
        (op_id, dataset, entity_id, op, base_cursor, hlc, payload, payload_hash)
      values
        (${change.opId}, ${change.dataset}, ${change.entityId}, ${change.op},
         ${change.baseCursor}, ${change.hlc}, ${change.payload}, ${change.payloadHash})
      on conflict (op_id) do nothing
    `)
  }
}
