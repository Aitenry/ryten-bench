/**
 * **Shared plugin.json on-disk reader** (UTF-8 BOM handling + JSON parse + profile decision).
 *
 * Why this module exists (NEW-1): every read path used to strip the UTF-8 BOM on its own — or not
 * at all. The installer stripped it, the scanner did not, so a BOM-prefixed `plugin.json` installed
 * successfully, then `scanExternalPlugins` threw `SyntaxError: Unexpected token '\uFEFF'` and the
 * plugin became invisible and uninstallable (the PLUGIN-03 invisible-install class again). Build
 * scripts legitimately emit a BOM, so **tolerating it on every read** is the chosen policy; the
 * important part is that the decision is identical for the installer, the scanner, the hub publish
 * path and the source reader.
 *
 * One BOM policy: `stripUtf8Bom` runs before `JSON.parse` in every function here, and no consumer
 * is allowed its own `JSON.parse(readFileSync(...))` for `plugin.json` any more.
 *
 * The validation profile is the caller's decision and is passed through explicitly:
 * - `strict` (default) = install/publish (a package that installs must be publishable/loadable);
 * - `installed` = scanner read-only tolerance for plugins installed by older releases (NEW-7; see
 *   the policy in `./manifest.ts`).
 *
 * Main-process only: imports `node:fs`, so the renderer bundle must never import this module (the
 * renderer-safe contract lives in `./manifest.ts`, deliberately pure).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  pluginManifestError,
  type PluginManifestProfile
} from './manifest'
import type { PluginManifest } from './types'
import { PLUGIN_MANIFEST_FILE } from './package'

/** The UTF-8 byte-order mark JSON.parse does not accept */
export const UTF8_BOM = '\uFEFF'

/** Strip one leading UTF-8 BOM when present (the single BOM rule for every manifest reader) */
export function stripUtf8Bom(text: string): string {
  return text.startsWith(UTF8_BOM) ? text.slice(UTF8_BOM.length) : text
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Parse `plugin.json` text into an unknown JSON value (BOM tolerated).
 *
 * The error text is the one install/publish surfaces to the user, so it is kept stable:
 * `plugin.json is not valid JSON: <reason>`.
 */
export function parsePluginJsonText(rawText: string): unknown {
  try {
    return JSON.parse(stripUtf8Bom(rawText)) as unknown
  } catch (err) {
    throw new Error(`plugin.json is not valid JSON: ${errorText(err)}`)
  }
}

/** Read `plugin.json` text from an absolute file path (BOM still present; parse with the helper above) */
export function readPluginJsonText(filePath: string): string {
  try {
    return readFileSync(filePath, 'utf-8')
  } catch (err) {
    throw new Error(`failed to read plugin.json (${filePath}): ${errorText(err)}`)
  }
}

/**
 * Read and parse one `plugin.json` file into an unknown value (BOM tolerant); throws a readable
 * error when the file is missing/unreadable or the JSON is invalid.
 *
 * Use this for callers that only need a field or two and validate the rest themselves (source
 * metadata, "is this a built package" probes); use `readPluginManifestFile` for a validated
 * manifest.
 */
export function readPluginJsonFile(filePath: string): unknown {
  return parsePluginJsonText(readPluginJsonText(filePath))
}

/** Like `readPluginJsonFile`, but returns null instead of throwing (optional/display-only reads) */
export function tryReadPluginJsonFile(filePath: string): unknown | null {
  try {
    return readPluginJsonFile(filePath)
  } catch {
    return null
  }
}

/** Result of reading + validating one plugin manifest */
export interface ReadPluginManifestResult {
  /** JSON object from disk, preserving any extra fields the caller needs (menu, changelog, …) */
  manifest: PluginManifest
  /** BOM-stripped raw text (publish snapshots the manifest text when it is small enough) */
  rawText: string
}

/** Read + validate one `plugin.json` file (BOM tolerated, shared contract applied) */
export function readPluginManifestFile(
  filePath: string,
  options: { profile?: PluginManifestProfile } = {}
): ReadPluginManifestResult {
  const rawText = readPluginJsonText(filePath)
  const parsed = parsePluginJsonText(rawText)
  const reason = pluginManifestError(parsed, options.profile ?? 'strict')
  if (reason) throw new Error(`Invalid plugin.json: ${reason}`)
  return { manifest: parsed as PluginManifest, rawText }
}

/**
 * Read + validate the `plugin.json` inside a plugin directory.
 *
 * This is the single entry point for "a directory should contain a plugin package manifest":
 * installer (`plugins/lifecycle.ts`), hub publish (`lattice/hub.ts`) and the scanner all go through
 * it, so BOM handling and the validation profile cannot drift between the install, load and
 * publish decisions.
 */
export function readPluginManifestFromDir(
  dir: string,
  options: { profile?: PluginManifestProfile } = {}
): ReadPluginManifestResult {
  return readPluginManifestFile(join(dir, PLUGIN_MANIFEST_FILE), options)
}
