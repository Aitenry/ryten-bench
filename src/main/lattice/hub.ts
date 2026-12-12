import { dialog } from 'electron'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import logger from 'electron-log'
import JSZip from 'jszip'
import { broadcastWorkshopChanged } from '../ipc/harness/workshop'
import { broadcastPluginStateChanged } from '../ipc/plugins'
import { setEnabledOverride } from '../plugins/store'
import { reloadExternalMain } from '../plugins/host'
import {
  extractZipToTemp,
  installPackageDir,
  resolvePackageRoot,
  type InstalledPackageInfo
} from '../plugins/package-install'
import { findExternalPlugin, scanExternalPlugins } from '../plugins/scanner'
import { isPluginOperationRunning, withPluginOperation } from '../plugins/operation-lock'
import { isProfileSwitchInProgress, profileMatchesSession } from '../profiles/runtime'
import {
  LatticeApiError,
  downloadLatticeFile,
  latticeErrorMessage,
  latticeRequest,
  uploadLatticeBytes
} from './client'
import { getLatticeDeviceId, hasLatticeSession } from './session'
import {
  installSourceBytes,
  promoteSourceToWorkshop,
  recordPublishedSource,
  resolvePluginSource,
  type ResolvedPluginSource
} from './sources'
import { recordLatticeSourceCache, syncLatticeInstalls } from './installs'
import { buildDraft } from '../workshop/build'
import { hasBuild, isBuildStale } from '../workshop/host'
import { distDir, draftDir } from '../workshop/paths'
import { isSamePath } from '../storage/migration'
import { wasPluginsStorageDirectoryRecreated } from '../storage/layout'
import type {
  HubDetail,
  HubEntry,
  HubListResult,
  HubVersion,
  LatticeImportLocalDirResult,
  LatticeImportLocalItem,
  LatticeImportLocalSkipped,
  LatticeInstallResult,
  LatticeListQuery,
  LatticeRepublishInput,
  LatticeRepublishResult,
  LatticeUploadProgress,
  LatticeUploadResult
} from './types'
import { PLUGIN_MANIFEST_FILE, WORKSHOP_MANIFEST_FILE } from '../../shared/plugin/package'

/**
 * Plugin hub (`/v1/hub`) main-process business logic: catalog / detail / publish upload / download install.
 *
 * Upload flow:
 *   pick directory → `resolvePackageRoot()` → read plugin.json + README.md → JSZip package (plugin.json at root)
 *   → sha256 → `POST /v1/hub/plugins` metadata → `PUT {upload.path}` raw bytes (`X-Content-SHA256`)
 * Each stage emits `lattice:upload-progress` to the renderer.
 *
 * Download/install flow:
 *   pick a version in the detail → `GET .../download` (302 → presigned) → sha256 check → extract to a temp dir
 *   → `installPackageDir({expectId})` → enable + load main module + broadcast → `PUT /v1/hub/installs/{id}`.
 * Failures always return `{ok:false,error}`; exceptions never reach the renderer.
 *
 * Source lifecycle (see `./sources.ts`):
 * - if the version ships source (`has_source`) → download `.../source` (302 → presigned) → extract to
 *   `<pluginsPath>/<id>/` (falls back to `userData/plugin-sources/<id>/<version>/` when unconfigured) → source.json;
 *   a source failure **does not fail the install**, it is only reported as `sourceError`;
 * - `republish`: source directory → validate plugin.json → whole-directory zip (install package) → the same bytes
 *   serve as the source package → POST (with source metadata) → PUT install package → PUT source;
 * - `downloadAsset`: install package / source package save-dialog download to this machine (sha256 checked);
 * - `importLocalPlugins`: open a directory picker and publish every plugin that has a plugin.json under the local
 *   source directory to the platform, one by one.
 */

/** Platform limits: package ≤20MiB, source package ≤50MiB, readme ≤16KiB, manifest ≤16KiB */
const PACKAGE_MAX_BYTES = 20 * 1024 * 1024
const SOURCE_MAX_BYTES = 50 * 1024 * 1024
const README_MAX_BYTES = 16 * 1024
const MANIFEST_MAX_BYTES = 16 * 1024
const NAME_MAX_CHARS = 64
const DESCRIPTION_MAX_CHARS = 500
const CHANGELOG_MAX_CHARS = 2000
const ICON_MAX_CHARS = 512
const CATEGORY_VALUES = new Set(['productivity', 'ai', 'media', 'devtools', 'data', 'other'])
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]{1,32})?$/
/** Noise entries produced by archiving tools (same policy as package-install.ts; never uploaded) */
const NOISE_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '__MACOSX'])
/**
 * Directories skipped wholesale when packaging: VCS and dependency directories are not part of the plugin
 * package and only blow the 20MiB limit (the "zip the whole source directory" flow especially tends to
 * run into the user's own project directories).
 */
const PACKAGE_EXCLUDED_DIRS = new Set(['.git', 'node_modules'])
/** Host metadata files in the package root that are not package content (workshop draft / source download marker) */
const PACKAGE_ROOT_META_FILES = new Set(['source.json', WORKSHOP_MANIFEST_FILE])

interface LatticeHubHooks {
  onUploadProgress?: (progress: LatticeUploadProgress) => void
  /** State change after publish/install (wired up by index.ts to the `lattice:state-changed` broadcast) */
  onStateChanged?: () => void
}

let hooks: LatticeHubHooks = {}

/** Wired up by `lattice/index.ts` at startup (avoids the hub → index circular dependency) */
export function configureLatticeHub(next: LatticeHubHooks): void {
  hooks = next
}

function emitUploadProgress(progress: LatticeUploadProgress): void {
  try {
    hooks.onUploadProgress?.(progress)
  } catch (err) {
    logger.warn('[Lattice] Error in upload progress callback:', err)
  }
}

function notifyStateChanged(): void {
  try {
    hooks.onStateChanged?.()
  } catch (err) {
    logger.warn('[Lattice] Error in state change callback:', err)
  }
}

// ---------- General helpers ----------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback
  return Math.min(max, Math.max(min, num))
}

/** Truncate by characters (platform limits are checked in characters; Array.from never splits surrogate pairs) */
function clampChars(value: string, maxChars: number): string {
  const chars = Array.from(value)
  return chars.length <= maxChars ? value : chars.slice(0, maxChars).join('')
}

/** Truncate by UTF-8 bytes (the readme limit is in bytes; drops a half character that may be cut at the boundary) */
function clampUtf8Bytes(value: string, maxBytes: number): string {
  const buffer = Buffer.from(value, 'utf8')
  if (buffer.length <= maxBytes) return value
  return buffer
    .subarray(0, maxBytes)
    .toString('utf8')
    .replace(/\uFFFD+$/u, '')
}

// ---------- Catalog / detail ----------

function mapOwner(raw: unknown): HubEntry['owner'] {
  const record = asRecord(raw) ?? {}
  return {
    id: readString(record.id),
    username: readString(record.username),
    display_name: readOptionalString(record.display_name) ?? null
  }
}

/** Platform catalog entry → shared HubEntry (missing fields always fall back; bad data must not crash the panel) */
function mapHubEntry(raw: unknown): HubEntry {
  const record = asRecord(raw) ?? {}
  return {
    plugin_id: readString(record.plugin_id),
    name: readString(record.name) || readString(record.plugin_id),
    description: readOptionalString(record.description),
    icon: readOptionalString(record.icon),
    category: readString(record.category) || 'other',
    tags: readStringArray(record.tags),
    owner: mapOwner(record.owner),
    latest_version: readOptionalString(record.latest_version),
    size: readOptionalNumber(record.size),
    downloads: readNumber(record.downloads, 0),
    versions_count: readNumber(record.versions_count, 0),
    updated_at: readString(record.updated_at),
    installed: record.installed === true,
    installed_version: readOptionalString(record.installed_version),
    update_available: record.update_available === true,
    install_enabled: readOptionalBoolean(record.install_enabled),
    ...(readOptionalBoolean(record.has_source) !== undefined
      ? { has_source: record.has_source === true }
      : {})
  }
}

function mapHubVersion(raw: unknown): HubVersion {
  const record = asRecord(raw) ?? {}
  return {
    version: readString(record.version),
    asset_name: readString(record.asset_name),
    size: readNumber(record.size, 0),
    sha256: readString(record.sha256).toLowerCase(),
    changelog: readString(record.changelog),
    manifest: record.manifest,
    downloads: readNumber(record.downloads, 0),
    published_at: readOptionalString(record.published_at),
    ...(readOptionalBoolean(record.has_source) !== undefined
      ? { has_source: record.has_source === true }
      : {}),
    ...(readOptionalString(record.source_asset_name)
      ? { source_asset_name: readOptionalString(record.source_asset_name) }
      : {}),
    ...(readOptionalNumber(record.source_size) !== undefined
      ? { source_size: readOptionalNumber(record.source_size) }
      : {}),
    ...(readOptionalString(record.source_sha256)
      ? { source_sha256: readOptionalString(record.source_sha256)?.toLowerCase() }
      : {})
  }
}

