/**
 * Atomic `rename` with a short retry for the transient Windows file-lock errors.
 *
 * On Windows a file that was just written/closed can still be held for a few milliseconds by the
 * antivirus scanner, the search indexer, Explorer or another reader; `renameSync` then fails with
 * `EPERM`/`EACCES`/`EBUSY`. The same class of failure already hit the account-directory renames and
 * the encrypted-profile migration (see `profiles/manager.ts`, `database/encrypted-migration.ts`,
 * `data-platform/vault/profile-vault.ts`), which retry with a short synchronous backoff.
 *
 * This module is the shared, dependency-injectable helper for **file** renames (the atomic JSON /
 * state writers use it). It keeps the atomic temp-file + rename pattern intact: a failed rename is
 * retried, and the last error is rethrown unchanged so a permanent failure (bad path, permission,
 * disk full, ...) still surfaces exactly like the plain `fs.renameSync` did.
 *
 * The retry uses a synchronous sleep on purpose: the callers are synchronous writers, the delays are
 * tens to hundreds of milliseconds, and the main process is about to continue with the same state
 * transition (profile switch / settings write) — the short block beats losing the write.
 */
import * as fs from 'node:fs'

/** Error codes Windows transiently returns while a file/directory is briefly held open. */
const RETRYABLE_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])

/** Number of retries after the first attempt (matches the existing account/profile rename helpers). */
export const DEFAULT_RENAME_RETRIES = 4
/** Base backoff; attempt N waits N * base (80/160/240/320 ms). */
export const DEFAULT_RENAME_RETRY_BASE_MS = 80

/** Synchronous sleep used between attempts; kept injectable so tests do not actually wait. */
function sleepSync(ms: number): void {
  if (ms <= 0) return
  const shared = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(shared, 0, 0, ms)
}

export interface RenameSyncRetryOptions {
  /** Retries after the first attempt; defaults to {@link DEFAULT_RENAME_RETRIES}. */
  readonly retries?: number
  /** Base backoff in milliseconds; attempt N waits N * base. Defaults to 80. */
  readonly baseDelayMs?: number
  /** Rename primitive; tests inject a fake. Defaults to `fs.renameSync`. */
  readonly rename?: (from: string, to: string) => void
  /** Synchronous sleep between attempts; tests inject a no-op. Defaults to an `Atomics.wait` spin. */
  readonly sleep?: (ms: number) => void
  /** Called before each retry (diagnostics/tests); receives the number of the attempt that will run. */
  readonly onRetry?: (error: NodeJS.ErrnoException, nextAttempt: number) => void
}

/**
 * Renames `from` to `to`, retrying the transient Windows lock errors with a short backoff.
 *
 * The behavior on a non-transient error (or after the retries are exhausted) is unchanged from
 * `fs.renameSync`: the original error is rethrown. A successful rename is atomic because both paths
 * live in the same directory (the temp-file + rename writers guarantee that).
 */
export function renameSyncWithRetry(
  from: string,
  to: string,
  options: RenameSyncRetryOptions = {}
): void {
  const rename = options.rename ?? fs.renameSync
  const sleep = options.sleep ?? sleepSync
  const retries = options.retries ?? DEFAULT_RENAME_RETRIES
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_RENAME_RETRY_BASE_MS
  let lastError: unknown = null
  for (let attempt = 0; ; attempt += 1) {
    try {
      rename(from, to)
      return
    } catch (error) {
      lastError = error
      const code = (error as NodeJS.ErrnoException | null)?.code ?? ''
      if (!RETRYABLE_RENAME_CODES.has(code) || attempt >= retries) break
      options.onRetry?.(error as NodeJS.ErrnoException, attempt + 2)
      sleep(baseDelayMs * (attempt + 1))
    }
  }
  throw lastError
}
