import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import logger from 'electron-log'
import { broadcastPluginStateChanged, onPluginStateChanged } from '../ipc/plugins'
import { isEnabledPlugin, loadExternalMain, unloadExternalMain } from '../plugins/host'
import { isInstallRemoved, setEnabledOverride } from '../plugins/store'
import { scanExternalPlugins } from '../plugins/scanner'
import { LatticeApiError, isLatticeLoggedIn, latticeErrorMessage, latticeRequest } from './client'
import { profileSyncGuard } from '../profiles/runtime'
import { getLatticeAutoInstallMissing } from './settings'
import { getLatticeDeviceId } from './session'
import { renameSyncWithRetry } from '../shared/rename-with-retry.ts'
import { LATTICE_SYNC_FILENAME } from '../storage/account-data.ts'

import type {
  LatticeInstallPutBody,
  LatticeInstallResult,
  LatticeInstallSummary,
  LatticeRemoteInstall,
  LatticeSyncAutoInstallFailure,
  LatticeSyncAutoInstallItem,
  LatticeSyncAutoInstallResult,
  LatticeSyncDetails,
  LatticeSyncDirection,
  LatticeSyncOptions,
  LatticeSyncOrphanReason,
  LatticeSyncOrphanedItem,
  LatticeSyncResult
} from './types'

/**
 * Install-record sync with the Lattice plugin hub (`/v1/hub/installs`).
 *
 * This module is what remains of the historical `/v1/hub` client sync after plugin **data** moved to
 * the data platform (`plugins.state`): the hub is the plugin repository/installation record store,
 * not a data channel. It keeps:
 *
 * - **push**: per installed plugin `PUT /v1/hub/installs/{id}` with the version, the enabled state and
 *   the device id — **no data and no `data_rev`**;
 * - **pull**: `GET /v1/hub/installs` (the install list, never `include_data`); applies the cloud enabled
 *   state and auto-restores plugins that have a platform install record but no local package (new
 *   machine / reinstall / deleted directory);
 * - **orphaned records**: a platform record whose plugin was deleted is marked (local package and data
 *   are kept, never auto-deleted) and shown in the sync details;
 * - **triggers**: pull after startup/login; a debounced push after plugin lifecycle changes;
 * - the local `lattice-sync.json` cache (still named after the historical sync for profile-data
 *   compatibility) holds the last result, the orphaned markers and the plugin source locations.
 *
 * Plugin **data** is no longer read, pushed or pulled here: it syncs through the data platform's
 * `plugins.state` dataset (`data-platform/app/plugins-state-sync.ts`), and the settings UI says so.
 * There is deliberately no data revision, merge base or conflict handling left in this module.
 */

const SYNC_CACHE_FILE = LATTICE_SYNC_FILENAME
const PUSH_DEBOUNCE_MS = 5_000

interface LatticeSyncCacheFile {
  last?: LatticeSyncResult
  /**
   * Install records whose plugin was deleted from the platform (orphaned). The local plugin directory
   * and data are kept, only the marker is added; the marker clears automatically when the plugin
   * reappears. The "records deleted from the platform" section in sync details reads this cache.
   */
  orphaned?: LatticeSyncOrphanedItem[]
  /**
   * Local location of the plugin source (attachment info after install/republish).
   *
   * Local cache only (not part of push/pull): the source location also comes from source.json on
   * disk; this record is for troubleshooting and for quickly knowing where the source was after a
   * cold start.
   */
  sources?: Record<string, LatticeSourceCacheEntry>
}

/** Cached local location of a plugin's source (`sources[pluginId]` in `lattice-sync.json`) */
export interface LatticeSourceCacheEntry {
  path: string
  version?: string
  sha256?: string
  managed?: string
  at: number
}

interface LatticeInstallSyncHooks {
  /** A sync finished (wired in index.ts to broadcast `lattice:sync-state` and refresh state) */
  onSyncState?: (result: LatticeSyncResult) => void
  /** Sync changed the enabled state etc. (wired in index.ts to broadcast `lattice:state-changed`) */
  onStateChanged?: () => void
  /**
   * Automatic restore on a new machine: calls the existing install flow (download package + source
   * + write install record).
   *
   * Injected as a hook instead of importing `./hub` directly: `hub.ts` depends back on this module's
   * `recordLatticeSourceCache`, and static mutual imports easily produce half-initialized objects
   * under the CJS bundle; `lattice/index.ts` does the wiring instead.
   * When not wired (standalone unit tests / abnormal assembly), automatic restore degrades to a
   * `pending` list instead of crashing.
   */
  installPlugin?: (pluginId: string, version?: string) => Promise<LatticeInstallResult>
}

