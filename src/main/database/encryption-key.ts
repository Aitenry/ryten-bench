/**
 * In-memory database snapshot key.
 *
 * The database is encrypted at rest with a **dedicated subkey** derived once from the vault master
 * key (`HKDF-SHA256(masterKey, info="rytenbench/vault/v1/pglite-snapshot")`). Keeping it here,
 * separate from `VaultService`, is what lets the lock screen drop the vault master key while the
 * open in-memory database keeps taking encrypted snapshots: sync/backup payloads pause as before,
 * AI turns and scheduled jobs keep reading and writing the database.
 *
 * Lifecycle:
 * - installed after a successful vault initialize/unlock (the only moments the master key exists);
 * - retained while the vault is locked and across lock/unlock cycles;
 * - wiped when the app quits (after the database has taken its final snapshot) or when the profile
 *   is torn down.
 *
 * This module is Electron-free so the database store and migration can be unit-tested with plain
 * Node. The key is never logged, never persisted and never crosses the IPC boundary.
 */
import { MASTER_KEY_BYTES } from '../data-platform/vault/encoding.ts'
import { VaultError } from '../data-platform/vault/errors.ts'

/** HKDF info of the database snapshot subkey; changing it invalidates every existing snapshot. */
export const DATABASE_KEY_INFO = 'rytenbench/vault/v1/pglite-snapshot'

/**
 * The key operations this module needs. `VaultService` satisfies this structurally; the narrower
 * shape keeps Electron/composition details out and makes the holder testable.
 */
export interface DatabaseKeySource {
  readonly status: { readonly state: 'uninitialized' | 'locked' | 'unlocked' }
  deriveSubkey(info: string): Buffer
}

let databaseKey: Buffer | null = null

/**
 * Derives and installs the database snapshot key from an unlocked vault.
 *
 * Idempotent while a key is already installed: re-deriving would replace the buffer the open
 * encrypted database is using, and re-locking/unlocking must not disturb a running database. The
 * previously installed key is wiped only when it is genuinely replaced (which only happens after a
 * teardown, where no encrypted instance is alive any more).
 *
 * @returns `true` when a key is installed, `false` when the vault is not unlocked.
 */
export function installDatabaseEncryptionKey(source: DatabaseKeySource): boolean {
  if (!source || typeof source.deriveSubkey !== 'function') {
    throw new TypeError('installDatabaseEncryptionKey requires a vault key source')
  }
  if (source.status.state !== 'unlocked') return databaseKey !== null
  if (databaseKey !== null) return true
  const derived = source.deriveSubkey(DATABASE_KEY_INFO)
  if (!Buffer.isBuffer(derived) || derived.length !== MASTER_KEY_BYTES) {
    if (Buffer.isBuffer(derived)) derived.fill(0)
    throw new VaultError(
      'invalid-argument',
      `The database snapshot key must be a ${MASTER_KEY_BYTES}-byte Buffer`
    )
  }
  databaseKey = derived
  return true
}

/** The installed database snapshot key, or `null` when the encrypted store is not available. */
export function getDatabaseEncryptionKey(): Buffer | null {
  return databaseKey
}

/** True while a database snapshot key is installed (encrypted storage is the active layout). */
export function hasDatabaseEncryptionKey(): boolean {
  return databaseKey !== null
}

/**
 * Wipes the in-memory database snapshot key.
 *
 * Only call this after the encrypted database has been closed: an open `EncryptedPGlite` holds its
 * own copy of the key, but a keyed operation already in flight must not race the wipe.
 */
export function clearDatabaseEncryptionKey(): void {
  if (databaseKey) {
    databaseKey.fill(0)
    databaseKey = null
  }
}
