/**
 * Composition root of the `plugins.state` data-platform dataset (core, both editions).
 *
 * This module is the only place that joins the Electron-free sync engine
 * (`data-platform/app/plugins-state-sync.ts`) to the plugin host and the filesystem:
 *
 * - **recorder trigger**: `ctx.requestSync()` (the host capability a plugin calls after persisting its
 *   tables/settings) records the plugin's current snapshot;
 * - **effect delivery**: after a remote apply / backup restore / plugin load, pending rows are handed
 *   to the plugin (`PLUGIN_SYNC_SNAPSHOT.import`) or written to `plugin-state/<id>.json`;
 * - **plugin lifecycle**: a plugin load/enable flushes pending rows (a new device receives data for a
 *   plugin that is installed later), and a "delete all data" purge marks the row delivered so purged
 *   data is not re-imported immediately;
 * - **ports installation**: the exporter/importer call `flushPluginsStateEffects()` through this
 *   module, so backup restore and live sync share one effect boundary.
 *
 * Edition independence: nothing here imports Lattice. `recordingEnabled` is false in a pristine build
 * (no sync engine), so only the local store of record + backups are written there. The legacy-hub
 * migration lives in the connected seam (`cloud/plugin-state-migration.ts`) and plugs into the same
 * engine.
 *
 * `registerPluginsIpc()` calls {@link installPluginStateSync}; `installed` is a module singleton so a
 * second call (tests, re-init) replaces the ports instead of double-registering listeners below.
 */
import { app } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import logger from 'electron-log'
import {
  getDatabaseInstanceWhenAvailable,
  onDatabaseInstanceChanged
} from '../database/instance.ts'
import { getOrm } from '../database/orm.ts'
import {
  clearPluginsStateSync,
  flushPluginsStateEffects,
  handlePluginsStatePurged,
  installPluginsStateSync,
  recordPluginsStateChange,
  reconcileFileBackedPluginState,
  type PluginsStateSyncPorts
} from '../data-platform/app/plugins-state-sync.ts'
import { changeRecorder, notifyLocalChange, recordingEnabled } from '../data-platform/live.ts'
import { APP_EVENT_PLUGIN_DATA_PURGED } from '../plugins/app-hooks.ts'
import { onAppEvent } from '../plugins/app-events.ts'
import { pluginSyncSnapshot } from '../plugins/contributions.ts'
import { setPluginSyncRequester } from '../plugins/context.ts'
import { isExternalMainLoaded } from '../plugins/host.ts'
import { scanExternalPlugins } from '../plugins/scanner.ts'
import { renameSyncWithRetry } from '../shared/rename-with-retry.ts'
import { PLUGIN_STATE_DIR_NAME } from '../storage/account-data.ts'

/** `plugin-state` directory name under userData (plugins write their settings there themselves). */
const PLUGIN_STATE_DIR = PLUGIN_STATE_DIR_NAME
/** Hooks the plugin IPC layer provides (avoids importing `ipc/plugins.ts` back: a cycle). */
export interface PluginStateSyncHostHooks {
  /** Subscribes to the `plugin-state-changed` broadcast (install/uninstall/enable/disable). */
  subscribeStateChanged(listener: () => void): () => void
}

let installed = false
let unsubscribeStateChanged: (() => void) | null = null
let unsubscribePurged: (() => void) | null = null
let unsubscribeDatabase: (() => void) | null = null

/** Absolute path of one plugin's settings file. */
function pluginStatePath(pluginId: string): string {
  return path.join(app.getPath('userData'), PLUGIN_STATE_DIR, `${pluginId}.json`)
}

/**
 * Writes a plugin's settings file atomically.
 *
 * A snapshot plugin's data is never written here (see the effect runner): this is only the fallback
 * for plugins that have no `PLUGIN_SYNC_SNAPSHOT` and treat the file as their data.
 */
