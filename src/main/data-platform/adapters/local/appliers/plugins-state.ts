/**
 * `plugins.state` applier and local store of record.
 *
 * ## What this dataset is
 *
 * A plugin's data is **opaque to the host**: it is either the JSON snapshot the plugin itself exports
 * through `PLUGIN_SYNC_SNAPSHOT`, or the `plugin-state/<id>.json` settings file of a plugin that does
 * not contribute a snapshot. The data platform therefore cannot map it onto a domain table the way
 * it does for notes or conversations; `plugin_state_sync` **is** the dataset's table.
 *
 * ## Payload and identity
 *
 * ```json
 * { "pluginId": "plugin.example", "rev": 7, "data": { ... }, "updatedAt": "2026-12-03T10:00:00.000Z" }
 * ```
 *
 * - `entityId` is the **deterministic UUIDv5 of the plugin id**, so every device records, merges and
 *   backs up the same entity instead of inventing a random id per installation. The namespace is a
 *   wire-contract constant and must never change (it would re-key every plugin's state).
 * - `rev` is the plugin's monotonic data revision; `data` is the exported snapshot/settings object and
 *   `updatedAt` its ISO timestamp. `rev` is the LWW version; the change's HLC breaks ties when two
 *   devices produce the same revision.
 *
 * ## Apply semantics (DB only)
 *
 * - The applier writes the local row inside the sync store's transaction and **never calls plugin
 *   code there** (a plugin import may open files / touch tables and must not run inside the sync
 *   transaction). A post-apply effect runner delivers the row afterwards; the row is pending while
 *   `rev > applied_rev`.
 * - Upserts are idempotent and last-writer-wins: a payload whose `(rev, hlc)` is not newer than the
 *   stored row is ignored, so a replayed change (or an old snapshot entry) can never roll data back.
 * - `delete` removes the row (a plugin's state was purged from the account). No tombstone table entry
 *   is written: the entity id is derived from the plugin id, so a later re-install simply writes the
 *   row again.
 * - A backup restore's change is authoritative (`BACKUP_RESTORE_HLC`): an explicit restore is allowed
 *   to move to an older revision than the local row.
 * - A snapshot (`replace`) upserts exactly the entities it contains and never deletes a local row for
 *   a plugin the snapshot omits: "the account has no state for this plugin" is not a request to
 *   erase the user's local plugin data.
 */
import { eq, sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import { plugin_state_sync } from '../../../../database/schema/data-platform.ts'
import { canonicalJson, BACKUP_RESTORE_HLC } from '../../../domain/change.ts'
import { compareHlc, decodeHlc } from '../../../domain/hlc.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'
import { ensureEntityMapping, deleteEntityMapping } from './deferred.ts'
import { uuidV5 } from './uuid.ts'

/** The dataset id this module applies (declared here so the exporter/recorder cannot drift). */
export const PLUGINS_STATE_DATASET = 'plugins.state' as const

/**
 * Namespace of the deterministic `plugins.state` entity ids. A wire-contract constant: changing it
 * re-keys every plugin's state on every device, so it must never be edited.
 */
const PLUGINS_STATE_SYNC_ID_NAMESPACE = '0e5b6c1d-4a2f-4b8e-9d37-2c9a7f1e6b83'

/** Upper bound accepted for a plugin id (manifest ids are short; this only rejects garbage). */
const MAX_PLUGIN_ID_LENGTH = 200

/** True when `value` looks like a plugin manifest id. */
export function isPluginId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_PLUGIN_ID_LENGTH &&
    !value.includes('/')
  )
}

/** Deterministic portable id of one plugin's state entity. */
export function pluginsStateSyncId(pluginId: string): string {
  return uuidV5(PLUGINS_STATE_SYNC_ID_NAMESPACE, pluginId)
}

/** How a row's payload reaches the plugin (local knowledge, never part of the wire payload). */
export type PluginsStateMode = 'snapshot' | 'file'

/** Canonical `plugins.state` payload. */
export interface PluginsStatePayload {
  pluginId: string
  rev: number
  data: unknown
  updatedAt: string
}

/** Builds the canonical payload value; `data` stays the plugin's own opaque JSON. */
export function buildPluginsStatePayload(
  pluginId: string,
  rev: number,
  data: unknown,
  updatedAt: string
): PluginsStatePayload {
  if (!isPluginId(pluginId))
    throw new Error(`plugins.state: invalid plugin id: ${String(pluginId)}`)
  if (!Number.isSafeInteger(rev) || rev < 0) {
    throw new Error(`plugins.state: rev must be a non-negative integer (${pluginId})`)
  }
  if (typeof updatedAt !== 'string' || updatedAt.trim() === '') {
    throw new Error(`plugins.state: updatedAt must be an ISO timestamp (${pluginId})`)
  }
  // Throws for a non-JSON value (undefined/function/circular), which is exactly what the canonical
  // serializer cannot carry; a plugin that exports such a value is rejected instead of half-written.
  canonicalJson(data)
  return { pluginId, rev, data, updatedAt }
}