/** Whether this version ships a source package (the detail carries has_source; a legacy source_sha256 counts too) */
function versionHasSource(version: HubVersion): boolean {
  return version.has_source === true || Boolean(version.source_sha256)
}

/** Catalog: `GET /v1/hub/plugins` (renderer camelCase params → platform snake_case) */
export async function listLatticeHub(query: LatticeListQuery = {}): Promise<HubListResult> {
  const page = clampInt(query.page, 1, 1, 100_000)
  const pageSize = clampInt(query.pageSize, 20, 1, 100)
  const sort =
    query.sort === 'recent' || query.sort === 'popular' || query.sort === 'name'
      ? query.sort
      : undefined
  const raw = await latticeRequest<unknown>('/v1/hub/plugins', {
    query: {
      q: query.q?.trim() || undefined,
      category: query.category?.trim() || undefined,
      sort,
      page,
      page_size: pageSize
    }
  })
  const record = asRecord(raw) ?? {}
  const items = Array.isArray(record.items) ? record.items.map(mapHubEntry) : []
  return {
    items,
    total: readNumber(record.total, items.length),
    page: readNumber(record.page, page),
    page_size: readNumber(record.page_size, pageSize)
  }
}

/** Detail: `GET /v1/hub/plugins/{plugin_id}` */
export async function getLatticeHubDetail(pluginId: string): Promise<HubDetail> {
  const id = pluginId.trim()
  if (!id) throw new Error('Missing plugin id')
  const raw = await latticeRequest<unknown>(`/v1/hub/plugins/${encodeURIComponent(id)}`)
  const record = asRecord(raw) ?? {}
  const entry = mapHubEntry(record)
  const myInstall = asRecord(record.my_install)
  return {
    ...entry,
    readme: readString(record.readme),
    versions: Array.isArray(record.versions) ? record.versions.map(mapHubVersion) : [],
    my_install: myInstall
      ? {
          version: readString(myInstall.version),
          enabled: myInstall.enabled === true
        }
      : null
  }
}

// ---------- Upload ----------

interface LocalPackageManifest {
  id: string
  name: string
  version: string
  description?: string
  icon?: string
  entry?: { main?: string; renderer?: string }
  category?: string
  tags?: unknown
  changelog?: string
  [key: string]: unknown
}

interface CollectedPackageFile {
  abs: string
  rel: string
  size: number
}

/**
 * Brand icon from the manifest: prefer `icon` (external plugins may use plugin:// or data:),
 * falling back to the legacy `menu.icon` name that already-published plugins still carry.
 *
 * The platform's `hub_plugins.icon` is a single field read by both cards and the detail page; taking only
 * `manifest.icon` would turn every plugin that declares an icon only in a legacy field into the
 * default puzzle piece in the hub (user feedback 2026-11-21).
 *
 * Legacy: plugins published before the sidebar-menu removal still carry `menu.icon`; those
 * manifests live on the platform and cannot be migrated, so keep reading the old field.
 */
function manifestIcon(manifest: LocalPackageManifest): string {
  const direct = typeof manifest.icon === 'string' ? manifest.icon.trim() : ''
  if (direct) return direct
  const menu = manifest.menu
  if (menu && typeof menu === 'object') {
    const icon = (menu as { icon?: unknown }).icon
    if (typeof icon === 'string' && icon.trim()) return icon.trim()
  }
  return ''
}

function collectPackageFiles(root: string): CollectedPackageFile[] {
  const files: CollectedPackageFile[] = []
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (NOISE_NAMES.has(entry.name)) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (PACKAGE_EXCLUDED_DIRS.has(entry.name)) continue
        walk(abs, rel)
      } else if (entry.isFile()) {
        if (prefix === '' && PACKAGE_ROOT_META_FILES.has(entry.name)) continue
        files.push({ abs, rel, size: fs.statSync(abs).size })
      }
    }
  }
  walk(root, '')
  return files
}

