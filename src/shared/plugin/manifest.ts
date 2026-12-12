import { isStrictSemverVersion } from './version'
import type { PluginManifest } from './types'

/**
 * **Single plugin manifest / id / version contract** (installer, scanner and hub publish).
 *
 * Why this module exists (PLUGIN-02/03): the local installer used a lenient shape check
 * (`isValidManifest`) while the hub publish path had its own stricter id/version rules. A package
 * that installed locally could therefore fail only at publish time, and ids that the scanner later
 * refuses to load (`host`/`harness`/`notes`, Windows trailing-dot ids) were copied into
 * `userData/plugins/<id>/` first, leaving an invisible, uninstallable directory.
 *
 * One decision function is now shared by:
 * - **installer**: `plugins/lifecycle.ts` (`readExternalManifest`, used by
 *   `plugins/package-install.ts`) rejects an invalid package with the readable reason;
 * - **scanner**: `plugins/scanner.ts` skips a directory with the same reason (legacy leftovers get
 *   a specific warning instead of silently disappearing);
 * - **publish**: `lattice/hub.ts` (`readLocalPackageManifest`, republish, local-dir import) applies
 *   the same id/version rules, so "installs locally" implies "publishable".
 *
 * **Read-tolerant / write-strict policy** (NEW-7): the two profiles below are deliberately
 * asymmetric because they serve different jobs.
 * - `strict` (default) is the **write** contract: install and publish must reject everything the
 *   platform would reject, so a package that installs is publishable and loadable.
 * - `installed` is the **read** contract for the scanner only: plugins that were installed by an
 *   older release may carry id/version shapes the stricter contract now rejects (`v1.2.3`, `1.0`,
 *   `not-a-version`, a 1-character or upper-case id) and they must keep loading — silently hiding
 *   an already-installed plugin is worse than displaying a version the hub would not accept. The
 *   scanner reports each such plugin once at warn level. Structural fields (name, both entry
 *   points) stay strict even for installed plugins: an id/version grammar change must not turn
 *   into "load anything and hope". Never use `installed` for install or publish decisions.
 *
 * Deliberately pure (no Electron/node imports) so the offline suite can exercise all three call
 * sites' decision matrix through this one module. The on-disk BOM-tolerant reader lives in
 * `./manifest-read.ts` (node-only) and uses these decisions.
 */

/** Shortest/longest accepted plugin id (the platform's publish rule: 2-64 characters) */
export const PLUGIN_ID_MIN_LENGTH = 2
export const PLUGIN_ID_MAX_LENGTH = 64

/**
 * Which contract a manifest read is evaluated against (see the read-tolerant/write-strict policy
 * in the module doc comment). `strict` is the only profile install/publish may use.
 */
export type PluginManifestProfile = 'strict' | 'installed'

/**
 * Plugin id grammar (platform rule): lowercase letters/digits, `.`, `_`, `-`; must start with a
 * letter or digit. This also makes the id a safe single path segment (plugin directory name,
 * `plugin://<id>/` address segment, `plugin:<id>:*` IPC namespace).
 */
export const PLUGIN_ID_RE = new RegExp(
  `^[a-z0-9][a-z0-9._-]{${PLUGIN_ID_MIN_LENGTH - 1},${PLUGIN_ID_MAX_LENGTH - 1}}$`
)

/**
 * **Host reserved ids**:
 * - `host`: the address segment of the renderer host UI bridge at `plugin://host/ui.js`, which
 *   user plugins must not take over;
 * - `harness` / `notes`: upgraded to system-level features, assembled directly by
 *   `src/main/system/`, no longer scanned or loaded from `userData/plugins/**` (leftover plugin
 *   packages from older versions are ignored).
 */
export const RESERVED_PLUGIN_IDS: ReadonlySet<string> = new Set(['host', 'harness', 'notes'])

/**
 * Windows reserved device names: a directory named `con` / `prn` / `aux` / `nul` / `com1..9` /
 * `lpt1..9` (or `<name>.<anything>`) is a device path on Windows, so the plugin directory cannot be
 * created there. The id is the directory name, so these are rejected on every platform (a package
 * that only fails on Windows would be a partial install).
 */
