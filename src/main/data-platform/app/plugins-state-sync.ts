/**
 * `plugins.state` local-write recorder, post-apply effect runner and legacy migration.
 *
 * ## Why this module is separate from the applier
 *
 * The applier (`adapters/local/appliers/plugins-state.ts`) only writes `plugin_state_sync` inside the
 * sync store's transaction. A plugin's data is opaque and delivering it may run plugin code (the
 * `PLUGIN_SYNC_SNAPSHOT.import` contribution opens tables/files and is not transactional), so
 * delivery happens **after** the transaction commits: the effect runner picks the rows whose
 * `rev > applied_rev` and hands each one to the plugin (import contribution when the plugin is loaded
 * and provides one, otherwise an atomic `plugin-state/<id>.json` write). Both halves are
 * Electron-free: the composition root installs the ports (see `ipc/plugin-state.ts`).
 *
 * ## Recording
 *
 * The recursive part of "plugin data changed" runs after the plugin itself persisted it:
 * `ctx.requestSync()` is the host-visible signal (a plugin documents that it calls it after writing
 * its tables/settings). Recording:
 * 1. reads the plugin's current payload through {@link PluginsStateSyncPorts.readData} (plugin code,
 *    outside any transaction);
 * 2. dedupes against the stored row (identical canonical data records nothing);
 * 3. in one transaction bumps the revision, appends the outbox change (connected builds only) and
 *    writes the store-of-record row. The row is **already applied** locally: the plugin is the source
 *    of the data, so the effect runner must not echo it back.
 *
 * A local record never runs when `recordingEnabled` is false (pristine builds have no sync engine),
 * but the row is still written so local backups keep including plugin state.
 *
 * ## Migration
 *
 * `migrateLegacyPluginState` imports the data of the retired hub sync (its revision cache plus the
 * `plugin-state/<id>.json` files) into the new dataset once per account database. The legacy cache is
 * read in the connected edition only (the seam passes in a {@link LegacyPluginStateSource}); this
 * module never mentions the legacy file name, so a pristine bundle stays Lattice-free. The marker
 * lives in `data_platform_meta`, i.e. in the account database, so account A's migration cannot leak
 * into account B. A run that finds a snapshot-mode plugin it could not export yet (still loading)
 * leaves the marker unset and reports it as pending, so the caller retries later.
 */
import { sql } from 'drizzle-orm'
import type { Orm } from '../../database/orm.ts'
import {
  buildPluginsStatePayload,
  listPendingPluginsStateRows,
  markPluginsStateApplied,
  PLUGINS_STATE_DATASET,
  pluginsStateSyncId,
  readPluginsStateRow,
  setPluginsStateMode,
  writePluginsStateRow,
  type PluginsStateMode,
  type PluginsStateRow
} from '../adapters/local/appliers/plugins-state.ts'
import { canonicalJson } from '../domain/change.ts'
import type { ChangeRecorder } from './change-recorder.ts'

/** Marker key of the one-shot legacy migration in `data_platform_meta`. */
export const PLUGINS_STATE_MIGRATION_KEY = 'plugins.state.migrated'

/** HLC marker written by the migration (wall 0: any real change at the same revision wins). */
const MIGRATION_HLC = '0:0:migration'

/** The current syncable payload of one plugin. */
export interface PluginStateSource {
  data: unknown
  mode: PluginsStateMode
}

/** How an effect row can be delivered right now. */
export type PluginsStateDelivery = 'imported' | 'no-importer' | 'no-contribution'

/**
 * Host ports the composition root installs; tests install fakes.
 *
 * They stay a port instead of direct imports so this module is Electron-free and testable, and so the
 * "run plugin code" boundary is explicit.
 */
