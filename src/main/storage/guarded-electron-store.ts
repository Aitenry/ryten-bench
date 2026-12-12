/**
 * Crash-proof construction of module-load `electron-store` instances (PKG-01).
 *
 * Several stores are created while the main bundle is still evaluating (`plugins/store.ts`,
 * `crypto/provider-key.ts`). `electron-store` parses the JSON file in its constructor, so a
 * malformed optional state file used to abort the whole main-process module graph: no window, no
 * log, no in-app recovery. `createGuardedStore` runs the Electron-free pre-flight guard
 * (`store-file-guard.ts`) first — invalid JSON is archived as `<name>.invalid-<timestamp>.json` and
 * the store starts from defaults — and keeps `clearInvalidConfig` as a second line of defence for
 * a file that is re-created corrupt between the pre-flight check and the store's own read.
 *
 * Use this for stores whose construction is part of module evaluation; a store created lazily
 * after initialization can rely on the normal error paths instead.
 */
import { app } from 'electron'
import _Store from 'electron-store'
import type ElectronStore from 'electron-store'
import logger from 'electron-log'
import { guardStoreFile } from './store-file-guard.ts'

/** Same interop dance as the rest of the main process (electron-store's ESM default export). */
const Store = _Store['default'] || _Store

/** A guarded store instance (structurally the electron-store instance it wraps). */
export type GuardedStore<T extends Record<string, unknown>> = ElectronStore<T>

export interface CreateGuardedStoreOptions {
  /** File name without extension (electron-store `name`): reads/writes `<userData>/<name>.json`. */
  name: string
  /**
   * Directory override. Production omits it and uses Electron's `userData`; tests pass a temporary
   * directory to exercise the real module-level stores.
   */
  userDataDir?: string
}

/**
 * Creates an `electron-store` whose file is guaranteed not to throw the bundle load on invalid JSON.
 *
 * The returned instance is the real electron-store: callers keep `get` / `set` / `onDidAnyChange`
 * and the on-disk format is unchanged.
 */
export function createGuardedStore<T extends Record<string, unknown>>(
  options: CreateGuardedStoreOptions
): GuardedStore<T> {
  const userDataDir = options.userDataDir ?? app.getPath('userData')
  const guard = guardStoreFile(userDataDir, options.name, { logger })
  if (guard.quarantined) {
    logger.warn(`[Storage] ${options.name}.json was invalid; defaults are used for this launch`)
  }
  // `cwd` pins the file next to the pre-flight inspection (electron-store defaults to userData
  // anyway, but passing it explicitly keeps both halves on the same directory) and
  // `clearInvalidConfig` keeps a racing corrupt write from throwing during module evaluation.
  return new Store<T>({
    name: options.name,
    cwd: userDataDir,
    clearInvalidConfig: true
  }) as GuardedStore<T>
}
