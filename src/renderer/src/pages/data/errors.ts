/**
 * Translation keys of the Data Platform failure codes.
 *
 * The preload surface resolves to `{ ok: false, code, message }` instead of throwing. Known codes
 * get translated copy here; an unknown code falls back to the English `message` produced by the
 * main process (the caller decides which one to render).
 */
import type { DataPlatformErrorCode, DataPlatformFailure } from '@shared/data-platform/api'

/**
 * Every stable code of the IPC union. Typed as a total `Record`, so adding a code to the shared
 * union without a translation is a compile error.
 */
const KNOWN_ERROR_KEYS: Record<DataPlatformErrorCode, string> = {
  'invalid-argument': 'data.errors.invalidArgument',
  'vault-locked': 'data.errors.vaultLocked',
  'vault-uninitialized': 'data.errors.vaultUninitialized',
  'key-mismatch': 'data.errors.keyMismatch',
  'vault-already-initialized': 'data.errors.vaultAlreadyInitialized',
  'invalid-factor': 'data.errors.invalidFactor',
  'vault-missing-slot': 'data.errors.vaultMissingSlot',
  'vault-invalid': 'data.errors.vaultInvalid',
  'backup-not-found': 'data.errors.backupNotFound',
  'backup-invalid': 'data.errors.backupInvalid',
  'backup-pinned': 'data.errors.backupPinned',
  'unsupported-dataset': 'data.errors.unsupportedDataset',
  'entity-not-found': 'data.errors.entityNotFound',
  'not-found': 'data.errors.notFound',
  unsupported: 'data.errors.unsupported',
  unauthorized: 'data.errors.unauthorized',
  network: 'data.errors.network',
  'unsafe-path': 'data.errors.unsafePath',
  'io-error': 'data.errors.ioError',
  internal: 'data.errors.internal'
}

/** i18n key for a failure code, or `null` when the code has no translation (render `message`). */
export function errorMessageKey(code: string): string | null {
  return (KNOWN_ERROR_KEYS as Record<string, string>)[code] ?? null
}

/**
 * Normalise an exception thrown by `window.api` (a missing channel, a renderer bug) to the same
 * failure shape the IPC contract uses, so action handlers render it through one alert.
 */
export function failureFromError(error: unknown): DataPlatformFailure {
  return {
    ok: false,
    code: 'internal',
    message: error instanceof Error ? error.message : String(error)
  }
}