export interface PluginsStateSyncPorts {
  /**
   * Reads the plugin's current syncable payload (exported snapshot, or its settings file). Only
   * called for a plugin that is loaded right now (the recorder is triggered by the plugin itself),
   * so a snapshot plugin is always exported rather than read from its settings file.
   */
  readData(pluginId: string): Promise<PluginStateSource | null>
  /**
   * Delivers a snapshot through the plugin's `PLUGIN_SYNC_SNAPSHOT.import`:
   * - `imported` — the plugin accepted it;
   * - `no-importer` — the plugin is loaded and contributes a snapshot but has no `import`; nothing
   *   can be delivered (the row stays pending);
   * - `no-contribution` — the plugin is loaded but has no snapshot contribution at all (a
   *   file-backed plugin), so the caller may fall back to `plugin-state/<id>.json`.
   *
   * Throws when the plugin's importer rejected the payload (reported as a failure, never marked
   * applied).
   */
  deliver(pluginId: string, data: unknown): Promise<PluginsStateDelivery>
  /** True while the plugin's main module is loaded right now. */
  isLoaded(pluginId: string): boolean
  /** Writes `plugin-state/<id>.json` atomically; returns false on failure. */
  writeStateFile(pluginId: string, data: unknown): boolean
}

export interface PluginsStateSyncOptions {
  /** Resolves the live PGlite handle; production passes `getOrm`. */
  getDb: () => Promise<Orm>
  /** Process-wide transactional-outbox recorder. */
  recorder: ChangeRecorder
  /** Mirrors `live.recordingEnabled`: a pristine build must not accumulate outbox rows. */
  recordingEnabled: boolean
  /** Wakes the sync loop after the outbox row commits (production: `live.notifyLocalChange`). */
  notifyLocalChange?: () => void
  ports: PluginsStateSyncPorts
  /** Injectable wall clock for `updatedAt` (tests). */
  now?: () => number
}

let installed: PluginsStateSyncOptions | null = null
let flushInFlight: Promise<PluginsStateEffectResult> | null = null

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Installs (or replaces) the production ports. */
export function installPluginsStateSync(options: PluginsStateSyncOptions): void {
  installed = options
}

/** Clears the installed ports (tests / shutdown). */
export function clearPluginsStateSync(): void {
  installed = null
  flushInFlight = null
}

/** Outcome of one recorder attempt. */
export interface RecordPluginsStateResult {
  /** True when the store-of-record row advanced (and, in connected builds, an outbox row was appended). */
  readonly recorded: boolean
  /** False when recording is disabled or skipped; the caller logs nothing for that. */
  readonly outbox: boolean
  /** Why nothing was recorded (diagnostics / tests). */
  readonly reason?: 'not-installed' | 'invalid-plugin' | 'no-data' | 'unchanged' | 'encode-failed'
}

/**
 * Records the plugin's current data as a new revision of its `plugins.state` entity.
 *
 * Best effort: the caller (the `ctx.requestSync()` hook) logs and swallows a failure — a sync
 * bookkeeping error must never fail the plugin's own write.
 */
export async function recordPluginsStateChange(
  pluginId: string
): Promise<RecordPluginsStateResult> {
  const current = installed
  if (current === null) return { recorded: false, outbox: false, reason: 'not-installed' }
  const id = String(pluginId ?? '').trim()
  if (id === '' || id.includes('/') || id.length > 200) {
    return { recorded: false, outbox: false, reason: 'invalid-plugin' }
  }
  // Plugin code first, outside any transaction: export() may be async and touch plugin tables.
  const source = await current.ports.readData(id)
  if (source === null) return { recorded: false, outbox: false, reason: 'no-data' }
  let dataText: string
  try {
    dataText = canonicalJson(source.data)
  } catch {
    return { recorded: false, outbox: false, reason: 'encode-failed' }
  }
  const nowMs = current.now?.() ?? Date.now()
  const updatedAt = new Date(nowMs).toISOString()
  const db = await current.getDb()
  const recorded = await db.transaction(async (tx) => {
    const existing = await readPluginsStateRow(tx, id)
    if (existing !== null && existing.data === dataText) {
      // Same payload: remember the delivery mode but append no change (avoids revision churn from a
      // repeated requestSync after a no-op save).
      if (existing.mode !== source.mode) await setPluginsStateMode(tx, id, source.mode)
      return false
    }
    const rev = (existing?.rev ?? 0) + 1
    const payload = buildPluginsStatePayload(id, rev, source.data, updatedAt)
    await tx.execute(sql`
      insert into data_entity_map (dataset, local_id, sync_id)
      values (${PLUGINS_STATE_DATASET}, ${id}, ${pluginsStateSyncId(id)})
      on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
    `)
    let hlc = ''
    if (current.recordingEnabled) {
      const change = await current.recorder.recordUpsert(tx, {
        dataset: PLUGINS_STATE_DATASET,
        localId: id,
        value: payload
      })
      hlc = change.hlc
    }
    await writePluginsStateRow(tx, {
      pluginId: id,
      rev,
      data: dataText,
      updatedAt,
      hlc,
      mode: source.mode,
      // The plugin itself produced this payload: it is already applied locally.
      appliedRev: rev,
      origin: 'local'
    })
    return true
  })
  if (recorded && current.recordingEnabled) current.notifyLocalChange?.()
  return { recorded, outbox: current.recordingEnabled }
}