/** Canonical payload text recorded in the outbox and stored in a backup. */
export function pluginsStatePayloadText(payload: PluginsStatePayload): string {
  return canonicalJson(payload)
}

/** Parses and validates an incoming payload; malformed remote data is rejected, never half-applied. */
export function parsePluginsStatePayload(payload: string): PluginsStatePayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('plugins.state payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('plugins.state payload must be an object')
  }
  const record = raw as Record<string, unknown>
  if (!isPluginId(record.pluginId)) {
    throw new Error('plugins.state payload: pluginId is required')
  }
  if (!Number.isSafeInteger(record.rev) || (record.rev as number) < 0) {
    throw new Error('plugins.state payload: rev must be a non-negative integer')
  }
  if (typeof record.updatedAt !== 'string' || record.updatedAt.trim() === '') {
    throw new Error('plugins.state payload: updatedAt is required')
  }
  if (!('data' in record)) throw new Error('plugins.state payload: data is required')
  return {
    pluginId: record.pluginId,
    rev: record.rev as number,
    data: record.data,
    updatedAt: record.updatedAt
  }
}

/** One local store-of-record row (the syncable half of a plugin's data). */
export interface PluginsStateRow {
  pluginId: string
  rev: number
  /** Canonical JSON of the plugin's opaque snapshot/settings object. */
  data: string
  updatedAt: string
  /** HLC of the last writer; the LWW tie-breaker for equal revisions. */
  hlc: string
  mode: PluginsStateMode | null
  /** Revision the post-apply effect runner last delivered to the plugin. */
  appliedRev: number
  origin: string
}

/** True when `candidate` is newer than the stored `(rev, hlc)` pair. */
export function isNewerPluginsStateVersion(
  candidate: { rev: number; hlc: string },
  stored: { rev: number; hlc: string }
): boolean {
  if (candidate.rev !== stored.rev) return candidate.rev > stored.rev
  const left = decodeHlc(candidate.hlc)
  const right = decodeHlc(stored.hlc)
  // A malformed stored HLC (a legacy/empty marker) loses against any valid timestamp.
  if (left === null) return false
  if (right === null) return true
  return compareHlc(left, right) > 0
}

/** Reads one plugin's row, or `null` when this device has no state for it. */
export async function readPluginsStateRow(
  tx: PgliteTransaction,
  pluginId: string
): Promise<PluginsStateRow | null> {
  const rows = await tx
    .select()
    .from(plugin_state_sync)
    .where(eq(plugin_state_sync.plugin_id, pluginId))
    .limit(1)
  const row = rows[0]
  if (!row) return null
  return {
    pluginId: row.plugin_id,
    rev: row.rev,
    data: row.data,
    updatedAt: row.updated_at,
    hlc: row.hlc,
    mode: row.mode === 'snapshot' || row.mode === 'file' ? row.mode : null,
    appliedRev: row.applied_rev,
    origin: row.origin
  }
}

/** Every plugin row of this account's local store of record, ordered by plugin id. */
export async function listPluginsStateRows(tx: PgliteTransaction): Promise<PluginsStateRow[]> {
  const rows = await tx.select().from(plugin_state_sync).orderBy(plugin_state_sync.plugin_id)
  return rows.map((row) => ({
    pluginId: row.plugin_id,
    rev: row.rev,
    data: row.data,
    updatedAt: row.updated_at,
    hlc: row.hlc,
    mode: row.mode === 'snapshot' || row.mode === 'file' ? row.mode : null,
    appliedRev: row.applied_rev,
    origin: row.origin
  }))
}

/** Rows whose payload has not been delivered to the plugin yet (`rev > applied_rev`). */
export async function listPendingPluginsStateRows(
  tx: PgliteTransaction,
  limit = 200
): Promise<PluginsStateRow[]> {
  const rows = await tx
    .select()
    .from(plugin_state_sync)
    .where(sql`${plugin_state_sync.rev} > ${plugin_state_sync.applied_rev}`)
    .orderBy(plugin_state_sync.plugin_id)
    .limit(limit)
  return rows.map((row) => ({
    pluginId: row.plugin_id,
    rev: row.rev,
    data: row.data,
    updatedAt: row.updated_at,
    hlc: row.hlc,
    mode: row.mode === 'snapshot' || row.mode === 'file' ? row.mode : null,
    appliedRev: row.applied_rev,
    origin: row.origin
  }))
}

/** Marks `rev` as delivered to the plugin (no-op when a newer revision landed meanwhile). */
export async function markPluginsStateApplied(
  tx: PgliteTransaction,
  pluginId: string,
  rev: number
): Promise<boolean> {
  const result = await tx
    .update(plugin_state_sync)
    .set({ applied_rev: rev })
    .where(eq(plugin_state_sync.plugin_id, pluginId))
    .returning({ pluginId: plugin_state_sync.plugin_id, rev: plugin_state_sync.rev })
  const row = result[0]
  return row !== undefined && row.rev === rev
}

