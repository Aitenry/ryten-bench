/**
 * Asynchronous file-content search backing the `grep` tool.
 *
 * The previous implementation scanned the tree with synchronous `readdirSync` / `statSync` /
 * `readFileSync` calls inside the Electron main process. On a normal project (especially one with
 * `node_modules` or build output) that blocked the main event loop for seconds: the window froze or
 * went white until the scan finished. This module keeps the scan off the main thread's critical
 * path by:
 * - walking with promise-based I/O and yielding between files;
 * - skipping dependency/VCS/build trees and binary assets;
 * - capping per-file size, per-line length, scanned files, matches and total wall time;
 * - honouring the tool call's abort signal.
 */
import * as fs from 'fs'
import * as path from 'path'
import {
  isBinarySearchPath,
  walkSearchEntries,
  yieldToEventLoop,
  type WalkSearchResult
} from './fs-search'

/** At most this many matching lines are returned to the model */
export const GREP_MAX_MATCHES = 100
/**
 * Candidate files one grep may inspect.
 *
 * Larger than `MAX_SCAN_ENTRIES` because a directory-heavy repository (assets, data, docs) can
 * otherwise exhaust the walk before reaching `src`; the time budget still bounds a slow disk.
 */
export const GREP_MAX_FILES = 5_000
/** Files larger than this are skipped (they are rarely source and dominate the scan) */
export const GREP_MAX_FILE_BYTES = 1024 * 1024
/**
 * Only the first N characters of a line are matched/reported.
 *
 * Minified bundles and generated data files can have multi-megabyte single lines; feeding one to a
 * user-supplied regex risks a very long backtracking run on the main thread, while the useful hit is
 * almost always in the first few hundred characters.
 */
export const GREP_MAX_LINE_CHARS = 20_000
/** Parallel file readers; kept small so regex work does not monopolise the event loop */
export const GREP_CONCURRENCY = 4
/** Hard wall-clock budget for one grep call (partial results are returned with `truncated`) */
export const GREP_TIME_BUDGET_MS = 10_000

/** One matching line (paths are virtual: `/src/file.ts`) */
export interface GrepMatch {
  path: string
  line: number
  content: string
}

export interface GrepSearchOptions {
  /** Real directory to search */
  root: string
  /** Line regular expression (flags are ignored/reset per line) */
  regex: RegExp
  /** Optional relative-path filter, used for the `glob` parameter */
  fileFilter?: (relativePath: string) => boolean
  /** Tool call abort signal */
  signal?: AbortSignal
  /** Test/override hooks (production uses the exported defaults) */
  maxMatches?: number
  maxFiles?: number
  timeBudgetMs?: number
}

export interface GrepSearchResult {
  matches: GrepMatch[]
  /** True when a cap or the time budget stopped the scan before every candidate file was read */
  truncated: boolean
  /** True when the caller's abort signal stopped the scan */
  aborted: boolean
  /** Number of candidate files handed to the scanner */
  scannedFiles: number
}

/** Read and scan one file; per-file errors are ignored so a single unreadable file cannot fail the search. */
async function scanFile(
  absolutePath: string,
  relativePath: string,
  regex: RegExp,
  signal: AbortSignal | undefined,
  maxMatches: number
): Promise<GrepMatch[]> {
  if (signal?.aborted) return []
  let stat: fs.Stats
  try {
    stat = await fs.promises.stat(absolutePath)
  } catch {
    return []
  }
  if (!stat.isFile() || stat.size <= 0 || stat.size > GREP_MAX_FILE_BYTES) return []

  let buffer: Buffer
  try {
    buffer = await fs.promises.readFile(absolutePath)
  } catch {
    return []
  }
  // A file that grew between stat and read is still bounded here; NUL bytes mark binary content.
  if (buffer.byteLength > GREP_MAX_FILE_BYTES || buffer.includes(0)) return []

  const lines = buffer.toString('utf8').split('\n')
  const matches: GrepMatch[] = []
  for (let index = 0; index < lines.length; index += 1) {
    if (matches.length >= maxMatches) break
    const line = lines[index]
    const candidate = line.length > GREP_MAX_LINE_CHARS ? line.slice(0, GREP_MAX_LINE_CHARS) : line
    // Reset lastIndex so a caller-provided /g regex behaves like a plain test per line.
    regex.lastIndex = 0
    if (!regex.test(candidate)) continue
    matches.push({
      path: `/${relativePath}`,
      line: index + 1,
      content: candidate.slice(0, 200)
    })
    if ((index & 2047) === 0 && signal?.aborted) break
  }
  return matches
}

/**
 * Search file contents under `root`.
 *
 * Candidate files are read with bounded concurrency, but matches are flattened back in traversal
 * order so the result is deterministic. The returned `truncated` flag tells the caller (and the
 * model) that a cap stopped the scan.
 */
export async function searchFiles(options: GrepSearchOptions): Promise<GrepSearchResult> {
  const startedAt = Date.now()
  const maxMatches = options.maxMatches ?? GREP_MAX_MATCHES
  const maxFiles = options.maxFiles ?? GREP_MAX_FILES
  const timeBudgetMs = options.timeBudgetMs ?? GREP_TIME_BUDGET_MS

  const walk: WalkSearchResult = await walkSearchEntries(options.root, {
    signal: options.signal,
    maxFiles,
    // Grep only cares about files; allow a much larger entry budget so directory-heavy trees do not
    // exhaust the scan before reaching source files. The file cap and time budget still bound it.
    maxEntries: Math.max(maxFiles * 4, 10_000)
  })
  let candidates = walk.entries.filter((entry) => !entry.endsWith('/'))
  if (options.fileFilter) candidates = candidates.filter(options.fileFilter)
  candidates = candidates.filter((entry) => !isBinarySearchPath(entry))

  let truncated = walk.truncated
  if (candidates.length > maxFiles) {
    candidates = candidates.slice(0, maxFiles)
    truncated = true
  }

  const results: Array<GrepMatch[] | undefined> = new Array(candidates.length)
  let nextIndex = 0
  let found = 0
  let scannedFiles = 0
  let stopped = false
  let hitLimit = false

  const worker = async (): Promise<void> => {
    while (true) {
      if (stopped || options.signal?.aborted) return
      if (found >= maxMatches) {
        hitLimit = true
        stopped = true
        return
      }
      if (Date.now() - startedAt >= timeBudgetMs) {
        hitLimit = true
        stopped = true
        return
      }
      const index = nextIndex
      nextIndex += 1
      if (index >= candidates.length) return

      const fileMatches = await scanFile(
        path.join(options.root, candidates[index]),
        candidates[index],
        options.regex,
        options.signal,
        maxMatches
      )
      scannedFiles += 1
      if (fileMatches.length > 0) {
        results[index] = fileMatches
        found += fileMatches.length
      }
      // Always give IPC/timers a turn between files, even when reads resolve from the OS cache.
      await yieldToEventLoop()
    }
  }

  const workerCount = Math.min(GREP_CONCURRENCY, Math.max(1, candidates.length))
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  const matches: GrepMatch[] = []
  for (const fileMatches of results) {
    if (!fileMatches) continue
    for (const match of fileMatches) {
      if (matches.length >= maxMatches) break
      matches.push(match)
    }
    if (matches.length >= maxMatches) break
  }

  const aborted = options.signal?.aborted === true
  return {
    matches,
    truncated: truncated || hitLimit || matches.length >= maxMatches,
    aborted,
    scannedFiles
  }
}