function writePluginStateFile(pluginId: string, data: unknown): boolean {
  let text: string
  try {
    text = JSON.stringify(data)
  } catch (error) {
    logger.warn(
      `[PluginStateSync] ${pluginId}: payload is not JSON-serializable, not writing`,
      error
    )
    return false
  }
  const file = pluginStatePath(pluginId)
  const tmp = `${file}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, text, 'utf-8')
    renameSyncWithRetry(tmp, file)
    return true
  } catch (error) {
    logger.warn(`[PluginStateSync] Failed to write plugin-state/${pluginId}.json:`, error)
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // Failing to clean up the temp file is not worth reporting
    }
    return false
  }
}

/** Production ports: read the plugin payload, deliver via the contribution, write the file fallback. */
const ports: PluginsStateSyncPorts = {
  async readData(pluginId) {
    const snapshot = pluginSyncSnapshot(pluginId)
    if (snapshot) {
      try {
        const data = await snapshot.export()
        if (data === undefined) return null
        // Validate serializability now, so a broken exporter never records an unusable payload.
        JSON.stringify(data)
        return { data, mode: 'snapshot' }
      } catch (error) {
        logger.warn(
          `[PluginStateSync] ${pluginId}: snapshot export failed; nothing recorded this time:`,
          error
        )
        return null
      }
    }
    try {
      const text = fs.readFileSync(pluginStatePath(pluginId), 'utf-8')
      return { data: JSON.parse(text) as unknown, mode: 'file' }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code !== 'ENOENT') {
        logger.warn(`[PluginStateSync] Failed to read plugin-state/${pluginId}.json:`, error)
      }
      return null
    }
  },

  async deliver(pluginId, data) {
    const snapshot = pluginSyncSnapshot(pluginId)
    if (!snapshot) return 'no-contribution'
    if (!snapshot.import) return 'no-importer'
    await snapshot.import(data)
    return 'imported'
  },

  isLoaded(pluginId) {
    return isExternalMainLoaded(pluginId)
  },

  writeStateFile: writePluginStateFile
}

/**
 * Flushes pending rows now (backup restore / live sync hook).
 *
 * Exported for the two post-apply call sites; delivery failures are logged here (the store of record
 * keeps the row pending) and never thrown to the caller's transaction.
 */
export function flushPluginStateEffects(): Promise<void> {
  return flushPluginsStateEffects().then((result) => {
    for (const failure of result.failures) {
      logger.warn(
        `[PluginStateSync] Failed to deliver plugin state for ${failure.pluginId}: ${failure.message}`
      )
    }
  })
}

/** Records one plugin's current data (best effort; failures are logged, never thrown further). */
function recordPluginState(pluginId: string): void {
  void recordPluginsStateChange(pluginId)
    .then((result) => {
      if (result.recorded) {
        logger.info(
          `[PluginStateSync] Recorded plugin state: ${pluginId} (outbox: ${result.outbox ? 'yes' : 'no'})`
        )
      }
    })
    .catch((error: unknown) => {
      logger.warn(`[PluginStateSync] Failed to record plugin state for ${pluginId}:`, error)
    })
}

/**
 * Reconciles the settings files of installed plugins that are not currently loaded.
 *
 * A plugin's own `ctx.requestSync()` is the normal signal; this catches a settings write from a
 * plugin that never calls it (or from an older build) at the next lifecycle broadcast. Snapshot-mode
 * rows are skipped inside the engine.
 */
function reconcileInstalledPlugins(): void {
  for (const plugin of scanExternalPlugins()) {
    if (isExternalMainLoaded(plugin.id)) continue
    void reconcileFileBackedPluginState(plugin.id).catch((error: unknown) => {
      logger.warn(`[PluginStateSync] Failed to reconcile plugin state for ${plugin.id}:`, error)
    })
  }
}

/**
 * Installs the production ports and the lifecycle wiring. Idempotent: a second call only replaces the
 * ports (the listeners are registered once).
 */
export function installPluginStateSync(hooks: PluginStateSyncHostHooks): void {
  installPluginsStateSync({
    getDb: getOrm,
    recorder: changeRecorder,
    recordingEnabled,
    notifyLocalChange,
    ports
  })
  if (installed) return
  installed = true

  // A plugin documents that it calls this after persisting its data; it is the primary trigger.
  setPluginSyncRequester((pluginId) => recordPluginState(pluginId))

  // Enable/disable/install/uninstall: a loaded snapshot plugin can now import its pending data, and
  // an unloaded file-backed plugin's settings file is reconciled.
  unsubscribeStateChanged = hooks.subscribeStateChanged(() => {
    reconcileInstalledPlugins()
    void flushPluginsStateEffects().catch((error: unknown) => {
      logger.warn('[PluginStateSync] Failed to deliver pending plugin state:', error)
    })
  })

  // "Uninstall and delete all data": keep the revision but never re-deliver the purged payload.
  unsubscribePurged = onAppEvent(APP_EVENT_PLUGIN_DATA_PURGED, (payload) => {
    const record = payload as { pluginId?: unknown } | null
    const id = typeof record?.pluginId === 'string' ? record.pluginId : ''
    if (id !== '') {
      void handlePluginsStatePurged(id).catch((error: unknown) => {
        logger.warn(`[PluginStateSync] Failed to mark purged plugin state for ${id}:`, error)
      })
    }
  })

  // Deliver rows that arrived before this process started / before the database was open, and again
  // whenever the database instance is replaced (account switch, vault unlock).
  void getDatabaseInstanceWhenAvailable()
    .then(() => flushPluginStateEffects())
    .catch(() => undefined)
  unsubscribeDatabase = onDatabaseInstanceChanged((db) => {
    if (db === null) return
    void flushPluginStateEffects().catch((error: unknown) => {
      logger.warn('[PluginStateSync] Failed to deliver plugin state after a database swap:', error)
    })
  })
}

/** Removes the lifecycle wiring (tests / process teardown). */
export function uninstallPluginStateSync(): void {
  unsubscribeStateChanged?.()
  unsubscribeStateChanged = null
  unsubscribePurged?.()
  unsubscribePurged = null
  unsubscribeDatabase?.()
  unsubscribeDatabase = null
  setPluginSyncRequester(null)
  clearPluginsStateSync()
  installed = false
}
