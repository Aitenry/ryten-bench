/**
 * Connected-only migration of the retired hub plugin-data channel into `plugins.state`.
 *
 * The legacy `/v1/hub` data sync kept plugin data in three local places: the opaque snapshot each
 * plugin exported (uploaded to the hub), its last merge-base copy
 * (`plugin-state/.lattice-sync-base/<id>.json`, the cloud snapshot of the last successful sync), and
 * `plugin-state/<id>.json` for plugins without a snapshot contribution; `lattice-sync.json` held the
 * per-plugin data revisions. With the data platform owning plugin state, the first connected startup
 * after the upgrade imports that local data into `plugin_state_sync` (and queues it in the outbox), so
 * existing users keep their data and the account converges on the new dataset. The migration itself is
 * Electron-free (`data-platform/app/plugins-state-sync.ts`); this module only reads the legacy files
 * and installs the retry loop.
 *
 * Why it lives in the connected seam: `lattice-sync.json` is Lattice code. Importing this module from
 * core would leak a Lattice marker into a pristine bundle, so `cloud/connected.ts` installs it from
 * `installCloud()` and a pristine build never sees it.
 *
 * Timing / retry: the payload of a snapshot plugin can only be read while its main module is loaded
 * (`export()`). Startup loads plugins before the database opens, but an account switch reconnects the
 * database *before* reloading plugin mains, and a plugin may be disabled. Such plugins are reported
 * as `pending` and retried a bounded number of times; if one never resolves, the marker simply stays
 * unset and the next startup tries again (idempotent: already-migrated plugins are never overwritten).
 */
import { app } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import logger from 'electron-log'
import {
  getDatabaseInstanceWhenAvailable,
  onDatabaseInstanceChanged
} from '../database/instance.ts'
import {
  isLegacyPluginStateMigrated,
  migrateLegacyPluginState,
  type LegacyPluginStateSource
} from '../data-platform/app/plugins-state-sync.ts'
import { notifyLocalChange } from '../data-platform/live.ts'
import { pluginSyncSnapshot } from '../plugins/contributions.ts'
import { isEnabledPlugin } from '../plugins/host.ts'
import { scanExternalPlugins } from '../plugins/scanner.ts'
import { LATTICE_SYNC_FILENAME, PLUGIN_STATE_DIR_NAME } from '../storage/account-data.ts'

/** Legacy sync cache file name (hub plugin-data sync; read once by the migration). */
const LEGACY_SYNC_CACHE_FILE = LATTICE_SYNC_FILENAME
const PLUGIN_STATE_DIR = PLUGIN_STATE_DIR_NAME
/**
 * Legacy merge-base directory (`plugin-state/.lattice-sync-base/<id>.json`): the cloud snapshot of
 * the last successful hub sync. It is the only local copy of a snapshot plugin's payload when the
 * plugin's main module is not loaded (disabled), so the migration uses it instead of dropping that
 * plugin's data.
 */
const LEGACY_MERGE_BASE_DIR = '.lattice-sync-base'

/** Retry policy for snapshot plugins whose main module is not loaded yet. */
const RETRY_DELAY_MS = 3_000
const MAX_RETRIES = 20

interface LegacyCacheShape {
  revs: Record<string, number>
  snapshotPlugins: Set<string>
}

let installed = false
let retries = 0
let retryTimer: NodeJS.Timeout | null = null
let running: Promise<void> | null = null
let databaseUnsubscribe: (() => void) | null = null

