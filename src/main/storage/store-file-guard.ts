/**
 * Startup guard for the JSON files backing module-load `electron-store` instances.
 *
 * Why this exists (PKG-01): `electron-store` parses its file in the constructor, and several stores
 * are created at **module evaluation time** (`plugins/store.ts`, `crypto/provider-key.ts`). A
 * malformed state file therefore threw during the main bundle load, before `app.whenReady()`,
 * logging or window creation: the packaged app exited with no log at all and the dev build showed
 * only Electron's native "App threw an error during load" dialog. The adjacent `settings.json` was
 * already repaired before its store was constructed (`settings-file.ts`), but no such pre-flight
 * existed for the other state files.
 *
 * This module is the Electron-free half of the fix: it inspects `<userData>/<name>.json` before the
 * store is constructed, renames an unusable file aside as `<name>.invalid-<timestamp>.json`
 * (quarantine, never delete) and leaves the store to start from defaults. The Electron-aware
 * wrapper lives in `guarded-electron-store.ts`.
 *
 * Scope: this only covers JSON validity. A file that is valid JSON but has the wrong shape for a
 * particular store is a data problem, not a startup-crash problem.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

/** Minimal logger surface used by the guard (the Electron wrapper passes `electron-log`). */
export interface StoreFileGuardLogger {
  warn(...args: unknown[]): void
}

export interface StoreFileGuardOptions {
  /** Timestamp source for the quarantine file name (tests pin it). */
  now?: number
  logger?: StoreFileGuardLogger
}

export interface StoreFileGuardResult {
  /** Absolute path the unusable file was renamed to; `null` when nothing had to be quarantined. */
  quarantined: string | null
  /** True when the file existed but could not be used as a store object. */
  invalid: boolean
}

/** Absolute path of the file an `electron-store` named `name` uses under `userDataDir`. */
export function storeFilePath(userDataDir: string, name: string): string {
  return path.join(userDataDir, `${name}.json`)
}

/** Timestamped sibling name used to keep an invalid file for inspection. */
export function storeQuarantinePath(userDataDir: string, name: string, now: number): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-')
  return path.join(userDataDir, `${name}.invalid-${stamp}.json`)
}

/**
 * Whether a parsed JSON value is usable as electron-store content (a JSON object).
 *
 * `null` / arrays / primitives are structurally wrong for every store in this app: `conf` would
 * silently coerce some of them, which produces confusing runtime state instead of clear recovery.
 */
function isUsableStoreObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Makes `<userDataDir>/<name>.json` safe for `electron-store` construction.
 *
 * - file missing: nothing to do (the store starts from defaults);
 * - file readable and a JSON object: leave it untouched;
 * - file unreadable for a reason other than "missing" (permissions, a lock): leave it alone and log;
 *   the caller's store gets a chance to load it and the wrapper keeps the clear-invalid safety net;
 * - file is not a JSON object: rename it aside and log a warning.
 *
 * Never throws: this runs during module evaluation, where a throw aborts the whole main bundle.
 */
export function guardStoreFile(
  userDataDir: string,
  name: string,
  options: StoreFileGuardOptions = {}
): StoreFileGuardResult {
  const logger = options.logger
  const file = storeFilePath(userDataDir, name)
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      // Unreadable for another reason: do not move a file we could not inspect (it could be an
      // antivirus/indexer lock); the store construction itself will either succeed or fail loudly.
      logger?.warn(`[Storage] Could not inspect ${name}.json before store construction:`, error)
    }
    return { quarantined: null, invalid: false }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    parsed = undefined
  }
  if (isUsableStoreObject(parsed)) return { quarantined: null, invalid: false }

  const target = storeQuarantinePath(userDataDir, name, options.now ?? Date.now())
  try {
    fs.renameSync(file, target)
    logger?.warn(
      `[Storage] Invalid ${name}.json archived as ${path.basename(target)}; starting from defaults`
    )
    return { quarantined: target, invalid: true }
  } catch (error) {
    // The store wrapper still treats a JSON syntax error as "empty defaults"; a non-object JSON
    // value that cannot be moved aside is the only remaining edge, and it is reported here.
    logger?.warn(
      `[Storage] Invalid ${name}.json could not be archived; the store will start from defaults:`,
      error
    )
    return { quarantined: null, invalid: true }
  }
}
