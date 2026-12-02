/**
 * Settings ↔ data platform glue: the `settings.app` local-write recorder and the shared
 * settings-store port.
 *
 * ## Why this is a separate module
 *
 * Every other dataset lives in PGlite, so a mapper write and its outbox row commit in one database
 * transaction. Settings live in `settings.json` (electron-store), which has no common transaction
 * with the database. The recorder therefore runs **after** the settings write has already been
 * applied, best effort:
 *
 * 1. `ipc/settings.ts` writes the settings file (durable immediately);
 * 2. this module projects the new settings onto the portable allow-list and appends one outbox row
 *    in its own DB transaction.
 *
 * If step 2 fails (database not ready, disk full, process killed) the local settings write is still
 * correct and the next portable edit records the then-current payload, so the only consequence is
 * that this one edit is not synced. A settings save must never fail because the sync bookkeeping
 * failed; the caller catches and logs the error.
 *
 * The recorder is **deduplicated against the newest recorded payload**: writing the same effective
 * portable values again appends nothing, and a write that touches only excluded keys (tray, lock,
 * `data-platform` …) is not even looked up.
 *
 * ## Deterministic identity
 *
 * `settings.app` has one entity whose portable id is the deterministic UUIDv5 of the dataset name
 * (`SETTINGS_APP_ENTITY_ID`). The mapping row is written before `recorder.recordUpsert`, so the
 * recorder resolves the same fixed id on every device instead of generating a random one.
 *
 * ## Wiring
 *
 * The module is Electron-free so the plain-Node tests can drive it. `ipc/settings.ts` installs the
 * production ports (electron-store adapter, `getOrm`, the process-wide recorder and
 * `live.recordingEnabled`); `cloud/data-platform-sync.ts` reads the store port for the applier.
 */
import { sql } from 'drizzle-orm'
import type { Orm } from '../../database/orm.ts'
import {
  hasPortableSettingsChange,
  pickPortableSettings,
  SETTINGS_APP_DATASET,
  SETTINGS_APP_ENTITY_ID,
  SETTINGS_APP_LOCAL_ID,
  type SettingsAppStore
} from '../adapters/local/appliers/settings.ts'
import { canonicalJson } from '../domain/change.ts'
import type { ChangeRecorder } from './change-recorder.ts'

/**
 * The subset of electron-store this feature needs. Kept structural so `ipc/settings.ts` can pass the
 * process-wide instance without this module importing Electron.
 */
export interface SettingsStoreBackend {
  readonly store: Record<string, unknown>
  set(key: string, value: unknown): unknown
}

/** Adapts an electron-store-compatible instance to the Electron-free applier port. */
export function createSettingsAppStorePort(backend: SettingsStoreBackend): SettingsAppStore {
  return {
    readAll: () => backend.store,
    writeSetting: (key, value) => {
      backend.set(key, value)
    }
  }
}

/** Production ports the composition root installs once (tests install their own). */
export interface SettingsAppSyncOptions {
  readonly store: SettingsAppStore
  /** Resolves the live PGlite handle; production passes `getOrm`. */
  readonly getDb: () => Promise<Orm>
  /** Process-wide transactional-outbox recorder. */
  readonly recorder: ChangeRecorder
  /** Mirrors `live.recordingEnabled`: a pristine build must not accumulate outbox rows. */
  readonly recordingEnabled: boolean
  /** Wakes the sync loop after the outbox row commits (production: `live.notifyLocalChange`). */
  readonly notifyLocalChange?: () => void
}

let installed: SettingsAppSyncOptions | null = null

/** Installs the production ports; later calls replace them (tests use one per harness). */
export function installSettingsAppSync(options: SettingsAppSyncOptions): void {
  installed = options
}

/** The installed settings store port, or `null` when the data platform is not wired. */
export function getSettingsAppStore(): SettingsAppStore | null {
  return installed?.store ?? null
}

/** Outcome of one recorder attempt; exposed for tests and for the IPC log line. */
export interface RecordSettingsAppChangeResult {
  /** True when a new `data_change` row was appended. */
  readonly recorded: boolean
  /** True when at least one changed key was whitelisted (whether or not a row was appended). */
  readonly portableChange: boolean
}

/**
 * Records the current whitelisted settings if a portable key changed.
 *
 * `changedKeys` are the top-level keys written by the caller; only whitelisted ones can produce a
 * row. The payload is read from the store *after* the write, so it always reflects the committed
 * settings file. Errors are thrown to the caller (the IPC hook logs and swallows them): this
 * function never pretends a record happened when the database transaction failed.
 */
export async function recordSettingsAppChange(
  changedKeys: readonly string[]
): Promise<RecordSettingsAppChangeResult> {
  const current = installed
  if (current === null) return { recorded: false, portableChange: false }
  if (!hasPortableSettingsChange(changedKeys)) {
    return { recorded: false, portableChange: false }
  }
  if (!current.recordingEnabled) return { recorded: false, portableChange: true }

  const value = pickPortableSettings(current.store.readAll())
  const payload = canonicalJson(value)
  const db = await current.getDb()
  const recorded = await db.transaction(async (tx) => {
    // Dedupe: the newest recorded payload is the last state the account knows. Writing the same
    // effective values again (a saved-but-unchanged theme, a back-and-forth) appends nothing.
    const rows = await tx.execute(sql`
      select payload from data_change
      where dataset = ${SETTINGS_APP_DATASET}
      order by seq desc
      limit 1
    `)
    const latest = (rows.rows as Array<{ payload: string }>)[0]?.payload
    if (latest === payload) return false
    // Fixed identity first: `recordUpsert` resolves the mapping before appending, so it must find
    // the deterministic id instead of creating a random one.
    await tx.execute(sql`
      insert into data_entity_map (dataset, local_id, sync_id)
      values (${SETTINGS_APP_DATASET}, ${SETTINGS_APP_LOCAL_ID}, ${SETTINGS_APP_ENTITY_ID})
      on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
    `)
    await current.recorder.recordUpsert(tx, {
      dataset: SETTINGS_APP_DATASET,
      localId: SETTINGS_APP_LOCAL_ID,
      value
    })
    return true
  })
  if (recorded) current.notifyLocalChange?.()
  return { recorded, portableChange: true }
}