/**
 * Reconciles a plugin whose data lives in `plugin-state/<id>.json` (no snapshot contribution).
 *
 * Plugins write that file themselves and *should* call `ctx.requestSync()` after doing so, but an
 * older/third-party plugin may not. Called on `plugin-state-changed` (enable/disable/install), this
 * reads the file and records it if it changed. A row already known to be snapshot-backed is skipped:
 * its settings file is **not** its data, and recording it would replace the snapshot with settings.
 */
export async function reconcileFileBackedPluginState(
  pluginId: string
): Promise<RecordPluginsStateResult> {
  const current = installed
  if (current === null) return { recorded: false, outbox: false, reason: 'not-installed' }
  const id = String(pluginId ?? '').trim()
  if (id === '') return { recorded: false, outbox: false, reason: 'invalid-plugin' }
  try {
    const db = await current.getDb()
    const row = await db.transaction((tx) => readPluginsStateRow(tx, id))
    if (row !== null && row.mode === 'snapshot') {
      return { recorded: false, outbox: false, reason: 'no-data' }
    }
  } catch {
    return { recorded: false, outbox: false, reason: 'not-installed' }
  }
  return recordPluginsStateChange(id)
}

/** Outcome of one effect-runner pass. */
export interface PluginsStateEffectResult {
  /** Rows delivered to their plugin (import contribution or settings file). */
  readonly applied: number
  /** Rows still waiting for the plugin to load (snapshot-mode plugins that are currently disabled). */
  readonly pending: number
  /** Rows whose delivery failed (plugin import threw, or the file could not be written). */
  readonly failed: number
  /** One readable entry per failed row, so the composition root can log why. */
  readonly failures: ReadonlyArray<{ pluginId: string; message: string }>
}

const NO_EFFECTS: PluginsStateEffectResult = Object.freeze({
  applied: 0,
  pending: 0,
  failed: 0,
  failures: []
})

/**
 * Delivers every pending row to its plugin. Single-flight: a concurrent call shares the running pass
 * (a pass re-reads the table, so nothing is lost; the next trigger picks up rows written meanwhile).
 */
export function flushPluginsStateEffects(): Promise<PluginsStateEffectResult> {
  if (flushInFlight !== null) return flushInFlight
  flushInFlight = runEffectPass().finally(() => {
    flushInFlight = null
  })
  return flushInFlight
}