/** Records how a row's payload reaches the plugin (learned when the plugin is loaded). */
export async function setPluginsStateMode(
  tx: PgliteTransaction,
  pluginId: string,
  mode: PluginsStateMode
): Promise<void> {
  await tx.update(plugin_state_sync).set({ mode }).where(eq(plugin_state_sync.plugin_id, pluginId))
}

/** Deletes one plugin's row (local purge / remote delete). */
export async function deletePluginsStateRow(
  tx: PgliteTransaction,
  pluginId: string
): Promise<void> {
  await tx.delete(plugin_state_sync).where(eq(plugin_state_sync.plugin_id, pluginId))
}

/** Upsert input of the store of record (used by the applier, the recorder and the migration). */
export interface PluginsStateRowInput {
  pluginId: string
  rev: number
  data: string
  updatedAt: string
  hlc: string
  mode: PluginsStateMode | null
  appliedRev: number
  origin: string
}

/** Inserts or replaces one row; the caller owns the transaction. */
export async function writePluginsStateRow(
  tx: PgliteTransaction,
  input: PluginsStateRowInput
): Promise<void> {
  await tx
    .insert(plugin_state_sync)
    .values({
      plugin_id: input.pluginId,
      rev: input.rev,
      data: input.data,
      updated_at: input.updatedAt,
      hlc: input.hlc,
      mode: input.mode,
      applied_rev: input.appliedRev,
      origin: input.origin
    })
    .onConflictDoUpdate({
      target: plugin_state_sync.plugin_id,
      set: {
        rev: input.rev,
        data: input.data,
        updated_at: input.updatedAt,
        hlc: input.hlc,
        mode: input.mode,
        applied_rev: input.appliedRev,
        origin: input.origin
      }
    })
}

/** Reads the plugin id a portable entity id belongs to (`data_entity_map`), or `null`. */
async function pluginIdForEntityId(
  tx: PgliteTransaction,
  entityId: string
): Promise<string | null> {
  const rows = await tx.execute(sql`
    select local_id from data_entity_map
    where dataset = ${PLUGINS_STATE_DATASET} and sync_id = ${entityId}
    limit 1
  `)
  return (rows.rows as Array<{ local_id: string }>)[0]?.local_id ?? null
}

/** Applies remote `plugins.state` changes onto the local store of record (DB only). */
export class PluginsStateApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== PLUGINS_STATE_DATASET) {
      throw new Error(`PluginsStateApplier received ${change.dataset}`)
    }
    if (change.op === 'delete') {
      const pluginId = await pluginIdForEntityId(tx, change.entityId)
      if (pluginId !== null) await deletePluginsStateRow(tx, pluginId)
      await deleteEntityMapping(tx, PLUGINS_STATE_DATASET, change.entityId)
      return
    }

    const payload = parsePluginsStatePayload(change.payload)
    if (pluginsStateSyncId(payload.pluginId) !== change.entityId) {
      throw new Error(
        `plugins.state entity "${change.entityId}" does not match plugin "${payload.pluginId}"`
      )
    }
    const authoritative = change.hlc === BACKUP_RESTORE_HLC
    const existing = await readPluginsStateRow(tx, payload.pluginId)
    if (
      existing !== null &&
      !authoritative &&
      !isNewerPluginsStateVersion(
        { rev: payload.rev, hlc: change.hlc },
        { rev: existing.rev, hlc: existing.hlc }
      )
    ) {
      // Replayed change / stale snapshot entry: the newer local row wins.
      return
    }
    await writePluginsStateRow(tx, {
      pluginId: payload.pluginId,
      rev: payload.rev,
      data: canonicalJson(payload.data),
      updatedAt: payload.updatedAt,
      hlc: change.hlc,
      // A remote change is not delivered yet: the effect runner will hand it to the plugin.
      mode: existing?.mode ?? null,
      // A local row already delivered its own data; a remote row lands pending (`applied_rev` stays
      // behind `rev`). A restored backup is also pending: the restore writes the store, the effect
      // runner then applies it to the plugin.
      appliedRev: existing?.appliedRev ?? 0,
      origin: authoritative ? 'backup' : 'remote'
    })
    await ensureEntityMapping(tx, PLUGINS_STATE_DATASET, payload.pluginId, change.entityId)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== PLUGINS_STATE_DATASET) {
      throw new Error(`PluginsStateApplier received ${dataset}`)
    }
    // A snapshot upserts what it contains. An entity absent from the snapshot means "the account has
    // no state for that plugin", never "erase the local plugin data" — plugins are uninstalled and
    // reinstalled locally all the time, and a plugin's data must survive that.
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
  }
}