/** Read and validate the in-package plugin.json (required fields + entry files really exist + not a built-in plugin) */
function readLocalPackageManifest(
  root: string,
  files: CollectedPackageFile[]
): {
  manifest: LocalPackageManifest
  rawText: string
} {
  const manifestPath = path.join(root, PLUGIN_MANIFEST_FILE)
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      'The plugin package directory has no plugin.json: select the plugin build output directory (for example dist/<id> in the plugin repository)'
    )
  }
  const rawText = fs.readFileSync(manifestPath, 'utf-8')
  let parsed: unknown
  try {
    // Some build scripts emit a UTF-8 BOM: JSON.parse rejects a BOM, so strip it before parsing
    parsed = JSON.parse(rawText.replace(/^\uFEFF/u, '')) as unknown
  } catch (err) {
    throw new Error(
      `plugin.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  const record = asRecord(parsed)
  if (!record) throw new Error('plugin.json must be a JSON object')
  const manifest = record as unknown as LocalPackageManifest
  if (typeof manifest.id !== 'string' || !PLUGIN_ID_RE.test(manifest.id)) {
    throw new Error(
      `Invalid plugin id (the platform requires 2–64 lower-case letters/digits/./_/-, starting with a letter or digit): ${String(manifest.id)}`
    )
  }
  if (typeof manifest.name !== 'string' || manifest.name.trim() === '') {
    throw new Error('plugin.json is missing name')
  }
  if (typeof manifest.version !== 'string' || !VERSION_RE.test(manifest.version)) {
    throw new Error(
      `Invalid version (the platform requires semver, e.g. 1.2.0 or 1.2.0-beta.1): ${String(manifest.version)}`
    )
  }
  const mainEntry = typeof manifest.entry?.main === 'string' ? manifest.entry.main : ''
  const rendererEntry = typeof manifest.entry?.renderer === 'string' ? manifest.entry.renderer : ''
  if (!mainEntry || !rendererEntry) {
    throw new Error(
      'plugin.json entry is missing main / renderer: the package needs both entry points'
    )
  }
  const relSet = new Set(files.map((file) => file.rel))
  if (!relSet.has(mainEntry))
    throw new Error(`The plugin package is missing its main entry: ${mainEntry}`)
  if (!relSet.has(rendererEntry))
    throw new Error(`The plugin package is missing its renderer entry: ${rendererEntry}`)
  return { manifest, rawText }
}

/** Read README.md (≤16KiB; truncated by bytes when longer) */
function readReadme(root: string): string {
  for (const name of ['README.md', 'readme.md', 'Readme.md']) {
    const file = path.join(root, name)
    try {
      if (!fs.statSync(file).isFile()) continue
      return clampUtf8Bytes(fs.readFileSync(file, 'utf-8'), README_MAX_BYTES)
    } catch {
      // Try the next file name when this one does not exist
    }
  }
  return ''
}

/** Manifest snapshot used for publishing (≤16KiB; send only the minimal fields when larger) */
function manifestForPublish(
  manifest: LocalPackageManifest,
  rawText: string
): Record<string, unknown> {
  if (Buffer.byteLength(rawText, 'utf8') <= MANIFEST_MAX_BYTES) {
    return manifest as unknown as Record<string, unknown>
  }
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    icon: manifest.icon,
    entry: manifest.entry
  }
}

/** Zip packaging options (on republish, replaces the version in the in-package plugin.json with the new version the user entered) */
interface ZipDirOptions {
  overrides?: Map<string, Buffer>
  /** Do not emit progress to the renderer (progress is meaningless across a batch import of several pipelines) */
  silent?: boolean
}

/** Directory → raw zip bytes (relative paths flattened, plugin.json at the root; emits zip-stage progress as a percentage) */
async function zipPackageDir(
  files: CollectedPackageFile[],
  options: ZipDirOptions = {}
): Promise<{ buffer: Buffer; totalBytes: number }> {
  const zip = new JSZip()
  let totalBytes = 0
  for (const file of files) {
    const override = options.overrides?.get(file.rel)
    const bytes = override ?? fs.readFileSync(file.abs)
    zip.file(file.rel, bytes)
    totalBytes += bytes.length
  }
  const emit = (progress: LatticeUploadProgress): void => {
    if (!options.silent) emitUploadProgress(progress)
  }
  emit({ phase: 'zip', sent: 0, total: totalBytes })
  let lastPercent = -1
  const buffer = await zip.generateAsync(
    { type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } },
    (metadata) => {
      const percent = Math.round(metadata.percent)
      if (percent < 100 && percent - lastPercent < 2) return
      lastPercent = percent
      emit({
        phase: 'zip',
        sent: Math.round((totalBytes * percent) / 100),
        total: totalBytes
      })
    }
  )
  emit({ phase: 'zip', sent: totalBytes, total: totalBytes })
  return { buffer, totalBytes }
}

function normalizeHeaders(raw: unknown): Record<string, string> {
  const record = asRecord(raw)
  const headers: Record<string, string> = {}
  if (!record) return headers
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string') headers[key] = value
  }
  return headers
}

interface ApiPublishResponse {
  plugin?: unknown
  version?: unknown
  upload?: { path?: unknown; headers?: unknown } | null
  /** Source package upload URL (the platform only returns it when the POST carries `source` metadata) */
  source_upload?: { path?: unknown; headers?: unknown; max_bytes?: unknown } | null
  idempotent_reused?: unknown
}

interface ApiUploadResponse {
  status?: unknown
  download_path?: unknown
}

/** Options for publishing a directory (source package defaults to the same bytes as the install package; an independent source directory may also be given explicitly) */
interface PublishPackageOptions {
  /**
   * Compatibility path: upload the **same zip** as the source package (in the plugin workshop "plugin = source
   * directory", so the install package is the whole-directory zip and both byte sets are identical).
   *
   * Has no effect when `sourcePath` is set — a real source directory must be uploaded separately from the build output.
   */
  includeSource?: boolean
  /**
   * Independent source directory / source .zip: uploaded as this version's source package (≤50MiB).
   *
   * The use case is "a plugin inside a repository": the install package comes from `dist/<id>/` (build output),
   * the source from `plugins/<id>/` (TypeScript and so on). The platform validates against the declared sha256;
   * the two byte sets differ.
   */
  sourcePath?: string
  /** Override the version in plugin.json (the new version the user entered on republish; the in-package manifest is rewritten to match) */
  versionOverride?: string
  /** Override the changelog (defaults to plugin.json.changelog or a generated "published v<version>" note when absent) */
  changelogOverride?: string
  /** Do not emit progress to the renderer (progress is meaningless across a batch import of several pipelines) */
  silent?: boolean
}

interface PublishPackageResult {
  plugin_id: string
  version: string
  /** sha256 of this package body */
  sha256: string
  /** sha256 of this source package (absent when there is no source package) */
  sourceSha256?: string
  /** Final platform status: published / awaiting admin review (the platform submits for review by default since 2026-11-23) */
  status: 'published' | 'review'
  /** Whether the platform accepted the source package (source_upload returned and the PUT succeeded) */
  sourceUploaded: boolean
  /** Idempotent reuse: the same version and sha were already published, so no bytes were uploaded */
  reused: boolean
}

/** Turn platform errors from the publish stage into user-facing text (especially 409: version must increase / source cannot be replaced) */
function publishPhaseError(
  err: unknown,
  phase: 'meta' | 'package' | 'source',
  pluginId: string,
  version: string
): Error {
  if (!(err instanceof LatticeApiError)) {
    return err instanceof Error ? err : new Error(String(err))
  }
  if (phase === 'meta' && err.status === 409) {
    return new Error(
      `Publishing ${pluginId}@${version} was rejected by the platform (409 ${err.code}): ${err.message}. ` +
        'The version must be greater than the current latest version, and the same version cannot be published with different content'
    )
  }
  if (phase === 'source') {
    if (err.status === 409 && err.code === 'source_published') {
      return new Error(
        "The source was already published with different content (409 source_published): a version's source cannot be replaced; bump the version and retry"
      )
    }
    return new Error(
      `Source package upload failed${err.status ? ` (HTTP ${err.status})` : ''}: ${err.message}`
    )
  }
  if (phase === 'package') {
    return new Error(
      `Install package upload failed${err.status ? ` (HTTP ${err.status})` : ''}: ${err.message}`
    )
  }
  return err
}

/**
 * Resolve the source package origin: a directory (repackaged, skipping irrelevant directories like `.git` /
 * `node_modules`) or a `.zip` (uploaded as is).
 *
 * Difference from the install package: the source directory does **not** need plugin.json (the platform allows
 * the source package to be a plain project directory); the size limit is 50MiB, looser than the install package.
 */
async function resolveSourceArchive(
  sourcePath: string,
  options: { silent?: boolean } = {}
): Promise<{ buffer: Buffer; sha256: string; size: number }> {
  const trimmed = String(sourcePath ?? '').trim()
  if (trimmed === '') throw new Error('The source directory is empty')
  let stat: fs.Stats
  try {
    stat = fs.statSync(trimmed)
  } catch {
    throw new Error(`Source path does not exist: ${trimmed}`)
  }
  let buffer: Buffer
  if (stat.isDirectory()) {
    const files = collectPackageFiles(trimmed)
    if (files.length === 0) throw new Error('The source directory is empty')
    const zipped = await zipPackageDir(files, options.silent ? { silent: true } : {})
    buffer = zipped.buffer
  } else if (stat.isFile() && trimmed.toLowerCase().endsWith('.zip')) {
    buffer = fs.readFileSync(trimmed)
  } else {
    throw new Error('The source must be a directory or a .zip file')
  }
  if (buffer.length === 0) throw new Error('The source package is empty')
  if (buffer.length > SOURCE_MAX_BYTES) {
    throw new Error(
      `Source package is ${(buffer.length / 1024 / 1024).toFixed(1)}MiB, over the 50MiB platform limit; remove unneeded files`
    )
  }
  return { buffer, sha256: createHash('sha256').update(buffer).digest('hex'), size: buffer.length }
}

/** Publish a package directory to the plugin hub: metadata → install package body → (optional) source package body */
async function publishPackageDir(
  root: string,
  options: PublishPackageOptions = {}
): Promise<PublishPackageResult> {
  const files = collectPackageFiles(root)
  if (files.length === 0) throw new Error('The plugin package directory is empty')
  const { manifest, rawText } = readLocalPackageManifest(root, files)
  const pluginId = manifest.id
  const version = (options.versionOverride ?? manifest.version).trim()
  if (!VERSION_RE.test(version)) {
    throw new Error(
      `Invalid version (the platform requires semver, e.g. 1.2.0 or 1.2.0-beta.1): ${version || '(empty)'}`
    )
  }

  // Version override (republish): the in-package plugin.json version must match the published version, otherwise the platform manifest does not line up
  const overrides = new Map<string, Buffer>()
  let effectiveManifest: LocalPackageManifest = manifest
  let effectiveRawText = rawText
  if (version !== manifest.version) {
    const patchedText = `${JSON.stringify({ ...manifest, version }, null, 2)}\n`
    effectiveManifest = { ...manifest, version }
    effectiveRawText = patchedText
    overrides.set(PLUGIN_MANIFEST_FILE, Buffer.from(patchedText, 'utf-8'))
  }

  const { buffer } = await zipPackageDir(files, {
    overrides,
    ...(options.silent ? { silent: true } : {})
  })
  if (buffer.length > PACKAGE_MAX_BYTES) {
    throw new Error(
      `Plugin package is ${(buffer.length / 1024 / 1024).toFixed(1)}MiB, over the 20MiB platform limit; remove unneeded files`
    )
  }
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  // Source package: an explicit source directory wins (source separate from build output); otherwise keep the legacy "install package = whole source directory" convention
  const sourceArchive = options.sourcePath
    ? await resolveSourceArchive(options.sourcePath, options.silent ? { silent: true } : {})
    : options.includeSource
      ? { buffer, sha256, size: buffer.length }
      : null
  const readme = readReadme(root)
  const tags = readStringArray(effectiveManifest.tags)
    .slice(0, 8)
    .map((tag) => clampChars(tag, 24))
    .filter((tag) => tag !== '')
  const category =
    typeof effectiveManifest.category === 'string' &&
    CATEGORY_VALUES.has(effectiveManifest.category)
      ? effectiveManifest.category
      : 'other'
  const description = clampChars(
    typeof effectiveManifest.description === 'string' ? effectiveManifest.description : '',
    DESCRIPTION_MAX_CHARS
  )
  const icon = manifestIcon(effectiveManifest)
  const changelogSource =
    typeof options.changelogOverride === 'string' && options.changelogOverride.trim() !== ''
      ? options.changelogOverride
      : typeof effectiveManifest.changelog === 'string' && effectiveManifest.changelog.trim() !== ''
        ? effectiveManifest.changelog
        : `Publish v${version}`
  const changelog = clampChars(changelogSource, CHANGELOG_MAX_CHARS)

  const meta: Record<string, unknown> = {
    plugin_id: pluginId,
    version,
    name: clampChars(effectiveManifest.name.trim(), NAME_MAX_CHARS),
    category,
    asset_name: `${pluginId}-${version}.zip`,
    size: buffer.length,
    sha256,
    manifest: manifestForPublish(effectiveManifest, effectiveRawText)
  }
  if (sourceArchive) {
    meta.source = {
      asset_name: `${pluginId}-${version}-src.zip`,
      size: sourceArchive.size,
      sha256: sourceArchive.sha256
    }
  }
  if (description !== '') meta.description = description
  if (readme !== '') meta.readme = readme
  if (icon !== '' && Array.from(icon).length <= ICON_MAX_CHARS) meta.icon = icon
  if (tags.length > 0) meta.tags = tags
  if (changelog !== '') meta.changelog = changelog

  const emit = (progress: LatticeUploadProgress): void => {
    if (!options.silent) emitUploadProgress(progress)
  }
  emit({ phase: 'meta', sent: 0, total: 1 })
  logger.info(
    `[Lattice] Publishing metadata for ${pluginId}@${version} (${(buffer.length / 1024).toFixed(1)}KiB` +
      `${sourceArchive ? `, source ${(sourceArchive.size / 1024).toFixed(1)}KiB` : ''})`
  )
  let publish: ApiPublishResponse
  try {
    publish = await latticeRequest<ApiPublishResponse>('/v1/hub/plugins', {
      method: 'POST',
      body: meta
    })
  } catch (err) {
    throw publishPhaseError(err, 'meta', pluginId, version)
  }
  emit({ phase: 'meta', sent: 1, total: 1 })

  const uploadPath = typeof publish.upload?.path === 'string' ? publish.upload.path : ''
  const reused = uploadPath === ''
  let sourceUploaded = false
  // The platform submits for review by default since 2026-11-23: a successful upload ≠ published; both are success, only the message text differs
  let status: 'published' | 'review' = 'published'
  if (!uploadPath) {
    // Idempotent retry hit: the same version and sha were already published, no need to upload the package body again
    const reusedStatus = asRecord(publish.version)?.status
    if (reusedStatus === 'review') status = 'review'
    logger.info(
      `[Lattice] ${pluginId}@${version} already exists with identical content (idempotent reuse), skipping package upload`
    )
  } else {
    const headers = normalizeHeaders(publish.upload?.headers)
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/octet-stream'
    if (!headers['X-Content-SHA256']) headers['X-Content-SHA256'] = sha256
    emit({ phase: 'upload', sent: 0, total: buffer.length })
    try {
      const uploaded = await uploadLatticeBytes(uploadPath, buffer, headers, (sent, total) => {
        emit({ phase: 'upload', sent, total })
      })
      let uploadResult: ApiUploadResponse | null = null
      try {
        const parsed = JSON.parse(uploaded.text) as unknown
        uploadResult = asRecord(parsed) as ApiUploadResponse | null
      } catch {
        // A non-JSON upload response does not change the fact that the 2xx already succeeded
      }
      const uploadStatus = typeof uploadResult?.status === 'string' ? uploadResult.status : ''
      if (uploadStatus === 'review') {
        // Submitted and awaiting admin review: this is a normal outcome, not a failure
        status = 'review'
      } else if (uploadStatus !== '' && uploadStatus !== 'published') {
        throw new Error(
          `Unexpected package status after upload: ${uploadStatus} (expected published or review)`
        )
      }
    } catch (err) {
      throw publishPhaseError(err, 'package', pluginId, version)
    }
  }

  if (sourceArchive) {
    const sourceUploadPath =
      typeof publish.source_upload?.path === 'string' ? publish.source_upload.path : ''
    if (sourceUploadPath) {
      const sourceHeaders = normalizeHeaders(publish.source_upload?.headers)
      if (!sourceHeaders['Content-Type']) sourceHeaders['Content-Type'] = 'application/zip'
      if (!sourceHeaders['X-Content-SHA256'])
        sourceHeaders['X-Content-SHA256'] = sourceArchive.sha256
      emit({ phase: 'upload', sent: 0, total: sourceArchive.size })
      try {
        await uploadLatticeBytes(
          sourceUploadPath,
          sourceArchive.buffer,
          sourceHeaders,
          (sent, total) => {
            emit({ phase: 'upload', sent, total })
          }
        )
        sourceUploaded = true
      } catch (err) {
        throw publishPhaseError(err, 'source', pluginId, version)
      }
    } else {
      // The platform returned no source upload URL (legacy platform / idempotent reuse): the source status is unknown, so record it as-is, but the install package has published successfully
      logger.warn(
        `[Lattice] Platform returned no source upload URL (source_upload): ${pluginId}@${version} may have no source package`
      )
    }
  }

  logger.info(
    `[Lattice] Published ${pluginId}@${version} (${(buffer.length / 1024).toFixed(1)}KiB` +
      `${sourceArchive ? ', with source package' : ''}, status=${status})`
  )
  notifyStateChanged()
  return {
    plugin_id: pluginId,
    version,
    sha256,
    ...(sourceArchive ? { sourceSha256: sourceArchive.sha256 } : {}),
    status,
    sourceUploaded,
    reused
  }
}

/** Upload a plugin package and normalize the result into the IPC shape (`sourcePath`, when given, uploads the source separately from the install package) */
async function uploadPackageDirAsLatticeResult(
  root: string,
  sourcePath?: string
): Promise<LatticeUploadResult> {
  // The requirement is "version management, source management, install package" — plugins uploaded from this
  // machine must ship source too, otherwise another machine cannot view/modify the source after installing
  // (the install package is only a bundle). For a plugin inside a repository: install package from the build
  // output directory, source from the source directory (two different byte sets).
  const result = sourcePath
    ? await publishPackageDir(root, { sourcePath })
    : await publishPackageDir(root, { includeSource: true })
  return {
    ok: true,
    plugin_id: result.plugin_id,
    version: result.version,
    status: result.status,
    sourceUploaded: result.sourceUploaded
  }
}

/** Resolve the upload source: directory / .zip (archives are extracted to a temp directory first) */
async function resolveUploadRoot(source: string): Promise<{ root: string; cleanup?: () => void }> {
  let stat: fs.Stats
  try {
    stat = fs.statSync(source)
  } catch {
    throw new Error(`Path does not exist: ${source}`)
  }
  if (stat.isDirectory()) return { root: resolvePackageRoot(source) }
  if (stat.isFile() && source.toLowerCase().endsWith('.zip')) {
    const extracted = await extractZipToTemp(source)
    return {
      root: resolvePackageRoot(extracted),
      cleanup: () => {
        try {
          fs.rmSync(extracted, { recursive: true, force: true })
        } catch (err) {
          logger.warn('[Lattice] Failed to clean up upload temp directory:', err)
        }
      }
    }
  }
  throw new Error('Select a plugin package directory (containing plugin.json) or a .zip archive')
}

/** Upload by explicit path (directory or zip); when `sourcePath` is given, source and install package are uploaded separately */
export async function uploadLatticePackage(
  source: string,
  sourcePath?: string
): Promise<LatticeUploadResult> {
  const trimmed = String(source ?? '').trim()
  if (!trimmed) return { ok: false, error: 'Missing plugin package path' }
  try {
    const resolved = await resolveUploadRoot(trimmed)
    try {
      return await uploadPackageDirAsLatticeResult(resolved.root, sourcePath)
    } finally {
      resolved.cleanup?.()
    }
  } catch (err) {
    const message = latticeErrorMessage(err)
    logger.warn(`[Lattice] Failed to upload plugin package (${trimmed}): ${message}`)
    return { ok: false, error: message }
  }
}

/**
 * Source directory uploaded together with a direct publish of an "installed plugin".
 *
 * The directory counts as source only when its `plugin.json` really is for the **same plugin**; otherwise no
 * source is uploaded (falling back to the legacy "install package bytes also serve as the source package"
 * convention), so that a wrong directory is never uploaded by mistake.
 */
function sourceDirForInstalledPublish(pluginId: string): string | undefined {
  const resolved = resolvePluginSource(pluginId)
  if (!resolved?.path) return undefined
  try {
    const raw = fs.readFileSync(path.join(resolved.path, PLUGIN_MANIFEST_FILE), 'utf-8')
    const manifest = JSON.parse(raw.replace(/^\uFEFF/u, '')) as { id?: unknown }
    return manifest?.id === pluginId ? resolved.path : undefined
  } catch {
    return undefined
  }
}

/**
 * `lattice:hub-publish-installed`: publish this **locally installed** plugin straight to the plugin hub.
 *
 * Why it is needed (user 2026-11-23: "why must the user pick the directory themselves to publish a local plugin?"):
 * the detail page only offers "publish to hub" for installed plugins that are not published yet, and both the
 * install package directory (`userData/plugins/<id>`) and the source directory already exist — no need to pop a
 * system directory picker and make the user hunt down their own plugin on disk again. When the installed package
 * cannot be found, the caller falls back to "pick a directory and publish".
 */
export async function publishInstalledLatticePlugin(
  pluginId: string
): Promise<LatticeUploadResult> {
  const id = String(pluginId ?? '').trim()
  if (!id) return { ok: false, error: 'Missing plugin id' }
  const installed = findExternalPlugin(id)
  if (!installed) {
    return {
      ok: false,
      error: `Plugin '${id}' is not installed on this machine and cannot be published directly`
    }
  }
  try {
    return await uploadPackageDirAsLatticeResult(installed.dir, sourceDirForInstalledPublish(id))
  } catch (err) {
    const message = latticeErrorMessage(err)
    logger.warn(`[Lattice] Failed to publish installed plugin '${id}': ${message}`)
    return { ok: false, error: message }
  }
}

/** Open a directory picker and upload (user cancel returns `{ok:true,canceled:true}`, which is not a failure) */
export async function pickAndUploadLatticePackage(): Promise<LatticeUploadResult> {
  const result = await dialog.showOpenDialog({
    title:
      'Select the plugin package directory to publish (build output directory containing plugin.json)',
    properties: ['openDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { ok: true, canceled: true }
  }
  return await uploadLatticePackage(result.filePaths[0])
}

/**
 * Open two directory pickers: first the build output (install package), then the source directory (source package).
 *
 * This targets "a plugin inside a repository": `dist/<id>/` is the packaged output and `plugins/<id>/` the
 * TypeScript source; the two byte sets differ, so only this way does the platform's "source code" download yield
 * the real source. Canceling either dialog is treated as "publish canceled".
 */
export async function pickAndUploadLatticePackageWithSource(): Promise<LatticeUploadResult> {
  const pkg = await dialog.showOpenDialog({
    title: 'Select the install package directory to publish (build output, containing plugin.json)',
    properties: ['openDirectory']
  })
  if (pkg.canceled || pkg.filePaths.length === 0) {
    return { ok: true, canceled: true }
  }
  const src = await dialog.showOpenDialog({
    title:
      'Select the source directory for this version (source project, without node_modules; uploaded separately from the install package)',
    properties: ['openDirectory']
  })
  if (src.canceled || src.filePaths.length === 0) {
    return { ok: true, canceled: true }
  }
  return await uploadLatticePackage(pkg.filePaths[0], src.filePaths[0])
}

/** Open a .zip install package picker and upload (goes through the same extract/manifest/publish pipeline) */
export async function pickAndUploadZipLatticePackage(): Promise<LatticeUploadResult> {
  const result = await dialog.showOpenDialog({
    title: 'Select the .zip install package to publish (root contains plugin.json)',
    properties: ['openFile'],
    filters: [{ name: 'Lattice plugin package', extensions: ['zip'] }]
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { ok: true, canceled: true }
  }
  return await uploadLatticePackage(result.filePaths[0])
}

// ---------- Download install ----------

/** Pick a version: an explicit version wins, then latest_version, then the first entry in the version list (the platform sorts newest first) */
function pickVersion(detail: HubDetail, requested?: string): HubVersion {
  const versions = detail.versions
  if (versions.length === 0) {
    throw new Error(`Plugin '${detail.plugin_id}' has no published version available for download`)
  }
  const wanted = requested?.trim()
  if (wanted) {
    const hit = versions.find((item) => item.version === wanted)
    if (!hit) {
      throw new Error(
        `Plugin '${detail.plugin_id}' has no version '${wanted}' (available: ${versions.map((item) => item.version).join(', ')})`
      )
    }
    return hit
  }
  if (detail.latest_version) {
    const hit = versions.find((item) => item.version === detail.latest_version)
    if (hit) return hit
  }
  return versions[0]
}

/** Download and install (or upgrade) a plugin from the plugin hub; failures return `{ok:false,error}` */
export async function installLatticePlugin(
  pluginId: string,
  version?: string
): Promise<LatticeInstallResult> {
  const id = String(pluginId ?? '').trim()
  if (!id) return { ok: false, error: 'Missing plugin id' }
  if (!hasLatticeSession()) {
    return { ok: false, error: 'Not logged in to the plugin hub, please log in first' }
  }
  if (isProfileSwitchInProgress() || !profileMatchesSession()) {
    return {
      ok: false,
      error: 'The account data space is switching, please wait before installing/updating'
    }
  }
  try {
    return await withPluginOperation(
      id,
      'Installing/updating',
      () => installLatticePluginInner(id, version),
      { action: 'install', name: id }
    )
  } catch (err) {
    // Lock conflict (another entry is installing/uninstalling the same plugin): reject readably instead of letting the two operations overwrite each other
    return { ok: false, error: latticeErrorMessage(err) }
  }
}

async function installLatticePluginInner(
  pluginId: string,
  version?: string
): Promise<LatticeInstallResult> {
  const id = String(pluginId ?? '').trim()
  if (!id) return { ok: false, error: 'Missing plugin id' }
  try {
    const detail = await getLatticeHubDetail(id)
    if (detail.install_enabled === false) {
      return {
        ok: false,
        error: `Plugin '${id}' cannot be installed right now (the platform has disabled installation for this plugin)`
      }
    }
    const target = pickVersion(detail, version)
    logger.info(
      `[Lattice] Downloading ${detail.plugin_id}@${target.version} (sha256=${target.sha256.slice(0, 12)}...)`
    )

    const downloaded = await downloadLatticeFile(
      `/v1/hub/plugins/${encodeURIComponent(detail.plugin_id)}/versions/${encodeURIComponent(target.version)}/download`,
      { expectedSha256: target.sha256 }
    )

    // Materialize: temp zip → extract → install core (it validates the id/entries and checks for built-in id collisions)
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ryten-lattice-'))
    const zipPath = path.join(
      workDir,
      target.asset_name || `${detail.plugin_id}-${target.version}.zip`
    )
    let extracted: string | null = null
    let info: InstalledPackageInfo
    try {
      fs.writeFileSync(zipPath, downloaded.bytes)
      extracted = await extractZipToTemp(zipPath)
      info = installPackageDir(extracted, { expectId: detail.plugin_id })
    } finally {
      if (extracted) {
        try {
          fs.rmSync(extracted, { recursive: true, force: true })
        } catch (err) {
          logger.warn('[Lattice] Failed to clean up extraction temp directory:', err)
        }
      }
      try {
        fs.rmSync(workDir, { recursive: true, force: true })
      } catch (err) {
        logger.warn('[Lattice] Failed to clean up download temp directory:', err)
      }
    }

    // The user actively clicked "install": enable and load the main module right after installing (same
    // convention as the existing install flow). On upgrade (the same id is already running) a **reload** is
    // required: `installPackageDir` just overwrote the package on disk, and a plain load returns early because
    // the module is already loaded, leaving the main process running the old module — new channels in the new
    // version only take effect after a restart.
    setEnabledOverride(info.id, true)
    let loadError: string | null = null
    try {
      reloadExternalMain(info.id)
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err)
      logger.error(`[Lattice] Installed plugin '${info.id}' failed to load:`, err)
    }
    broadcastPluginStateChanged()

    if (loadError) {
      return {
        ok: false,
        error: `Plugin '${info.id}' is installed (v${info.version}) but failed to load: ${loadError}. You can re-enable it in the plugin panel.`
      }
    }

    // Install record (version/enabled state/device): failures only warn — the plugin is already installed locally, so this should not fail the install
    try {
      await latticeRequest(`/v1/hub/installs/${encodeURIComponent(info.id)}`, {
        method: 'PUT',
        body: {
          version: info.version,
          enabled: true,
          device_id: getLatticeDeviceId() ?? undefined
        }
      })
    } catch (err) {
      logger.warn(
        `[Lattice] Failed to write install record (already installed locally): ${latticeErrorMessage(err)}`
      )
    }

    // If the version ships source, download and extract it into the local source directory automatically (a failure does not fail the install).
    // The source stays an internal plugin asset (used by republish and workshop authoring); its location is never returned to the renderer.
    let sourceError: string | undefined
    let sourceBackupPath: string | undefined
    if (versionHasSource(target)) {
      const installedId = detail.plugin_id
      const expectedSourceSha = target.source_sha256?.toLowerCase() || undefined
      try {
        // The same version with identical content was already downloaded → reuse it instead of downloading again
        const existing = resolvePluginSource(installedId)
        if (
          existing &&
          existing.version === target.version &&
          expectedSourceSha &&
          existing.sha256 === expectedSourceSha
        ) {
          logger.info(
            `[Lattice] ${installedId}@${target.version} source is already local, skipping duplicate download`
          )
        } else {
          logger.info(`[Lattice] Downloading source ${installedId}@${target.version}...`)
          const downloaded = await downloadLatticeFile(
            `/v1/hub/plugins/${encodeURIComponent(installedId)}/versions/${encodeURIComponent(target.version)}/source`,
            expectedSourceSha ? { expectedSha256: expectedSourceSha } : {}
          )
          const actualSha =
            expectedSourceSha ?? createHash('sha256').update(downloaded.bytes).digest('hex')
          const stored = await installSourceBytes({
            pluginId: installedId,
            version: target.version,
            bytes: downloaded.bytes,
            sha256: actualSha,
            ...(target.source_asset_name ? { assetName: target.source_asset_name } : {})
          })
          if (stored.backupPath) sourceBackupPath = stored.backupPath
          recordLatticeSourceCache(installedId, {
            path: stored.path,
            version: target.version,
            sha256: actualSha,
            managed: stored.managed
          })
          // Source landed in the user plugin path = one more draft in the plugin-mode sidebar; make the renderer refresh right away
          if (stored.managed === 'pluginsPath') broadcastWorkshopChanged()
          logger.info(`[Lattice] Source ready: ${installedId}@${target.version} -> ${stored.path}`)
        }
      } catch (err) {
        sourceError = latticeErrorMessage(err)
        logger.warn(
          `[Lattice] Failed to download source after installing '${installedId}@${target.version}' (install unaffected): ${sourceError}`
        )
      }
    }

    notifyStateChanged()
    /**
     * Pull the install records once after install/update (other plugins are not auto-completed): a
     * freshly installed machine may be missing plugins that the account has install records for, and
     * the enabled state of this plugin may have changed elsewhere. Plugin **data** is not part of this
     * pull: it syncs through the data platform's `plugins.state` dataset. Not awaited: the install
     * result does not depend on network sync, so let it finish in the background.
     */
    // The user may have logged out during the install: skip another background pull without a session
    // (otherwise an "unauthenticated" sync result would be written into the new account space's status bar)
    if (hasLatticeSession()) void syncLatticeInstalls({ direction: 'pull', installMissing: false })
    logger.info(
      `[Lattice] Install complete: ${info.id}@${info.version}${info.upgraded ? ' (upgrade)' : ''}`
    )
    return {
      ok: true,
      id: info.id,
      name: info.name,
      version: info.version,
      ...(sourceError ? { sourceError } : {}),
      ...(sourceBackupPath ? { sourceBackupPath } : {})
    }
  } catch (err) {
    let message = latticeErrorMessage(err)
    // Convert a 404 into a user-understandable reason when the platform deleted the plugin (auto-complete failures need readable text)
    if (err instanceof LatticeApiError && err.status === 404) {
      message = `Plugin '${id}' does not exist in the plugin hub (it may have been deleted by the author): ${message}`
    }
    logger.warn(`[Lattice] Failed to install '${id}' from plugin hub: ${message}`)
    return { ok: false, error: message }
  }
}

/** Result of fetching the source on demand before "open source" */
export interface EnsureLatticeSourceResult {
  ok: boolean
  path?: string
  version?: string
  error?: string
}

/**
 * **On-demand source fetch** before opening source: when this machine has no source, download it once from the
 * plugin hub for "the version installed here" and extract it into the plugin storage path.
 *
 * Why it is needed: a failed source download at install time is only recorded in `sourceError` and does not fail
 * the install, so a state can arise where the hub shows the plugin as installed and flagged as having source, but
 * clicking "modify in chat" can only fall back to the file explorer (user 2026-11-25; a reinstall fixed it). This
 * turns "reinstall once" into a recoverable on-demand download, so the user need not uninstall the plugin or
 * restart the app.
 *
 * Constraints:
 * - only fetch the source for **the version installed here**; never pair the latest source with an older install
 *   package (a version mismatch is worse than having no source);
 * - when logged out / when the platform has no source package for that version, return a readable reason for the
 *   UI to show (do not silently open a folder);
 * - when source already exists (even in the userData fallback directory), do nothing and leave migration to the caller.
 */
export async function ensureLatticePluginSource(
  pluginIdRaw: unknown
): Promise<EnsureLatticeSourceResult> {
  const pluginId = typeof pluginIdRaw === 'string' ? pluginIdRaw.trim() : ''
  if (!pluginId) return { ok: false, error: 'Missing plugin id' }
  if (isPluginOperationRunning(pluginId)) {
    return {
      ok: false,
      error: 'The plugin is installing/updating; wait for it to finish before opening the source'
    }
  }

  const existing = resolvePluginSource(pluginId)
  if (existing) {
    return {
      ok: true,
      path: existing.path,
      ...(existing.version ? { version: existing.version } : {})
    }
  }

  if (!hasLatticeSession()) {
    return {
      ok: false,
      error:
        'This machine has no source for this plugin and you are not logged in to the plugin hub, ' +
        'so the source cannot be downloaded automatically. Log in to the plugin hub and retry, or reinstall a version that ships with a source package.'
    }
  }

  const installed = findExternalPlugin(pluginId)
  if (!installed) {
    return {
      ok: false,
      error: `Plugin '${pluginId}' is not installed on this machine and there is no source for it either: install it from the plugin hub first (the source is downloaded automatically)`
    }
  }

  try {
    const detail = await getLatticeHubDetail(pluginId)
    const installedVersion = installed.manifest.version
    const target = detail.versions.find((item) => item.version === installedVersion)
    if (!target) {
      return {
        ok: false,
        error:
          `The plugin hub has no version v${installedVersion} installed on this machine (it may have been deleted by the author), ` +
          'so the source matching the install package cannot be downloaded. Update/reinstall a version that ships with source.'
      }
    }
    if (!versionHasSource(target)) {
      return {
        ok: false,
        error: `Plugin v${installedVersion} has no published source package, so a plugin workspace cannot be created (ask the author to publish the source, or install a version that ships with source).`
      }
    }

    const expectedSourceSha = target.source_sha256?.toLowerCase() || undefined
    logger.info(
      `[Lattice] Local source is missing, downloading it on demand: ${pluginId}@${target.version}`
    )
    const downloaded = await downloadLatticeFile(
      `/v1/hub/plugins/${encodeURIComponent(pluginId)}/versions/${encodeURIComponent(target.version)}/source`,
      expectedSourceSha ? { expectedSha256: expectedSourceSha } : {}
    )
    const actualSha =
      expectedSourceSha ?? createHash('sha256').update(downloaded.bytes).digest('hex')
    const stored = await installSourceBytes({
      pluginId,
      version: target.version,
      bytes: downloaded.bytes,
      sha256: actualSha,
      ...(target.source_asset_name ? { assetName: target.source_asset_name } : {})
    })
    recordLatticeSourceCache(pluginId, {
      path: stored.path,
      version: target.version,
      sha256: actualSha,
      managed: stored.managed
    })
    if (stored.managed === 'pluginsPath') broadcastWorkshopChanged()
    logger.info(`[Lattice] On-demand source ready: ${pluginId}@${target.version} -> ${stored.path}`)
    return { ok: true, path: stored.path, version: target.version }
  } catch (err) {
    const message = latticeErrorMessage(err)
    logger.warn(`[Lattice] Failed to download the missing source on demand: ${message}`)
    return {
      ok: false,
      error: `Failed to download the source: ${message}. Check the network / plugin hub login state and retry, or reinstall the plugin.`
    }
  }
}

/**
 * Outcome of one background "restore missing plugin sources" pass
 */
export interface LatticeSourceRestoreResult {
  /** Plugin ids whose source was downloaded again */
  restored: string[]
  /** Plugin ids that could not be restored (not on the hub / no source package / network) */
  failed: Array<{ pluginId: string; error: string }>
  /** true = skipped because there is no login session or the account space is switching */
  skipped: boolean
}

/** One restore pass at a time: startup pull, login pull and the 60s auto-pull may overlap */
let sourceRestoreTask: Promise<LatticeSourceRestoreResult> | null = null
/** One automatic pass per process: failures stay visible in the log and the user can retry on demand */
let sourceRestoreAttempted = false

/**
 * Re-download the source of every installed plugin that has no local source directory.
 *
 * Why this exists: the Windows NSIS updater removes the old install directory recursively, which
 * also deletes `<install dir>/data/plugins` (the default plugin storage path). The plugin packages
 * under `userData/plugins/` and all business data in the database survive, but **plugin mode is
 * driven by the draft/source list** — after such an update the sidebar looks completely empty and
 * every plugin session points at a directory that no longer exists. Restoring the sources from the
 * plugin hub brings the drafts (and therefore plugin mode) back without asking the user to reinstall
 * each plugin by hand.
 *
 * Boundaries:
 * - only runs when **this process recreated the plugin storage root** (`wasPluginsStorageDirectoryRecreated`):
 *   deleting one draft under an existing root is a user action and must not be undone by a sync;
 * - only an installed plugin **without** any local source is touched (`resolvePluginSource`);
 * - the version restored is the one installed locally (`ensureLatticePluginSource`);
 * - a plugin that was never published to the hub simply fails this attempt (logged at info level);
 * - failures never throw and never block the caller: this runs in the background after a pull.
 */
export async function restoreMissingLatticePluginSources(): Promise<LatticeSourceRestoreResult> {
  const empty: LatticeSourceRestoreResult = { restored: [], failed: [], skipped: false }
  if (!wasPluginsStorageDirectoryRecreated()) return { ...empty, skipped: true }
  if (sourceRestoreAttempted) return { ...empty, skipped: true }
  if (!hasLatticeSession()) return { ...empty, skipped: true }
  if (isProfileSwitchInProgress() || !profileMatchesSession()) return { ...empty, skipped: true }
  if (sourceRestoreTask) return await sourceRestoreTask
  sourceRestoreAttempted = true

  const task = (async (): Promise<LatticeSourceRestoreResult> => {
    const result: LatticeSourceRestoreResult = { restored: [], failed: [], skipped: false }
    for (const plugin of scanExternalPlugins()) {
      try {
        if (resolvePluginSource(plugin.id)) continue
        const ensured = await ensureLatticePluginSource(plugin.id)
        if (ensured.ok) {
          result.restored.push(plugin.id)
          // The draft/source list changed: have plugin mode reload it right away
          broadcastWorkshopChanged()
          logger.info(
            `[Lattice] Restored missing plugin source after local data loss: ${plugin.id}`
          )
        } else {
          result.failed.push({ pluginId: plugin.id, error: ensured.error ?? 'unknown error' })
        }
      } catch (err) {
        result.failed.push({ pluginId: plugin.id, error: latticeErrorMessage(err) })
      }
    }
    if (result.restored.length > 0) {
      logger.info(
        `[Lattice] Restored ${result.restored.length} missing plugin source(s): ${result.restored.join(', ')}`
      )
    }
    if (result.failed.length > 0) {
      // Info, not warn: plugins built locally have no hub source package, which is a normal state
      logger.info(
        `[Lattice] ${result.failed.length} plugin source(s) could not be restored automatically: ` +
          result.failed.map((item) => `${item.pluginId} (${item.error})`).join('; ')
      )
    }
    return result
  })()

  sourceRestoreTask = task
  try {
    return await task
  } finally {
    if (sourceRestoreTask === task) sourceRestoreTask = null
  }
}

// ---------- Republish / local directory import ----------

/** Resolve the source directory on republish: explicit argument → the last downloaded source, then the installed package directory */
function resolveRepublishRoot(pluginId: string, sourceDir?: string): string {
  const explicit = typeof sourceDir === 'string' ? sourceDir.trim() : ''
  if (explicit) {
    let stat: fs.Stats
    try {
      stat = fs.statSync(explicit)
    } catch {
      throw new Error(`Source directory does not exist: ${explicit}`)
    }
    if (!stat.isDirectory()) throw new Error(`Source directory is not a folder: ${explicit}`)
    assertNotInstalledPackageRoot(pluginId, explicit)
    return resolvePackageRoot(explicit)
  }
  const resolved: ResolvedPluginSource | null = resolvePluginSource(pluginId)
  if (resolved) {
    /**
     * Source in the userData fallback directory must first be promoted to the plugin storage path: only a draft
     * directory can be built/published. When promotion fails, do not use it for a `draftDir` build (different
     * paths would end in an obscure error).
     */
    const promoted = resolved.inWorkshop
      ? resolved
      : (promoteSourceToWorkshop(pluginId) ?? resolved)
    assertNotInstalledPackageRoot(pluginId, promoted.path)
    return promoted.path
  }
  /**
   * No longer falls back to "the locally installed plugin package directory" (`userData/plugins/<id>`):
   * that is build output, not source. Publishing it as source would re-upload **old code** as a new version
   * and write the new version number into the install package's plugin.json — the page then shows vNew while
   * the old artifacts are still running (user 2026-11-25: "version number does not match after publishing").
   * Refuse honestly when there is no source.
   */
  throw new Error(
    `This machine has no source directory for '${pluginId}', so a new version cannot be published. Install a version that ships with source from the plugin hub first, ` +
      'or use "Open source / Modify in chat" in the details to fetch the source automatically and retry.'
  )
}

/** Reject an explicitly passed directory that is an "installed package directory": it is output, publishing it would ship old code as a new version */
function assertNotInstalledPackageRoot(pluginId: string, dir: string): void {
  const installed = installedPackageDirOf(pluginId)
  if (installed && isSamePath(dir, installed)) {
    throw new Error(
      `The directory is this machine's installed plugin package (build output), not editable source: ${dir}. ` +
        'Open the source in the plugin workshop / plugin hub first (this downloads the source package), then publish a new version.'
    )
  }
}