/** Reads `lattice-sync.json`; a missing/corrupt file degrades to "nothing to migrate". */
function readLegacyCache(): LegacyCacheShape {
  const revs: Record<string, number> = {}
  const snapshotPlugins = new Set<string>()
  const file = path.join(app.getPath('userData'), LEGACY_SYNC_CACHE_FILE)
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown
    if (typeof parsed !== 'object' || parsed === null) return { revs, snapshotPlugins }
    const record = parsed as Record<string, unknown>
    const rawRevs = record.revs
    if (typeof rawRevs === 'object' && rawRevs !== null) {
      for (const [pluginId, value] of Object.entries(rawRevs as Record<string, unknown>)) {
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          revs[pluginId] = value
        }
      }
    }
    const rawSnapshotPlugins = record.snapshotPlugins
    if (typeof rawSnapshotPlugins === 'object' && rawSnapshotPlugins !== null) {
      for (const [pluginId, value] of Object.entries(
        rawSnapshotPlugins as Record<string, unknown>
      )) {
        if (value === true && pluginId.trim() !== '') snapshotPlugins.add(pluginId)
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code !== 'ENOENT') {
      logger.warn(
        `[PluginStateMigration] Failed to read ${LEGACY_SYNC_CACHE_FILE}; skipping the legacy migration:`,
        error
      )
    }
  }
  return { revs, snapshotPlugins }
}

/** Reads every `plugin-state/<id>.json`; corrupt files are skipped, never block the migration. */
function readLegacyStateFiles(): Map<string, unknown> {
  const files = new Map<string, unknown>()
  const dir = path.join(app.getPath('userData'), PLUGIN_STATE_DIR)
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code !== 'ENOENT') {
      logger.warn('[PluginStateMigration] Failed to list plugin-state files:', error)
    }
    return files
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const pluginId = name.slice(0, -'.json'.length)
    if (pluginId === '' || pluginId.startsWith('.')) continue
    try {
      const text = fs.readFileSync(path.join(dir, name), 'utf-8')
      files.set(pluginId, JSON.parse(text) as unknown)
    } catch (error) {
      logger.warn(`[PluginStateMigration] Skipping unreadable plugin-state/${name}:`, error)
    }
  }
  return files
}

/** Reads every legacy merge base (`{ rev, at, data }`) under `plugin-state/.lattice-sync-base`. */
function readLegacyMergeBases(): Map<string, { rev: number; data: unknown }> {
  const bases = new Map<string, { rev: number; data: unknown }>()
  const dir = path.join(app.getPath('userData'), PLUGIN_STATE_DIR, LEGACY_MERGE_BASE_DIR)
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code !== 'ENOENT') {
      logger.warn('[PluginStateMigration] Failed to list legacy merge bases:', error)
    }
    return bases
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const pluginId = name.slice(0, -'.json'.length)
    if (pluginId === '' || pluginId.startsWith('.')) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')) as unknown
      if (typeof parsed !== 'object' || parsed === null) continue
      const record = parsed as Record<string, unknown>
      if (typeof record.rev !== 'number' || !Number.isFinite(record.rev) || record.rev < 0) continue
      if (!('data' in record)) continue
      bases.set(pluginId, { rev: record.rev, data: record.data })
    } catch (error) {
      logger.warn(`[PluginStateMigration] Skipping unreadable merge base ${name}:`, error)
    }
  }
  return bases
}

/**
 * Builds the migration input: file-backed plugins from disk, snapshot plugins from their merge base
 * (last hub-synced cloud snapshot) and re-resolved from their loaded `export()` by
 * {@link collectLegacySourceAsync}. A snapshot plugin that is installed but not loaded and has no
 * merge base is reported as pending instead of falling back to its settings file (that file is not
 * the plugin's data).
 */