async function runEffectPass(): Promise<PluginsStateEffectResult> {
  const current = installed
  if (current === null) return NO_EFFECTS
  let pendingRows: PluginsStateRow[]
  try {
    const db = await current.getDb()
    pendingRows = await db.transaction((tx) => listPendingPluginsStateRows(tx))
  } catch {
    // Database not ready (locked/starting): the next trigger retries.
    return NO_EFFECTS
  }
  let applied = 0
  let pending = 0
  let failed = 0
  const failures: Array<{ pluginId: string; message: string }> = []
  for (const row of pendingRows) {
    let data: unknown
    try {
      // `data` was stored as canonical JSON by the applier/recorder/migration.
      data = JSON.parse(row.data) as unknown
    } catch (error) {
      failed += 1
      failures.push({ pluginId: row.pluginId, message: errorMessage(error) })
      continue
    }
    let delivery: PluginsStateDelivery
    try {
      delivery = await current.ports.deliver(row.pluginId, data)
    } catch (error) {
      // The plugin's importer rejected the payload: keep the row pending so a later attempt (after a
      // plugin update) can retry instead of dropping the user's data.
      failed += 1
      failures.push({ pluginId: row.pluginId, message: errorMessage(error) })
      continue
    }
    if (delivery === 'imported') {
      if (await markApplied(current, row, 'snapshot')) applied += 1
      else {
        failed += 1
        failures.push({ pluginId: row.pluginId, message: 'a newer revision landed while applying' })
      }
      continue
    }
    if (delivery === 'no-importer') {
      // Loaded snapshot plugin without an importer: nothing can be delivered, keep it pending.
      pending += 1
      continue
    }
    // No snapshot contribution. A known snapshot row (the plugin is disabled / its build dropped the
    // contribution) must wait for a load: writing its settings file would replace the snapshot with
    // settings. A row with no known mode is only delivered once the plugin is loaded, so a device
    // that has not installed the plugin yet keeps the payload safe instead of guessing its shape.
    if (row.mode === 'snapshot' || (row.mode === null && !current.ports.isLoaded(row.pluginId))) {
      pending += 1
      continue
    }
    if (!current.ports.writeStateFile(row.pluginId, data)) {
      failed += 1
      failures.push({ pluginId: row.pluginId, message: 'the settings file could not be written' })
      continue
    }
    if (await markApplied(current, row, row.mode ?? 'file')) applied += 1
    else {
      failed += 1
      failures.push({ pluginId: row.pluginId, message: 'a newer revision landed while applying' })
    }
  }
  return { applied, pending, failed, failures }
}

async function markApplied(
  current: PluginsStateSyncOptions,
  row: PluginsStateRow,
  mode: PluginsStateMode
): Promise<boolean> {
  try {
    const db = await current.getDb()
    return await db.transaction(async (tx) => {
      if (row.mode !== mode) await setPluginsStateMode(tx, row.pluginId, mode)
      return await markPluginsStateApplied(tx, row.pluginId, row.rev)
    })
  } catch {
    return false
  }
}

/**
 * Marks the plugin's row as delivered without delivering it.
 *
 * Called when the user purged the plugin's data ("uninstall and delete all data"): the row must keep
 * its revision (otherwise the next account revision comparison goes backwards), but a still-pending
 * remote payload must not be written back into the just-purged plugin.
 */
export async function handlePluginsStatePurged(pluginId: string): Promise<void> {
  const current = installed
  if (current === null) return
  const id = String(pluginId ?? '').trim()
  if (id === '') return
  const db = await current.getDb()
  await db.transaction(async (tx) => {
    const row = await readPluginsStateRow(tx, id)
    if (row === null || row.appliedRev >= row.rev) return
    await markPluginsStateApplied(tx, id, row.rev)
  })
}

/** One plugin the legacy hub sync used to carry (built by the connected edition only). */
export interface LegacyPluginStateEntry {
  pluginId: string
  data: unknown
  mode: PluginsStateMode
}

/**
 * The local data of the retired hub sync, as read from disk by the connected edition.
 *
 * `pendingPluginIds` are snapshot-mode plugins whose `export()` was unavailable (their main module
 * is not loaded yet): their data cannot be read safely, so the migration retries later instead of
 * falling back to the settings file (which would replace the snapshot with settings).
 */
export interface LegacyPluginStateSource {
  /** `plugin-state/<id>.json` contents keyed by plugin id (already parsed). */
  files: ReadonlyMap<string, unknown>
  /** Legacy data revisions (`revs` in the retired sync cache). */
  revs: Readonly<Record<string, number>>
  /** Snapshot-mode plugins whose full payload could not be exported this time. */
  pendingPluginIds: readonly string[]
  /** Snapshot-mode plugins whose `export()` result is available, keyed by plugin id. */
  exports: ReadonlyMap<string, unknown>
}

/** Outcome of the one-shot migration. */
export interface PluginsStateMigrationResult {
  /** True when the marker was already present (nothing was done). */
  readonly skipped: boolean
  /** Plugin rows newly written. */
  readonly migrated: number
  /** Snapshot-mode plugins whose payload could not be read yet; the marker stays unset. */
  readonly pending: number
}

