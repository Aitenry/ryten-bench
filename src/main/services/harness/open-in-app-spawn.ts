/**
 * Detached process launch for "open in app".
 *
 * `spawn()` reports startup failures asynchronously on the child (`'error'` event); the surrounding
 * `try/catch` only sees synchronous argument errors. The previous implementation called `.unref()`
 * immediately and attached no listener, so a stale detection entry (an editor uninstalled or moved
 * within the 60 s detection cache window) or an EACCES became an uncaught exception — and the main
 * process's uncaught-exception handler exits the app. This helper resolves from the child's
 * `'spawn'`/`'error'` lifecycle events instead, so the IPC call returns a readable failure.
 *
 * The module only depends on `node:child_process`, so the failure path can be regression-tested
 * offline (real missing executable or an injected fake child).
 */
import { spawn, type SpawnOptions } from 'node:child_process'

/** Result of an external launch (no throw on failure; the UI shows the raw error) */
export interface OpenInAppResult {
  ok: boolean
  error?: string
}

/** Narrow child contract: enough for both the real ChildProcess and test doubles */
export interface DetachedChild {
  once(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'spawn', listener: () => void): unknown
  unref(): void
}

/** Injectable spawn implementation (tests pass a fake child; production uses child_process) */
export type SpawnDetached = (
  command: string,
  args: string[],
  options: SpawnOptions
) => DetachedChild

/** Options shared by every "open outside the app" launch */
export const DETACHED_SPAWN_OPTIONS: SpawnOptions = {
  detached: true,
  stdio: 'ignore',
  windowsHide: false
}

/**
 * Launch a detached process and resolve once the OS reports whether it started.
 *
 * Failure is returned, never thrown: the caller forwards `error` to the renderer.
 */
export function launchDetached(
  command: string,
  args: string[],
  spawnImpl: SpawnDetached = spawn
): Promise<OpenInAppResult> {
  return new Promise((resolve) => {
    let child: DetachedChild
    try {
      child = spawnImpl(command, args, DETACHED_SPAWN_OPTIONS)
    } catch (error) {
      resolve({ ok: false, error: (error as Error).message })
      return
    }
    // Exactly one of these two events fires. The 'error' listener also keeps a late exit-path error
    // from becoming an uncaught exception after we resolved successfully.
    child.once('error', (error) => resolve({ ok: false, error: error.message }))
    child.once('spawn', () => {
      child.unref()
      resolve({ ok: true })
    })
  })
}