let hooks: LatticeInstallSyncHooks = {}
let cache: LatticeSyncCacheFile | null = null
let lastResult: LatticeSyncResult | null = null
let running: Promise<LatticeSyncResult> | null = null
let debounceTimer: NodeJS.Timeout | null = null
/** pull broadcasts plugin-state-changed when applying the cloud enabled state: suppress the debounced push it would trigger */
let suppressPush = false
/**
 * Suspends sync while the account data space is being switched (see `pauseLatticeSync`).
 *
 * The switch swaps `lattice-sync.json` — one of the files this module reads and writes, so it must
 * stay completely idle during the switch window.
 */
let paused = false

/** Wired by `lattice/index.ts` at startup (avoids the installs → index circular dependency) */
export function configureLatticeInstalls(next: LatticeInstallSyncHooks): void {
  hooks = next
}

// ---------- Small helpers ----------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function syncCachePath(): string {
  return path.join(app.getPath('userData'), SYNC_CACHE_FILE)
}

/** Reads `lattice-sync.json` (a corrupt file falls back to an empty cache without blocking sync) */
function loadSyncCache(): LatticeSyncCacheFile {
  if (cache) return cache
  let last: LatticeSyncResult | undefined
  const sources: Record<string, LatticeSourceCacheEntry> = {}
  const orphaned: LatticeSyncOrphanedItem[] = []
  try {
    const parsed = JSON.parse(fs.readFileSync(syncCachePath(), 'utf-8')) as unknown
    const record = asRecord(parsed)
    const rawLast = asRecord(record?.last)
    if (rawLast && typeof rawLast.at === 'number') last = rawLast as unknown as LatticeSyncResult
    const rawOrphaned = Array.isArray(record?.orphaned) ? record.orphaned : []
    for (const value of rawOrphaned) {
      const entry = asRecord(value)
      const pluginId = readString(entry?.plugin_id)
      if (!pluginId) continue
      orphaned.push({
        plugin_id: pluginId,
        ...(readOptionalString(entry?.version)
          ? { version: readOptionalString(entry?.version) }
          : {}),
        reason: entry?.reason === 'not_found' ? 'not_found' : 'plugin_deleted',
        at: typeof entry?.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0,
        ...(readOptionalString(entry?.error) ? { error: readOptionalString(entry?.error) } : {})
      })
    }
    const rawSources = asRecord(record?.sources)
    if (rawSources) {
      for (const [pluginId, value] of Object.entries(rawSources)) {
        const entry = asRecord(value)
        if (!entry) continue
        const entryPath = readString(entry.path)
        if (!entryPath) continue
        sources[pluginId] = {
          path: entryPath,
          ...(readOptionalString(entry.version)
            ? { version: readOptionalString(entry.version) }
            : {}),
          ...(readOptionalString(entry.sha256) ? { sha256: readOptionalString(entry.sha256) } : {}),
          ...(readOptionalString(entry.managed)
            ? { managed: readOptionalString(entry.managed) }
            : {}),
          at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0
        }
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code !== 'ENOENT')
      logger.warn('[Lattice] Failed to read lattice-sync.json, using empty cache:', err)
  }
  cache = {
    last,
    ...(orphaned.length > 0 ? { orphaned } : {}),
    ...(Object.keys(sources).length > 0 ? { sources } : {})
  }
  return cache
}

/**
 * Records the local location of a plugin's source (called after downloading the source on install /
 * after a successful republish).
 *
 * Local cache only, not part of push/pull; failures only warn (the source is already on disk, the
 * cache is just attachment info).
 */
export function recordLatticeSourceCache(
  pluginId: string,
  entry: Omit<LatticeSourceCacheEntry, 'at'>
): void {
  const id = String(pluginId ?? '').trim()
  if (!id) return
  try {
    const store = loadSyncCache()
    store.sources = { ...(store.sources ?? {}), [id]: { ...entry, at: Date.now() } }
    saveSyncCache()
  } catch (err) {
    logger.warn('[Lattice] Failed to record source cache (source itself is unaffected):', err)
  }
}

function saveSyncCache(): void {
  const file = syncCachePath()
  const tmp = `${file}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, `${JSON.stringify(cache ?? {}, null, 2)}\n`, 'utf-8')
    renameSyncWithRetry(tmp, file)
  } catch (err) {
    logger.warn('[Lattice] Failed to write lattice-sync.json:', err)
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // Failing to clean up the temp file does not matter
    }
  }
}

function mapRemoteInstall(raw: unknown): LatticeRemoteInstall {
  const record = asRecord(raw) ?? {}
  const pluginRaw = asRecord(record.plugin)
  return {
    plugin_id: readString(record.plugin_id),
    version: readOptionalString(record.version),
    enabled: typeof record.enabled === 'boolean' ? record.enabled : undefined,
    updated_at: readOptionalString(record.updated_at),
    plugin: pluginRaw
      ? {
          name: readOptionalString(pluginRaw.name),
          icon: readOptionalString(pluginRaw.icon),
          latest_version: readOptionalString(pluginRaw.latest_version),
          status: readOptionalString(pluginRaw.status)
        }
      : null,
    // The platform shows a deleted plugin in two ways: an explicit `plugin:null`, or the plugin row
    // still present after a soft delete (`status:'removed'`). When an old platform has neither
    // field, do not treat it as deleted (that would mark every record from old platforms orphaned).
    plugin_deleted:
      ('plugin' in record && record.plugin === null) ||
      readOptionalString(pluginRaw?.status) === 'removed'
  }
}

// ---------- Local view ----------

/** Return of `lattice:hub-installs`: locally installed plugins */
export function listLatticeLocalInstalls(): LatticeInstallSummary[] {
  return scanExternalPlugins().map((plugin) => ({
    plugin_id: plugin.id,
    version: plugin.manifest.version,
    enabled: isEnabledPlugin(plugin.id)
  }))
}

export function getLastLatticeSyncResult(): LatticeSyncResult | null {
  if (!lastResult) {
    const cached = loadSyncCache().last
    if (cached) lastResult = cached
  }
  return lastResult
}

// ---------- Orphaned install records (plugin deleted from the platform; local data kept, only marked) ----------

/** Install records still marked "deleted from the platform" (local plugin directory and data kept, never auto-deleted) */
export function listLatticeSyncOrphaned(): LatticeSyncOrphanedItem[] {
  return [...(loadSyncCache().orphaned ?? [])]
}

/**
 * Marks/updates an orphaned record (idempotent: one record per plugin).
 *
 * `at` keeps the first marking time; `reason`/`error` are overwritten by the latest observation (so
 * the latest cause is visible if the platform deletes the plugin again). Clearing only happens when
 * pull observes the plugin visible again (a successful push does not mean the plugin still exists,
 * see pushInstallRecords).
 */
function markLatticeOrphaned(
  pluginId: string,
  version: string | undefined,
  reason: LatticeSyncOrphanReason,
  error?: string
): void {
  const id = String(pluginId ?? '').trim()
  if (!id) return
  const store = loadSyncCache()
  const existing = store.orphaned?.find((entry) => entry.plugin_id === id)
  const next: LatticeSyncOrphanedItem = {
    plugin_id: id,
    ...(version ? { version } : existing?.version ? { version: existing.version } : {}),
    reason,
    at: existing?.at ?? Date.now(),
    ...(error ? { error } : existing?.error ? { error: existing.error } : {})
  }
  store.orphaned = [...(store.orphaned ?? []).filter((entry) => entry.plugin_id !== id), next]
  saveSyncCache()
  logger.warn(
    `[Lattice] Install record '${id}' marked orphaned (${reason}): ${error ?? 'plugin deleted on platform'}; local package and data kept, not deleted`
  )
}

/** The plugin reappears on the platform (pull observes a non-null `plugin`): clear the orphaned flag; local data is unaffected */
function clearLatticeOrphaned(pluginId: string): boolean {
  const id = String(pluginId ?? '').trim()
  if (!id) return false
  const store = loadSyncCache()
  const orphaned = store.orphaned ?? []
  if (!orphaned.some((entry) => entry.plugin_id === id)) return false
  store.orphaned = orphaned.filter((entry) => entry.plugin_id !== id)
  saveSyncCache()
  logger.info(
    `[Lattice] Install record '${id}' is no longer orphaned (plugin is back on the platform)`
  )
  return true
}

/** `lattice:sync-details`: the last install-record sync result and the orphaned records */
export function getLatticeSyncDetails(): LatticeSyncDetails {
  return {
    last: getLastLatticeSyncResult(),
    orphaned: listLatticeSyncOrphaned()
  }
}

// ---------- push / pull (install records only) ----------

/** Push hit a "deleted from the platform" error (404/410) */
function isOrphanedPushError(err: unknown): err is LatticeApiError {
  return err instanceof LatticeApiError && (err.status === 404 || err.status === 410)
}

/**
 * Pushes install records plugin by plugin. **No plugin data is sent** (the hub is no longer a data
 * channel): only version, enabled state and device id.
 *
 * - 410/404: the plugin the install record points to was deleted from the platform → **keep the
 *   local plugin directory and its data**, only mark the record `orphaned` (visible in sync details),
 *   never auto-delete user data, and do not interrupt other plugins.
 */
async function pushInstallRecords(): Promise<{
  pushed: number
  orphaned: LatticeSyncOrphanedItem[]
}> {
  const deviceId = getLatticeDeviceId() ?? undefined
  let pushed = 0
  for (const plugin of scanExternalPlugins()) {
    const body: LatticeInstallPutBody = {
      version: plugin.manifest.version,
      enabled: isEnabledPlugin(plugin.id),
      device_id: deviceId
    }
    try {
      await latticeRequest<LatticeRemoteInstall>(
        `/v1/hub/installs/${encodeURIComponent(plugin.id)}`,
        { method: 'PUT', body }
      )
      // Note: a successful push only means the platform accepted the install record, **not that the
      // plugin still exists in the plugin hub** (the platform accepts install upserts for deleted
      // plugins too). So the orphaned flag is cleared only when pull observes "plugin visible again
      // (plugin field non-null)" — see pullInstallRecords.
      pushed += 1
    } catch (err) {
      if (isOrphanedPushError(err)) {
        // The platform deleted this plugin: keep the local record and mark it orphaned (no data
        // deletion, no interruption of other plugins)
        markLatticeOrphaned(
          plugin.id,
          plugin.manifest.version,
          err.status === 410 ? 'plugin_deleted' : 'not_found',
          latticeErrorMessage(err)
        )
        continue
      }
      throw err
    }
  }
  saveSyncCache()
  return { pushed, orphaned: listLatticeSyncOrphaned() }
}

/** Result of auto-restoring one plugin (success carries restore info, failure carries a readable reason) */
type AutoInstallOutcome =
  | { ok: true; item: LatticeSyncAutoInstallItem }
  | { ok: false; failure: LatticeSyncAutoInstallFailure }

/**
 * Auto-restores a plugin that "has a platform install record but no local package" (new machine/
 * reinstall/user deleted the directory).
 *
 * Reuses the existing install flow (download package → sha256 verify → unpack/install → download
 * source → write install record) and applies the enabled state from the cloud install record.
 * **Errors are not swallowed**: failure reasons are returned as-is in the sync result
 * (autoInstall.failed) and shown one by one by the UI.
 */
async function autoInstallMissingPlugin(item: LatticeRemoteInstall): Promise<AutoInstallOutcome> {
  const pluginId = item.plugin_id
  const version = item.version || undefined
  const failure = (error: string): AutoInstallOutcome => ({
    ok: false,
    failure: { plugin_id: pluginId, ...(version ? { version } : {}), error }
  })
  const installer = hooks.installPlugin
  if (!installer)
    return failure(
      'The main process has no install capability wired, so missing plugins cannot be restored automatically (retry or install manually)'
    )
  try {
    logger.info(
      `[Lattice] Plugin ${pluginId}${version ? `@${version}` : ''} missing locally (platform install record exists), auto-restoring...`
    )
    const result = await installer(pluginId, version)
    if (!result.ok) {
      logger.warn(
        `[Lattice] Failed to auto-restore ${pluginId} (other plugins unaffected): ${result.error}`
      )
      return failure(result.error || 'Install failed')
    }
    // Enabled state: installs are enabled by default; when the cloud record explicitly says disabled, follow it (never re-enable a plugin the user disabled)
    if (typeof item.enabled === 'boolean' && item.enabled !== isEnabledPlugin(pluginId)) {
      setEnabledOverride(pluginId, item.enabled)
      try {
        if (item.enabled) loadExternalMain(pluginId)
        else unloadExternalMain(pluginId)
        logger.info(
          `[Lattice] Applied cloud enabled state to ${pluginId} after auto-restore: ${item.enabled}`
        )
      } catch (err) {
        logger.warn(
          `[Lattice] Failed to load/unload main module of ${pluginId} after auto-restore:`,
          err
        )
      }
    }
    logger.info(
      `[Lattice] Auto-restore succeeded: ${pluginId}@${result.version}${result.sourceError ? ` (source restore failed: ${result.sourceError})` : ''}`
    )
    return {
      ok: true,
      item: {
        plugin_id: pluginId,
        version: result.version,
        ...(result.sourceError ? { sourceError: result.sourceError } : {})
      }
    }
  } catch (err) {
    const message = latticeErrorMessage(err)
    logger.warn(
      `[Lattice] Error while auto-restoring ${pluginId} (other plugins unaffected): ${message}`
    )
    return failure(message)
  }
}

/**
 * Pulls install records: applies the enabled state and auto-restores missing plugins.
 *
 * - A record returned with `plugin:null` = the plugin was deleted → mark orphaned (local data kept,
 *   no auto-install);
 * - records with no local package: when `installMissing=true`, auto-install them one by one
 *   (failures are recorded individually and do not interrupt other plugins); when disabled, only put
 *   them into `pending` for the user to handle manually.
 *
 * The request never asks for plugin data (`include_data`); plugin data arrives through the data
 * platform only.
 */
async function pullInstallRecords(installMissing: boolean): Promise<{
  pulled: number
  pending: string[]
  autoInstall: LatticeSyncAutoInstallResult
  orphaned: LatticeSyncOrphanedItem[]
}> {
  const raw = await latticeRequest<unknown>('/v1/hub/installs')
  const record = asRecord(raw) ?? {}
  const items = Array.isArray(record.items) ? record.items.map(mapRemoteInstall) : []
  const localIds = new Set(scanExternalPlugins().map((plugin) => plugin.id))
  const pending: string[] = []
  const appliedEnabled: string[] = []
  const autoInstall: LatticeSyncAutoInstallResult = { attempted: 0, installed: [], failed: [] }
  let pulled = 0

  for (const item of items) {
    if (!item.plugin_id) continue
    if (item.plugin_deleted) {
      // The platform deleted this plugin (install record still exists): keep the local plugin
      // directory and data, only mark orphaned. Such records are never auto-installed (no
      // downloadable version remains) and user data is not deleted.
      markLatticeOrphaned(
        item.plugin_id,
        item.version,
        'plugin_deleted',
        'The platform deleted this plugin (the local install record and data were kept)'
      )
      continue
    }
    // The plugin is visible on the platform: clear any historical orphaned flag (recovered after the author republished)
    clearLatticeOrphaned(item.plugin_id)

    /**
     * Plugins **explicitly uninstalled** on this machine: the platform record may still exist
     * because of an offline uninstall or a push from another device. Such plugins must not go
     * through "auto-restore on a new machine" (otherwise a single sync resurrects them), nor into
     * `pending` (they are not "missing", the user deliberately removed them). Reinstalling clears
     * this flag.
     */
    if (!localIds.has(item.plugin_id) && isInstallRemoved(item.plugin_id)) {
      logger.info(
        `[Lattice] Skipping auto-restore of '${item.plugin_id}': explicitly uninstalled on this machine`
      )
      continue
    }

    if (!localIds.has(item.plugin_id)) {
      // New machine/reinstall/user deleted the plugin directory: the platform has an install record but this machine has no package
      if (installMissing) {
        autoInstall.attempted += 1
        const outcome = await autoInstallMissingPlugin(item)
        if (outcome.ok) {
          autoInstall.installed.push(outcome.item)
          localIds.add(item.plugin_id)
        } else {
          autoInstall.failed.push(outcome.failure)
        }
        continue
      }
      pending.push(item.plugin_id)
      continue
    }

    // Enabled state: the cloud wins; write and load/unload only when it actually differs (avoid reloading plugins on every sync)
    if (typeof item.enabled === 'boolean' && item.enabled !== isEnabledPlugin(item.plugin_id)) {
      setEnabledOverride(item.plugin_id, item.enabled)
      try {
        if (item.enabled) loadExternalMain(item.plugin_id)
        else unloadExternalMain(item.plugin_id)
        appliedEnabled.push(item.plugin_id)
        logger.info(`[Lattice] Applied cloud enabled state to ${item.plugin_id}: ${item.enabled}`)
      } catch (err) {
        logger.warn(
          `[Lattice] Failed to load/unload main module of ${item.plugin_id} per cloud enabled state:`,
          err
        )
      }
    }
    pulled += 1
  }

  // Install records deleted on the platform (user deleted them elsewhere / platform cleanup) → clear the matching orphaned flags so nothing lingers in the local cache
  const store = loadSyncCache()
  const remoteIds = new Set(items.map((item) => item.plugin_id))
  const orphanedBefore = store.orphaned ?? []
  const orphanedNow = orphanedBefore.filter((entry) => remoteIds.has(entry.plugin_id))
  if (orphanedNow.length !== orphanedBefore.length) {
    if (orphanedNow.length > 0) store.orphaned = orphanedNow
    else delete store.orphaned
    logger.info(
      `[Lattice] Cleared orphaned flags for install records that no longer exist: ${orphanedBefore.length - orphanedNow.length} record(s)`
    )
  }

  if (appliedEnabled.length > 0) {
    suppressPush = true
    try {
      broadcastPluginStateChanged()
    } finally {
      suppressPush = false
    }
  }
  saveSyncCache()
  return { pulled, pending, autoInstall, orphaned: listLatticeSyncOrphaned() }
}

function finishSync(result: LatticeSyncResult): LatticeSyncResult {
  lastResult = result
  const store = loadSyncCache()
  store.last = result
  saveSyncCache()
  try {
    hooks.onSyncState?.(result)
  } catch (err) {
    logger.warn('[Lattice] Error in sync state callback:', err)
  }
  try {
    hooks.onStateChanged?.()
  } catch (err) {
    logger.warn('[Lattice] Error in state callback after sync:', err)
  }
  return result
}

/**
 * Kick off "restore sources that an in-place update deleted" after a pull.
 *
 * Runs in the background (a source download must not delay the sync result) and is a dynamic
 * import because `hub.ts` already imports this module statically: a top-level import would create
 * a cycle. `restoreMissingLatticePluginSources` is a no-op when logged out or when every installed
 * plugin still has its source, so the common pull costs one scan.
 */
function restoreMissingSourcesInBackground(): void {
  void import('./hub')
    .then(({ restoreMissingLatticePluginSources }) => restoreMissingLatticePluginSources())
    .catch((err) => {
      logger.warn('[Lattice] Failed to restore missing plugin sources:', err)
    })
}

async function runSync(
  direction: LatticeSyncDirection,
  options: LatticeSyncOptions = {}
): Promise<LatticeSyncResult> {
  const result: LatticeSyncResult = {
    at: Date.now(),
    pushed: 0,
    pulled: 0,
    ...(options.silent ? { silent: true } : {})
  }
  if (!isLatticeLoggedIn()) {
    result.error = 'Not logged in to the plugin hub, please log in first'
    // Not logged in is not a "sync result": do not write the cache or broadcast, so a background
    // pull after logout does not write a "not logged in" error into the new account space's cache.
    return result
  }
  // The account data space and the signed-in identity disagree (just logged in/out, no restart yet) → pause sync to avoid cross-account mixing
  const profileGuard = profileSyncGuard()
  if (profileGuard) {
    result.error = profileGuard
    return result
  }
  // Switching the account data space in place: the directories are being swapped, so no sync may write to disk
  if (paused) {
    result.error = 'The account data space is switching; sync is paused'
    return result
  }
  // Without an explicit installMissing, follow the setting (enabled by default), so the background pull after startup/login also auto-restores on a new machine
  const installMissing = options.installMissing ?? getLatticeAutoInstallMissing()
  try {
    // Pull first, then push: apply cloud updates (enabled state, auto-restore), then push the latest
    // local install records; this way a multi-device setup never treats freshly pulled state as a
    // local change and pushes it back.
    if (direction === 'pull' || direction === 'both') {
      const pulled = await pullInstallRecords(installMissing)
      result.pulled = pulled.pulled
      if (pulled.pending.length > 0) result.pending = pulled.pending
      if (pulled.autoInstall.attempted > 0) result.autoInstall = pulled.autoInstall
      if (pulled.orphaned.length > 0) result.orphaned = pulled.orphaned
      // In-place updates delete `<install dir>/data/plugins`; plugin mode needs those source
      // directories back. Background and idempotent (see hub.restoreMissingLatticePluginSources).
      restoreMissingSourcesInBackground()
    }
    if (direction === 'push' || direction === 'both') {
      const pushed = await pushInstallRecords()
      result.pushed = pushed.pushed
      if (pushed.orphaned.length > 0) result.orphaned = pushed.orphaned
    }
  } catch (err) {
    result.error = latticeErrorMessage(err)
    logger.warn(`[Lattice] Install sync failed (direction=${direction}): ${result.error}`)
  }
  result.at = Date.now()
  return finishSync(result)
}

/**
 * Runs one install-record sync (push / pull / both, optionally with the auto-restore option).
 *
 * Accepts two argument forms (the `{direction}` object and a bare string):
 * - `syncLatticeInstalls('pull')`;
 * - `syncLatticeInstalls({ direction: 'pull', installMissing: true })` — explicitly request that
 *   this pull auto-restore missing plugins (otherwise the setting is followed, enabled by default).
 *
 * Concurrent calls share the same running Promise (only one run at a time, avoiding request storms).
 * Errors are not thrown: failures go into the result's `error` field (shown by the renderer in the
 * status bar).
 */
export async function syncLatticeInstalls(
  directionOrOptions: LatticeSyncDirection | LatticeSyncOptions = 'both'
): Promise<LatticeSyncResult> {
  const options: LatticeSyncOptions =
    typeof directionOrOptions === 'string'
      ? { direction: directionOrOptions }
      : (directionOrOptions ?? {})
  const direction = options.direction ?? 'both'
  if (running) return await running
  const task = runSync(direction, options)
  running = task
  try {
    return await task
  } finally {
    running = null
  }
}

/** 5s debounced push (triggered after plugin enabled/install state changes; callers trigger it again on login state changes) */
export function scheduleLatticePush(delayMs = PUSH_DEBOUNCE_MS): void {
  if (suppressPush) return
  if (paused) return
  if (!isLatticeLoggedIn()) return
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void syncLatticeInstalls('push')
  }, delayMs)
}

/** Cancels a not-yet-fired debounced push (used on logout / base URL switch). */
export function cancelPendingLatticePush(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
}

/**
 * Call before switching the account data space: suspend sync and wait for the running sync to
 * finish.
 *
 * It does not abort the network request (aborting would leave a half-written state); it just
 * **waits for the write to finish** so the caller can swap directories. The timeout keeps a stuck
 * network from hanging the account switch forever.
 *
 * @returns true = no sync is running (directories can be swapped safely); false = still running
 * after the timeout. On false the caller **must not** swap directories.
 */
export async function pauseLatticeSync(timeoutMs = 5000): Promise<boolean> {
  paused = true
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (!running) return true
  return await Promise.race([
    running.then(
      () => true,
      () => true
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs))
  ])
}

/** Resumes sync after the switch completes (or rolls back on failure) */
export function resumeLatticeSync(): void {
  paused = false
}

/**
 * Re-reads `lattice-sync.json` after the account data space has switched.
 *
 * It **neither clears nor writes the file** — the cache in the new space (orphaned records / last
 * result / source locations) belongs to the current account.
 */
export function reloadLatticeSyncCache(): void {
  cache = null
  lastResult = null
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  logger.info('[Lattice] Install-sync cache reloaded for the switched account data space')
}

/**
 * Startup wiring: listen to `plugin-state-changed` (install/uninstall/enable/disable all go through
 * this broadcast) and schedule the debounced install-record push.
 */
export function initLatticeInstalls(): void {
  onPluginStateChanged(() => {
    scheduleLatticePush()
  })
}
