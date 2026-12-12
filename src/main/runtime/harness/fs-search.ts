/**
 * Shared, asynchronous filesystem traversal for the `glob` / `grep` tools.
 *
 * Why this exists: the tools used `readdirSync` / `statSync` / `readFileSync` directly in the
 * Electron main process. A single `grep` over a workspace containing `node_modules` (or any build
 * output) blocked the main event loop for seconds, so the window looked frozen / white until the
 * scan finished. Traversal here is promise-based and yields periodically, and it skips
 * dependency/VCS/build directories that dominate a scan but almost never contain user source.
 */
import * as fs from 'fs'
import * as path from 'path'
import { MAX_SCAN_ENTRIES } from './tool-limits'

/**
 * Directories that are not searched unless they are the search root itself.
 *
 * These are generated or third-party trees: scanning them is the main cause of a multi-second
 * `grep` on an ordinary project, and their contents are almost never what a code search wants.
 * A caller that really needs them can pass the directory as the search `path` (e.g.
 * `/node_modules/pkg`), in which case only its root is exempt.
 */
const SKIPPED_SEARCH_DIR_NAMES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.pnpm-store',
  '.yarn',
  'node_modules',
  'bower_components',
  'dist',
  'out',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  '.turbo',
  '.cache',
  '.parcel-cache',
  'target',
  'obj',
  'Pods',
  'DerivedData',
  '__pycache__',
  '.venv',
  'venv',
  '.mypy_cache',
  '.pytest_cache',
  '.tox',
  'vendor',
  '.tmp'
])

/** Extensions whose content is binary (or compressed); reading them as UTF-8 only wastes I/O. */
const BINARY_FILE_EXTENSIONS = new Set([
  '7z',
  'a',
  'avi',
  'avif',
  'bin',
  'bmp',
  'bz2',
  'class',
  'db',
  'dll',
  'dylib',
  'eot',
  'exe',
  'flac',
  'gif',
  'glb',
  'gz',
  'ico',
  'jar',
  'jpeg',
  'jpg',
  'm4a',
  'mkv',
  'mov',
  'mp3',
  'mp4',
  'node',
  'ogg',
  'otf',
  'pdf',
  'png',
  'pyc',
  'pyo',
  'rar',
  'so',
  'sqlite',
  'sqlite3',
  'tar',
  'tgz',
  'tif',
  'tiff',
  'ttf',
  'wav',
  'wasm',
  'webm',
  'webp',
  'woff',
  'woff2',
  'xz',
  'zip'
])

/** Yield every N entries during a walk so a huge flat directory cannot starve IPC for long. */
const WALK_YIELD_EVERY = 200

/** Whether a directory name is skipped by the search tools. */
export function shouldSkipSearchDirectory(name: string): boolean {
  return SKIPPED_SEARCH_DIR_NAMES.has(name)
}

/** Whether a relative path's extension marks it as binary content. */
export function isBinarySearchPath(relativePath: string): boolean {
  const extension = path.extname(relativePath).replace(/^\./, '').toLowerCase()
  return extension.length > 0 && BINARY_FILE_EXTENSIONS.has(extension)
}

/** Let the Electron main process run pending IPC/timers between filesystem entries. */
export function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve))
}

export interface WalkSearchOptions {
  /** Search cancellation (the tool call's abort signal) */
  signal?: AbortSignal
  /** Output entry cap (directories + files); defaults to the shared recursive-search limit */
  maxEntries?: number
  /**
   * File cap (defaults to `maxEntries`). Grep uses this with a larger `maxEntries` so a directory-
   * heavy repository cannot consume the whole budget before any file is reached.
   */
  maxFiles?: number
  /** Skip dependency/VCS/build directories (default true) */
  skipIgnoredDirectories?: boolean
}

export interface WalkSearchResult {
  /**
   * Relative entries in traversal order. Directories keep the historical trailing `/` so glob
   * patterns continue to see `dir/` like before.
   */
  entries: string[]
  /** True when the entry cap stopped the walk before the tree was exhausted */
  truncated: boolean
  /** True when the caller's abort signal stopped the walk */
  aborted: boolean
}

/**
 * Recursively collect relative entries under `root`.
 *
 * Errors on individual directories are ignored (permission-denied trees are common and must not
 * fail the whole search). Symlinks are not followed, matching the previous implementation.
 */
export async function walkSearchEntries(
  root: string,
  options: WalkSearchOptions = {}
): Promise<WalkSearchResult> {
  const maxEntries = options.maxEntries ?? MAX_SCAN_ENTRIES
  const maxFiles = options.maxFiles ?? maxEntries
  const skipIgnored = options.skipIgnoredDirectories !== false
  const entries: string[] = []
  let fileCount = 0
  let truncated = false
  let aborted = false

  const visit = async (relativeDir: string): Promise<void> => {
    if (entries.length >= maxEntries || fileCount >= maxFiles) {
      truncated = true
      return
    }
    if (options.signal?.aborted) {
      aborted = true
      return
    }
    let dirents: fs.Dirent[]
    try {
      dirents = await fs.promises.readdir(path.join(root, relativeDir), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of dirents) {
      if (options.signal?.aborted) {
        aborted = true
        return
      }
      if (entries.length >= maxEntries || fileCount >= maxFiles) {
        truncated = true
        return
      }
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (skipIgnored && shouldSkipSearchDirectory(entry.name)) continue
        entries.push(`${relative}/`)
        await visit(relative)
      } else if (entry.isFile()) {
        entries.push(relative)
        fileCount += 1
      }
      if (entries.length > 0 && entries.length % WALK_YIELD_EVERY === 0) {
        await yieldToEventLoop()
      }
    }
  }

  await visit('')
  return { entries, truncated, aborted }
}