export const WINDOWS_RESERVED_DEVICE_NAMES: ReadonlySet<string> = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`)
])

function windowsDeviceNameStem(id: string): string {
  // Windows reserves the name before the first dot (`con.plugin` is the CON device as well).
  return id.split('.')[0].toLowerCase()
}

/**
 * Historical installer id grammar (pre-0.3.3): a letter followed by letters/digits/`.`/`_`/`-`.
 *
 * Used **only** by the `installed` read profile. It is the rule that actually let these plugins
 * onto disk, so it is also the widest rule the scanner can honor without re-introducing
 * "installed but invisible". It is still inherently safe as a single path segment (no slash,
 * backslash, NUL or leading dot), and reserved ids are rejected on top of it.
 */
const LEGACY_PLUGIN_ID_RE = /^[A-Za-z][A-Za-z0-9._-]*$/

/** Upper bound for a legacy installed id: the largest safe single filesystem path segment */
const LEGACY_PLUGIN_ID_MAX_LENGTH = 255

/**
 * Readable reason why an **already installed** plugin id is unusable for reading, or null.
 *
 * Deliberately laxer than `pluginIdError` for grammar (1-character/upper-case/dotted ids from
 * older releases keep loading) but it does not relax anything that makes the id unsafe as a
 * directory/protocol segment, and reserved ids stay excluded so a leftover `host`/`harness`/
 * `notes` directory can never take over a host surface. Windows-reserved device names are not
 * re-checked here: such a directory cannot exist on Windows (the install failed there), and on
 * other platforms it is an ordinary safe path segment, so loading it is the honest read behaviour.
 */
function installedPluginIdError(id: unknown): string | null {
  if (typeof id !== 'string' || id === '') {
    return 'Plugin id must be a non-empty string'
  }
  if (id.length > LEGACY_PLUGIN_ID_MAX_LENGTH) {
    return `Invalid installed plugin id: it is longer than a filesystem name allows (${id.length} > ${LEGACY_PLUGIN_ID_MAX_LENGTH})`
  }
  if (!LEGACY_PLUGIN_ID_RE.test(id)) {
    return `Invalid installed plugin id '${id}': an installed plugin directory must be a single safe name (letters, digits, '.', '_' or '-', starting with a letter)`
  }
  if (RESERVED_PLUGIN_IDS.has(id)) {
    return `Invalid plugin id '${id}': it is a host-reserved id (host UI bridge / system-level feature); choose another id`
  }
  return null
}

/**
 * Version rule for the `installed` read profile: any string the old installer accepted (including
 * `v1.2.3`, `1.0`, date-style stamps and empty strings). Displaying/loading a legacy version is a
 * read-only concern; install and publish still require strict semver through `pluginVersionError`.
 */
function installedPluginVersionError(version: unknown): string | null {
  if (typeof version !== 'string') {
    return 'Plugin version is required (semver, for example 1.2.0)'
  }
  return null
}

/**
 * Readable reason why a plugin id cannot be used, or null when it is valid.
 *
 * The rules keep the id consistent across all three processes: platform grammar, a single safe path
 * segment for `userData/plugins/<id>`, and no host-reserved / Windows-device name.
 */
export function pluginIdError(id: unknown): string | null {
  if (typeof id !== 'string' || id === '') {
    return 'Plugin id must be a non-empty string'
  }
  if (id.length < PLUGIN_ID_MIN_LENGTH || id.length > PLUGIN_ID_MAX_LENGTH) {
    return `Invalid plugin id '${id}': the platform requires ${PLUGIN_ID_MIN_LENGTH}-${PLUGIN_ID_MAX_LENGTH} characters (lowercase letters, digits, '.', '_' or '-', starting with a letter or digit)`
  }
  if (!PLUGIN_ID_RE.test(id)) {
    return `Invalid plugin id '${id}': only lowercase letters, digits, '.', '_' and '-' are allowed, and it must start with a letter or digit`
  }
  if (id.endsWith('.')) {
    return `Invalid plugin id '${id}': an id must not end with '.' (Windows removes the trailing dot when creating the plugin directory, so the installed directory would not match the manifest id)`
  }
  if (RESERVED_PLUGIN_IDS.has(id)) {
    return `Invalid plugin id '${id}': it is a host-reserved id (host UI bridge / system-level feature); choose another id`
  }
  const deviceStem = windowsDeviceNameStem(id)
  if (WINDOWS_RESERVED_DEVICE_NAMES.has(deviceStem)) {
    return `Invalid plugin id '${id}': '${deviceStem}' is a Windows reserved device name and cannot be used as a plugin directory; choose another id`
  }
  return null
}

/** Readable reason why a plugin version cannot be used, or null when it is valid strict semver */
export function pluginVersionError(version: unknown): string | null {
  if (typeof version !== 'string' || version.trim() === '') {
    return 'Plugin version is required (semver, for example 1.2.0)'
  }
  if (!isStrictSemverVersion(version)) {
    return `Invalid plugin version '${version}': the platform requires semver (for example 1.2.0 or 1.2.0-beta.1)`
  }
  return null
}

/**
 * Readable reason why a plugin manifest is not a loadable/installable/publishable package, or null.
 *
 * Covers the fields every consumer needs: id (with path/reserved rules), name, version and both
 * entry points. The installer still verifies that the declared entry files really exist in the
 * package (a staging/package concern, not a manifest rule).
 *
 * @param profile `strict` (default) = install/publish write contract (strict semver, platform id
 *   grammar, Windows-safe directory name). `installed` = scanner read contract for plugins that
 *   older releases already installed: the id/version grammar is relaxed to the historical installer
 *   rule (see the module doc comment); name/entry stay strict.
 */
export function pluginManifestError(
  manifest: unknown,
  profile: PluginManifestProfile = 'strict'
): string | null {
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    return 'plugin.json must be a JSON object'
  }
  const record = manifest as Record<string, unknown>
  const idError =
    profile === 'installed' ? installedPluginIdError(record.id) : pluginIdError(record.id)
  if (idError) return idError
  if (typeof record.name !== 'string' || record.name.trim() === '') {
    return 'plugin.json name is required (the plugin display name)'
  }
  const versionError =
    profile === 'installed' ? installedPluginVersionError(record.version) : pluginVersionError(record.version)
  if (versionError) return versionError
  const entry = record.entry
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return 'plugin.json entry is required (both main and renderer entry points)'
  }
  const entryRecord = entry as Record<string, unknown>
  const main = typeof entryRecord.main === 'string' ? entryRecord.main.trim() : ''
  const renderer = typeof entryRecord.renderer === 'string' ? entryRecord.renderer.trim() : ''
  if (main === '' || renderer === '') {
    return 'plugin.json entry must declare both main and renderer entry points'
  }
  return null
}

/**
 * Type-guard form of the `installed` read profile (scanner only; see `pluginManifestError`).
 *
 * Kept as a named guard instead of a boolean flag at the call site so "read tolerance" cannot leak
 * into an install/publish decision by accident.
 */
export function installedPluginManifestError(manifest: unknown): string | null {
  return pluginManifestError(manifest, 'installed')
}

/** Type-guard form of the plugin id rule (same decision as `pluginIdError`) */
export function isValidPluginId(id: unknown): id is string {
  return pluginIdError(id) === null
}

/** Type-guard form of the plugin version rule (same decision as `pluginVersionError`) */
export function isValidPluginVersion(version: unknown): version is string {
  return pluginVersionError(version) === null
}

/** Type guard form of the shared manifest contract (used by the scanner) */
export function isValidPluginManifest(manifest: unknown): manifest is PluginManifest {
  return pluginManifestError(manifest) === null
}

/** Validate a plugin id (throws the readable reason when invalid); returns it unchanged */
export function assertPluginId(id: unknown): string {
  const reason = pluginIdError(id)
  if (reason) throw new Error(reason)
  return id as string
}

/** Validate a plugin version (throws the readable reason when invalid); returns it unchanged */
export function assertPluginVersion(version: unknown): string {
  const reason = pluginVersionError(version)
  if (reason) throw new Error(reason)
  return version as string
}

/** Validate a plugin manifest (throws a readable reason when invalid); returns it as a manifest */
export function assertPluginManifest(manifest: unknown): PluginManifest {
  const reason = pluginManifestError(manifest)
  if (reason) throw new Error(`Invalid plugin.json: ${reason}`)
  return manifest as PluginManifest
}
