import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import logger from 'electron-log'
import {
  installedPluginManifestError,
  pluginManifestError,
  RESERVED_PLUGIN_IDS
} from '../../shared/plugin/manifest'
import { readPluginJsonFile } from '../../shared/plugin/manifest-read'
import type { PluginManifest } from '../../shared/plugin/types'
import { PLUGIN_MANIFEST_FILE } from '../../shared/plugin/package'

/**
 * External plugin directory scan (application directory convention pattern).
 *
 * Directory convention: userData/plugins/<id>/plugin.json.
 * The directory name is the plugin id (manifest.id must match the directory name). BOM handling and
 * the manifest decision come from the shared reader/contract (`shared/plugin/manifest-read.ts`,
 * `shared/plugin/manifest.ts`): a package the installer accepted through that reader is scanned and
 * loaded here as well, so a BOM-prefixed manifest can no longer install-but-never-load (NEW-1).
 *
 * **Read-tolerant / write-strict** (NEW-7): a directory installed by an older release may carry an
 * id/version shape the stricter contract rejects (`v1.2.3`, `1.0`, `not-a-version`, 1-character or
 * upper-case ids). Such a plugin keeps loading — it is already on disk, and hiding it leaves the
 * user unable to disable/uninstall it — with one warning per plugin id. The `installed` profile is
 * used **only** in this scanner; install and publish keep using the strict contract (see the module
 * doc comment in `shared/plugin/manifest.ts`).
 */

export interface ScannedExternalPlugin {
  id: string
  dir: string
  manifest: PluginManifest
}

/**
 * **Host reserved ids** re-exported for existing callers; the rule itself is single-sourced in
 * `shared/plugin/manifest.ts` (the installer/publish path rejects them now, so a new install can
 * never create a reserved directory). The scanner still needs the set for leftover directories
 * written by older versions.
 */
export { RESERVED_PLUGIN_IDS }

/**
 * Reserved ids that have already been warned about.
 *
 * Scanning is a hot path (the plugin list and single-plugin lookups both go through it), and a
 * leftover `userData/plugins/harness` from an older version would warn on every scan, flooding the
 * log and hiding real problems. Warning once per id is enough.
 */
const warnedReservedIds = new Set<string>()

/**
 * Plugin ids already warned about as "installed legacy manifest accepted for reading" (NEW-7).
 *
 * Same hot-path reason as `warnedReservedIds`: the warning explains a compatibility decision, not a
 * repeated failure, so one line per plugin id per process is enough.
 */
const warnedLegacyManifests = new Set<string>()

/** External plugin root directory (userData/plugins), created if needed */
export function externalPluginsRoot(): string {
  const root = path.join(app.getPath('userData'), 'plugins')
  fs.mkdirSync(root, { recursive: true })
  return root
}

/** Scan all external plugins (invalid directories/manifests are skipped) */
export function scanExternalPlugins(): ScannedExternalPlugin[] {
  const root = externalPluginsRoot()
  const out: ScannedExternalPlugin[] = []
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch (err) {
    logger.warn('[Plugins] Failed to scan plugin directory:', err)
    return out
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    const manifestPath = path.join(dir, PLUGIN_MANIFEST_FILE)
    // Reserved ids (host is the host UI bridge address segment; harness/notes are system-level
    // features): leftovers from older versions are rejected before the shared contract reports the
    // same rule, keeping one specific warning per id instead of flooding the scan log.
    if (RESERVED_PLUGIN_IDS.has(entry.name)) {
      if (!warnedReservedIds.has(entry.name)) {
        warnedReservedIds.add(entry.name)
        logger.warn(
          `[Plugins] ${entry.name}: reserved id (host UI bridge / system-level feature), no longer loaded as a plugin, skipping; ` +
            `leftover plugin directories from older versions can be deleted manually: ${dir}`
        )
      }
      continue
    }
    let raw: unknown
    try {
      // Shared reader: BOM-tolerant JSON parse (NEW-1). The same reader is used by the installer,
      // so "installed by the installer" cannot disagree with "visible to the scanner".
      raw = readPluginJsonFile(manifestPath)
    } catch (err) {
      logger.warn(`[Plugins] ${entry.name}: failed to read plugin.json, skipping:`, err)
      continue
    }
    const strictError = pluginManifestError(raw)
    if (strictError) {
      // Read tolerance (NEW-7): an already-installed plugin whose id/version grammar predates the
      // strict contract keeps loading with a warn-once; structural problems (name/entry) still skip.
      const installedError = installedPluginManifestError(raw)
      if (installedError) {
        logger.warn(`[Plugins] ${entry.name}: ${installedError}, skipping`)
        continue
      }
      if (!warnedLegacyManifests.has(entry.name)) {
        warnedLegacyManifests.add(entry.name)
        logger.warn(
          `[Plugins] ${entry.name}: installed legacy manifest accepted for reading (${strictError}); ` +
            'install and publish still require the strict plugin.json contract'
        )
      }
    }
    const manifest = raw as PluginManifest
    // Directory name and manifest.id consistency (protocol routing addresses by manifest.id)
    if (manifest.id !== entry.name) {
      logger.warn(
        `[Plugins] ${entry.name}: manifest.id(${manifest.id}) does not match directory name, skipping`
      )
      continue
    }
    out.push({ id: entry.name, dir, manifest })
  }
  return out
}

/** Find a single external plugin by id */
export function findExternalPlugin(id: string): ScannedExternalPlugin | null {
  return scanExternalPlugins().find((p) => p.id === id) ?? null
}

/**
 * Installed plugin id set (cached).
 *
 * Why cache: the plugin panel's list merge asks "which ids are already installed under
 * `userData/plugins/`" on every `plugins-list`, and really doing readdir + parsing N
 * `plugin.json` files each time is too wasteful. Call `invalidateInstalledPluginIds()` to refresh
 * after install / uninstall / reinstalling the directory.
 */
let installedIdsCache: Set<string> | null = null

/** Installed plugin id set */
export function installedPluginIds(): Set<string> {
  installedIdsCache ??= new Set(scanExternalPlugins().map((p) => p.id))
  return installedIdsCache
}

/** Refresh the cache after the directory was changed (install/uninstall/reinstall) */
export function invalidateInstalledPluginIds(): void {
  installedIdsCache = null
}
