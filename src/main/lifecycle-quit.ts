/**
 * Bounded quit teardown.
 *
 * User-visible defect (2026-12): quitting from the tray while an AI turn / a slow encrypted snapshot
 * was running could hang the process forever ("force quit from the tray because the window close
 * hung"). The teardown does real work — abort/wait for streams, stop maintenance, final snapshot,
 * close the database, plugin hooks — but none of it is allowed to block exit indefinitely:
 * the final database snapshot is bounded (the previous snapshot stays a complete, consistent file)
 * and the whole teardown is bounded as well. When a bound is exceeded the app logs and exits anyway.
 *
 * Dependency-free so the timeout semantics can be unit-tested with a fake slow flush under plain
 * Node.
 */

/** Upper bound for the final database snapshot / close during quit (8 s). */
export const QUIT_FINAL_SNAPSHOT_TIMEOUT_MS = 8_000

/** Upper bound for the whole quit teardown before the process exits anyway (15 s). */
export const QUIT_TEARDOWN_TIMEOUT_MS = 15_000

/**
 * Hard-exit watchdog: a few seconds after the teardown bound, no matter where the quit is stuck
 * (for example a window close handler that never returns), force the exit.
 */
export const QUIT_HARD_EXIT_TIMEOUT_MS = QUIT_TEARDOWN_TIMEOUT_MS + 2_000

export type BoundedResult<T> = { status: 'completed'; value: T } | { status: 'timeout' }

export interface QuitLogger {
  warn(message: string, error?: unknown): void
}

/**
 * Resolves with `timeout` when `work` does not settle within `timeoutMs`, otherwise with its value.
 * A rejection of `work` is forwarded (after the timer is cleaned up); a rejection arriving after the
 * timeout is still consumed here, so it cannot surface as an unhandled rejection during exit.
 */
export function raceWithTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<BoundedResult<T>> {
  return new Promise<BoundedResult<T>>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(
      () => {
        if (settled) return
        settled = true
        resolve({ status: 'timeout' })
      },
      Math.max(0, Math.floor(timeoutMs))
    )
    // Never keep the process alive just to observe the timeout.
    timer.unref?.()
    work.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ status: 'completed', value })
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

export interface RunQuitTeardownOptions {
  /** Teardown bound (defaults to {@link QUIT_TEARDOWN_TIMEOUT_MS}). */
  timeoutMs?: number
  logger?: QuitLogger
}

/**
 * Runs the quit teardown with a hard bound. Returns `timeout` when the bound expired (the caller
 * must then exit immediately); a teardown error is logged and reported as `completed` because the
 * process is quitting anyway and the next start repairs from the last complete snapshot.
 */
export async function runQuitTeardown(
  work: () => Promise<void>,
  options: RunQuitTeardownOptions = {}
): Promise<'completed' | 'timeout'> {
  const timeoutMs = options.timeoutMs ?? QUIT_TEARDOWN_TIMEOUT_MS
  let result: BoundedResult<void>
  try {
    result = await raceWithTimeout(Promise.resolve().then(work), timeoutMs)
  } catch (error) {
    options.logger?.warn('[Lifecycle] Quit teardown failed:', error)
    return 'completed'
  }
  if (result.status === 'timeout') {
    options.logger?.warn(
      `[Lifecycle] Quit teardown did not finish within ${timeoutMs} ms; exiting anyway (the last complete snapshot stays on disk)`
    )
    return 'timeout'
  }
  return 'completed'
}