/**
 * Imports the retired hub sync's local data into `plugins.state`, once per account database.
 *
 * Idempotent: an existing row is never overwritten (a plugin may already have recorded a newer
 * revision), and the marker makes later startups a no-op. Corrupt entries are skipped by the caller;
 * one bad plugin must not block the migration of the others.
 */
export async function migrateLegacyPluginState(
  source: LegacyPluginStateSource
): Promise<PluginsStateMigrationResult> {
  const current = installed
  if (current === null) return { skipped: true, migrated: 0, pending: 0 }
  const db = await current.getDb()
  const legacyIds = new Set<string>([
    ...source.files.keys(),
    ...Object.keys(source.revs),
    ...source.exports.keys(),
    ...source.pendingPluginIds
  ])
  const nowMs = current.now?.() ?? Date.now()
  return db.transaction(async (tx): Promise<PluginsStateMigrationResult> => {
    const marker = await tx.execute(sql`
      select value from data_platform_meta where key = ${PLUGINS_STATE_MIGRATION_KEY} limit 1
    `)
    if ((marker.rows as Array<{ value: string }>).length > 0) {
      return { skipped: true, migrated: 0, pending: 0 }
    }
    let migrated = 0
    let pending = 0
    for (const pluginId of [...legacyIds].sort()) {
      if (pluginId.trim() === '' || pluginId.includes('/') || pluginId.length > 200) continue
      if (source.pendingPluginIds.includes(pluginId)) {
        pending += 1
        continue
      }
      const fromSnapshot = source.exports.has(pluginId)
      const data = fromSnapshot ? source.exports.get(pluginId) : source.files.get(pluginId)
      if (data === undefined) continue
      const existing = await readPluginsStateRow(tx, pluginId)
      if (existing !== null) continue
      let dataText: string
      try {
        dataText = canonicalJson(data)
      } catch {
        continue
      }
      const legacyRev = source.revs[pluginId]
      const rev = Number.isSafeInteger(legacyRev) && (legacyRev as number) >= 0 ? (legacyRev as number) : 0
      const payload = buildPluginsStatePayload(
        pluginId,
        rev,
        data,
        new Date(nowMs).toISOString()
      )
      await tx.execute(sql`
        insert into data_entity_map (dataset, local_id, sync_id)
        values (${PLUGINS_STATE_DATASET}, ${pluginId}, ${pluginsStateSyncId(pluginId)})
        on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
      `)
      let hlc = MIGRATION_HLC
      if (current.recordingEnabled) {
        const change = await current.recorder.recordUpsert(tx, {
          dataset: PLUGINS_STATE_DATASET,
          localId: pluginId,
          value: payload,
          // Imported data must lose to any real edit: the migration runs after sign-in, so the
          // account may already hold a newer revision for this plugin.
          hlc: MIGRATION_HLC
        })
        hlc = change.hlc
      }
      await writePluginsStateRow(tx, {
        pluginId,
        rev,
        data: dataText,
        updatedAt: payload.updatedAt,
        hlc,
        mode: fromSnapshot ? 'snapshot' : 'file',
        // The data came from this machine: no delivery is needed.
        appliedRev: rev,
        origin: 'migration'
      })
      migrated += 1
    }
    if (pending === 0) {
      await tx.execute(sql`
        insert into data_platform_meta (key, value)
        values (${PLUGINS_STATE_MIGRATION_KEY}, ${'1'})
        on conflict (key) do update set value = excluded.value, updated_at = now()
      `)
    }
    return { skipped: false, migrated, pending }
  })
}

/** True when the account database already ran the legacy migration (used by the connected retry loop). */
export async function isLegacyPluginStateMigrated(): Promise<boolean> {
  const current = installed
  if (current === null) return true
  try {
    const db = await current.getDb()
    const rows = await db.execute(sql`
      select value from data_platform_meta where key = ${PLUGINS_STATE_MIGRATION_KEY} limit 1
    `)
    return (rows.rows as Array<{ value: string }>).length > 0
  } catch {
    return false
  }
}