function collectLegacySource(): LegacyPluginStateSource {
  const cache = readLegacyCache()
  const files = readLegacyStateFiles()
  const bases = readLegacyMergeBases()
  const installedIds = new Set(scanExternalPlugins().map((plugin) => plugin.id))
  const revs: Record<string, number> = { ...cache.revs }
  const exports = new Map<string, unknown>()
  for (const [pluginId, base] of bases) {
    if (!installedIds.has(pluginId)) continue
    exports.set(pluginId, base.data)
    revs[pluginId] = Math.max(revs[pluginId] ?? 0, base.rev)
  }
  const pending: string[] = []
  for (const pluginId of cache.snapshotPlugins) {
    if (!installedIds.has(pluginId)) continue
    // The merge base already carries the last hub-synced payload: migrate it now. A loaded plugin's
    // export can only be fresher than the base for edits made after the last hub sync, and the next
    // `ctx.requestSync()` (or the lifecycle reconcile) records those as a new revision.
    if (exports.has(pluginId)) continue
    // Only enabled plugins can ever load; a permanently disabled one keeps the marker unset, which
    // only costs a cheap rescan on the next startup.
    if (isEnabledPlugin(pluginId)) pending.push(pluginId)
  }
  return { files, revs, exports, pendingPluginIds: pending }
}

/** Gives async exporters one more chance: an async export cannot be awaited from a sync collector. */
async function collectLegacySourceAsync(): Promise<LegacyPluginStateSource> {
  const source = collectLegacySource()
  const exports = new Map(source.exports)
  const pending: string[] = []
  for (const pluginId of source.pendingPluginIds) {
    const snapshot = pluginSyncSnapshot(pluginId)
    if (!snapshot?.export) {
      pending.push(pluginId)
      continue
    }
    try {
      const data = await snapshot.export()
      if (data === undefined) pending.push(pluginId)
      else exports.set(pluginId, data)
    } catch {
      // Still unavailable: stays pending.
      pending.push(pluginId)
    }
  }
  return { files: source.files, revs: source.revs, exports, pendingPluginIds: pending }
}

function scheduleRetry(): void {
  if (retryTimer !== null) return
  if (retries >= MAX_RETRIES) {
    logger.warn(
      '[PluginStateMigration] Some snapshot plugins could not be read; the legacy migration stays pending and retries on the next startup'
    )
    return
  }
  retryTimer = setTimeout(() => {
    retryTimer = null
    retries += 1
    void runMigration()
  }, RETRY_DELAY_MS)
  retryTimer.unref?.()
}

async function runMigration(): Promise<void> {
  if (running !== null) return running
  running = (async () => {
    let databaseReady = false
    try {
      await getDatabaseInstanceWhenAvailable()
      databaseReady = true
    } catch {
      // Locked profile / startup gate: the database-instance listener retries.
      return
    }
    if (!databaseReady) return
    try {
      if (await isLegacyPluginStateMigrated()) return
      const source = await collectLegacySourceAsync()
      const result = await migrateLegacyPluginState(source)
      if (result.skipped) return
      if (result.migrated > 0) {
        logger.info(
          `[PluginStateMigration] Migrated ${result.migrated} plugin state(s) from the retired hub sync into plugins.state`
        )
        // Wake the sync loop so the migrated rows reach the account without waiting for a local edit.
        notifyLocalChange()
      }
      if (result.pending > 0) {
        logger.info(
          `[PluginStateMigration] ${result.pending} snapshot plugin(s) not loaded yet; will retry`
        )
        scheduleRetry()
      }
    } catch (error) {
      logger.warn(
        '[PluginStateMigration] Legacy plugin-state migration failed (best effort):',
        error
      )
      scheduleRetry()
    }
  })().finally(() => {
    running = null
  })
  return running
}

/**
 * Installs the one-shot migration (idempotent). Called from the connected `installCloud()`; a second
 * call only re-arms the migration after an account/database swap.
 */
export function installPluginStateMigration(): void {
  if (installed) {
    void runMigration()
    return
  }
  installed = true
  // A database instance change means a new account data space: the marker lives in that database, so
  // the migration runs again for it.
  databaseUnsubscribe = onDatabaseInstanceChanged((db) => {
    if (db === null) return
    retries = 0
    void runMigration()
  })
  void runMigration()
}

/** Removes the listeners (tests / teardown). */
export function uninstallPluginStateMigration(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  databaseUnsubscribe?.()
  databaseUnsubscribe = null
  installed = false
}