/**
 * Whether the directory itself is an **already built plugin package**: `plugin.json` declares `entry.main` /
 * `entry.renderer` and both entry files really exist in the directory.
 *
 * Note the difference from a "source directory": a workshop/repository source `plugin.json` usually does **not**
 * declare entry (the build writes entry into the output), so a source directory is not an install package and
 * must not be published.
 */
function isBuiltPackageDir(dir: string): boolean {
  try {
    const raw = fs.readFileSync(path.join(dir, PLUGIN_MANIFEST_FILE), 'utf-8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/u, '')) as {
      entry?: { main?: unknown; renderer?: unknown }
    }
    const main = typeof parsed?.entry?.main === 'string' ? parsed.entry.main : ''
    const renderer = typeof parsed?.entry?.renderer === 'string' ? parsed.entry.renderer : ''
    return (
      main !== '' &&
      renderer !== '' &&
      fs.existsSync(path.join(dir, main)) &&
      fs.existsSync(path.join(dir, renderer))
    )
  } catch {
    return false
  }
}

/** Read a source directory's plugin.json (a source manifest may have no entry; returns null when unreadable/invalid) */
function readSourceManifest(dir: string): LocalPackageManifest | null {
  try {
    const raw = fs.readFileSync(path.join(dir, PLUGIN_MANIFEST_FILE), 'utf-8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/u, '')) as unknown
    return asRecord(parsed) ? (parsed as LocalPackageManifest) : null
  } catch {
    return null
  }
}

/**
 * Whether the source directory is a "workshop draft" (= `<id>/` under the configured plugin storage path).
 *
 * The directory is not required to already contain `workshop.json`: source packages downloaded from the plugin
 * hub only have `plugin.json` and should still be buildable/publishable directly (the build writes workshop.json
 * at the end). The old check required workshop.json, so a plugin that was just installed and never edited in chat
 * always reported "not a publishable build output" on "publish new version" — the user had to change a file first.
 */
function isWorkshopSourceRoot(pluginId: string, dir: string): boolean {
  try {
    return isSamePath(dir, draftDir(pluginId))
  } catch {
    // Without a configured plugin storage path draftDir throws: treat it as "not a draft" and let the error below explain where to go
    return false
  }
}

/** Locally installed plugin package directory (`userData/plugins/<id>`) — it is output, not source, and must not be published */
function installedPackageDirOf(pluginId: string): string | null {
  const installed = findExternalPlugin(pluginId)
  return installed ? path.resolve(installed.dir) : null
}

/** Resolve the **install package root** for publishing (a source directory ≠ an install package; this is the most confusing part of this layer) */
async function resolveRepublishPackageRoot(pluginId: string, sourceRoot: string): Promise<string> {
  // Legacy convention: the source directory is itself build output (external plugin repositories used to upload dist as the source directory)
  if (isBuiltPackageDir(sourceRoot)) return sourceRoot

  if (!isWorkshopSourceRoot(pluginId, sourceRoot)) {
    throw new Error(
      `The source directory is not a publishable **build output** (plugin.json has no entry, or the entry files do not exist): ${sourceRoot}. ` +
        'The plugin hub only accepts install packages with main / renderer entries: build in the plugin workshop / plugin repository first (producing dist/<id>), then publish a new version.'
    )
  }

  /**
   * Workshop draft: install package = build output `dist/<id>` (the build writes entry into the output manifest),
   * source package = draft directory. When the output is missing or behind the source, **build on the spot** —
   * "publish new version" means "ship the current source"; publishing with stale output would install old code for
   * users (and the version numbers would still match, making it very hard to spot when debugging).
   */
  if (!hasBuild(pluginId) || isBuildStale(pluginId)) {
    logger.info(`[Lattice] Republish needs a fresh build for ${pluginId}, building the draft first`)
    const built = await buildDraft(pluginId)
    if (!built.info.ok) {
      throw new Error(
        `Build failed before publishing: ${built.info.errors.join('; ') || 'unknown reason'} (use plugin_build in the plugin workshop for detailed diagnostics)`
      )
    }
  }
  const dist = distDir(pluginId)
  if (!isBuiltPackageDir(dist)) {
    throw new Error(
      `The build output is incomplete (plugin.json entry, or main.cjs / renderer.mjs, is missing): ${dist}. ` +
        'Rebuild in the plugin workshop, then publish.'
    )
  }
  return dist
}

/**
 * `lattice:republish`: source directory → install package root (a workshop draft is built first / reuses
 * `dist/<id>`; if it is already build output, use it as is) → **upload the install package zip and the source
 * package zip separately** → POST → PUT.
 *
 * The version is required and must be greater than the platform's current latest version; server 409s are turned
 * into readable errors (a source that cannot be replaced is also a 409).
 */
export async function republishLatticePlugin(
  input: LatticeRepublishInput
): Promise<LatticeRepublishResult> {
  try {
    const pluginId = String(input?.pluginId ?? '').trim()
    if (!PLUGIN_ID_RE.test(pluginId)) throw new Error(`Invalid plugin id: ${pluginId || '(empty)'}`)
    const version = String(input?.version ?? '').trim()
    if (!VERSION_RE.test(version)) {
      throw new Error(
        `Version is required and must be semver (for example 1.4.2): ${version || '(empty)'}`
      )
    }
    const sourceRoot = resolveRepublishRoot(pluginId, input?.sourceDir)
    /**
     * The source directory is **not** the install package: a workshop/repository source `plugin.json` has no entry
     * (entry is written into `dist/<id>` only at build time). The old implementation validated the source directory
     * as an install package, so every publish from source failed with "plugin.json's entry is missing main /
     * renderer" (user feedback 2026-11-23). Now the install package comes from the build output and the source
     * directory is only uploaded as the source package.
     */
    const packageRoot = await resolveRepublishPackageRoot(pluginId, sourceRoot)
    const files = collectPackageFiles(packageRoot)
    if (files.length === 0)
      throw new Error(`The install package directory is empty: ${packageRoot}`)
    const { manifest } = readLocalPackageManifest(packageRoot, files)
    if (manifest.id !== pluginId) {
      throw new Error(
        `The install package plugin.json.id (${manifest.id}) does not match the plugin id to publish (${pluginId})`
      )
    }
    /**
     * Read the source manifest separately and write it back separately: the source directory's manifest may have
     * no entry (it cannot pass the install package validation); after a successful publish only the version number
     * is written back, keeping "local source version = just published version".
     */
    const sourceManifest = readSourceManifest(sourceRoot)
    if (sourceManifest && typeof sourceManifest.id === 'string' && sourceManifest.id !== pluginId) {
      throw new Error(
        `The source directory plugin.json.id (${sourceManifest.id}) does not match the plugin id to publish (${pluginId})`
      )
    }
    const changelog =
      typeof input.changelog === 'string' && input.changelog.trim() !== ''
        ? input.changelog.trim()
        : undefined
    const published = await publishPackageDir(packageRoot, {
      // Source separate from the install package: when they are the same directory (legacy convention), keep "the same zip serves as the source package"
      ...(isSamePath(packageRoot, sourceRoot)
        ? { includeSource: true }
        : { sourcePath: sourceRoot }),
      versionOverride: version,
      ...(changelog ? { changelogOverride: changelog } : {})
    })
    // Write to disk when the version differs from plugin.json on disk: keep the local source state consistent with the version just published
    const sourceVersion =
      sourceManifest && typeof sourceManifest.version === 'string' ? sourceManifest.version : ''
    if (sourceManifest && sourceVersion !== published.version) {
      try {
        fs.writeFileSync(
          path.join(sourceRoot, PLUGIN_MANIFEST_FILE),
          `${JSON.stringify({ ...sourceManifest, version: published.version }, null, 2)}\n`,
          'utf-8'
        )
        logger.info(
          `[Lattice] Updated source plugin.json version for ${pluginId} to ${published.version}`
        )
      } catch (err) {
        logger.warn(
          '[Lattice] Failed to write back plugin.json version (publish itself succeeded):',
          err
        )
      }
    }
    const sourceSha = published.sourceSha256 ?? published.sha256
    recordPublishedSource(pluginId, published.version, sourceRoot, sourceSha)
    recordLatticeSourceCache(pluginId, {
      path: sourceRoot,
      version: published.version,
      sha256: sourceSha
    })
    logger.info(
      `[Lattice] Republish complete: ${pluginId}@${published.version} ` +
        `(package ${packageRoot}, source ${sourceRoot})`
    )
    return {
      ok: true,
      plugin_id: pluginId,
      version: published.version,
      status: published.status,
      sourcePath: sourceRoot
    }
  } catch (err) {
    const message = latticeErrorMessage(err)
    logger.warn(`[Lattice] Republish failed: ${message}`)
    return { ok: false, error: message }
  }
}

/**
 * Local directory import: find "plugin directories that contain a plugin.json".
 *
 * Three layouts are supported:
 * 1. the selected directory is itself a plugin directory (plugin.json at the root);
 * 2. a direct child of the selected directory is a plugin directory (`<root>/<id>/plugin.json`, the most common
 *    plugin-repository layout);
 * 3. no direct child is a plugin but one level below is (`<root>/dist/<id>/plugin.json`) — for
 *    "repository root / build output in dist" layouts, so selecting the repository root also works;
 *    `node_modules` / `.git` / hidden directories are never scanned.
 */
function scanLocalPluginDirs(root: string): string[] {
  const looksLikePlugin = (dir: string): boolean =>
    fs.existsSync(path.join(dir, PLUGIN_MANIFEST_FILE))
  if (looksLikePlugin(root)) return [root]

  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch (err) {
    throw new Error(`Failed to read directory: ${latticeErrorMessage(err)}`)
  }
  const candidates: fs.Dirent[] = entries.filter(
    (entry) =>
      entry.isDirectory() && !entry.name.startsWith('.') && !PACKAGE_EXCLUDED_DIRS.has(entry.name)
  )
  // ② Direct children
  const direct = candidates
    .map((entry) => path.join(root, entry.name))
    .filter((dir) => looksLikePlugin(dir))
  if (direct.length > 0) return direct.sort((a, b) => a.localeCompare(b, 'en'))

  // ③ Drill down one more level (repository root → dist/<id> / plugins/<id>)
  const nested: string[] = []
  for (const entry of candidates) {
    const container = path.join(root, entry.name)
    let children: fs.Dirent[]
    try {
      children = fs.readdirSync(container, { withFileTypes: true })
    } catch {
      continue
    }
    for (const child of children) {
      if (!child.isDirectory() || child.name.startsWith('.')) continue
      const dir = path.join(container, child.name)
      if (looksLikePlugin(dir)) nested.push(dir)
    }
  }
  return nested.sort((a, b) => a.localeCompare(b, 'en'))
}

/** `lattice:import-local-dir`: open a directory picker → batch publish the plugins under a local source directory (install package + source) */
export async function importLocalPlugins(
  explicitDir?: string
): Promise<LatticeImportLocalDirResult> {
  const preset = typeof explicitDir === 'string' ? explicitDir.trim() : ''
  if (preset) {
    // Explicit path: for "set as plugin storage path" and automation/tooling (the normal UI passes nothing and uses the system picker)
    return await importLocalPluginsFromDir(preset)
  }
  const picked = await dialog.showOpenDialog({
    title:
      'Select the local plugin source directory (one plugin per subdirectory; you can also select a single plugin directory directly)',
    properties: ['openDirectory']
  })
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: true, canceled: true, imported: [], skipped: [] }
  }
  return await importLocalPluginsFromDir(picked.filePaths[0])
}

/**
 * Batch import by explicit path (kept for tooling/automation): publish every plugin directory that has a
 * plugin.json, taking the version from plugin.json.version and using the same zip for both the install package
 * and the source package.
 * A single failure is only recorded in skipped (with a readable reason) and does not affect the other plugins.
 */
export async function importLocalPluginsFromDir(
  dirPath: string
): Promise<LatticeImportLocalDirResult> {
  try {
    const root = path.resolve(String(dirPath ?? '').trim())
    let stat: fs.Stats
    try {
      stat = fs.statSync(root)
    } catch {
      throw new Error(`Directory does not exist: ${root}`)
    }
    if (!stat.isDirectory()) throw new Error(`Not a folder: ${root}`)
    const candidates = scanLocalPluginDirs(root)
    if (candidates.length === 0) {
      throw new Error(
        'No plugin with a plugin.json was found under the selected directory: select the plugin directory itself, a repository root with multiple plugin subdirectories, ' +
          'or a "build output" container directory (for example repository root/dist, where every subdirectory has a plugin.json)'
      )
    }
    logger.info(`[Lattice] Local directory import: ${root} (found ${candidates.length} plugins)`)
    const imported: LatticeImportLocalItem[] = []
    const skipped: LatticeImportLocalSkipped[] = []
    for (const dir of candidates) {
      try {
        const files = collectPackageFiles(dir)
        if (files.length === 0) throw new Error('The plugin directory is empty')
        const { manifest } = readLocalPackageManifest(dir, files)
        const version = typeof manifest.version === 'string' ? manifest.version.trim() : ''
        if (!VERSION_RE.test(version)) {
          throw new Error(`Invalid plugin.json.version (semver required): ${version || '(empty)'}`)
        }
        // Install package and source package are both the whole-directory zip; batch imports emit no progress events (progress is meaningless across several pipelines)
        await publishPackageDir(dir, {
          includeSource: true,
          silent: true,
          changelogOverride: `Imported from local source v${version}`
        })
        imported.push({ plugin_id: manifest.id, version })
        logger.info(`[Lattice] Local import published: ${manifest.id}@${version} (${dir})`)
      } catch (err) {
        const reason = latticeErrorMessage(err)
        skipped.push({ dir, reason })
        logger.warn(`[Lattice] Local import skipped: ${dir} (${reason})`)
      }
    }
    notifyStateChanged()
    return { ok: true, imported, skipped, root }
  } catch (err) {
    const message = latticeErrorMessage(err)
    logger.warn(`[Lattice] Local directory import failed: ${message}`)
    return { ok: false, error: message }
  }
}
