/**
 * The encryption seam between the backup store and the vault.
 *
 * `BackupManager` never holds key material: it receives an `EncryptionPort` whose `seal`/`open`
 * methods are synchronous AEAD operations over a vault payload envelope. The composition root
 * injects the one unlocked `VaultService` of the profile through `createVaultEncryption`; tests can
 * implement the same tiny interface with a fake.
 *
 * The port deliberately exposes `isUnlocked()` so the manager can fail with the explicit
 * `vault-locked` backup error *before* touching the filesystem, instead of surfacing a generic
 * decryption error.
 */
import { isVaultError } from '../vault/errors.ts'
import type { VaultService } from '../vault/service.ts'
import { BackupError, describeError } from './errors.ts'

/** Synchronous AEAD operations the backup store needs from the unlocked vault. */
export interface EncryptionPort {
  /** True while the key material is available. */
  isUnlocked(): boolean
  /** Encrypts `plaintext` and authenticates `aad`; returns a `v1.<nonce>.<ciphertext>` envelope. */
  seal(plaintext: Uint8Array, aad: string): string
  /** Decrypts and authenticates an envelope produced by `seal`; throws when it does not verify. */
  open(envelope: string, aad: string): Uint8Array
}

function lockedError(operation: string): BackupError {
  return new BackupError(
    'vault-locked',
    `The vault is locked; unlock it before trying to ${operation}`
  )
}

/**
 * Wraps one `VaultService` as an `EncryptionPort`. The returned port is bound to the service's live
 * state: locking the service makes every subsequent `seal`/`open` fail with `vault-locked`, and
 * unlocking it again makes the same port usable without rebuilding the backup manager.
 */
export function createVaultEncryption(vault: VaultService): EncryptionPort {
  if (
    !vault ||
    typeof vault.sealPayload !== 'function' ||
    typeof vault.openPayload !== 'function'
  ) {
    throw new BackupError('invalid-argument', 'createVaultEncryption requires a VaultService')
  }
  return {
    isUnlocked(): boolean {
      return vault.status.state === 'unlocked'
    },
    seal(plaintext: Uint8Array, aad: string): string {
      if (vault.status.state !== 'unlocked') throw lockedError('create a backup')
      try {
        return vault.sealPayload(plaintext, aad)
      } catch (error) {
        if (isVaultError(error) && error.code === 'locked') throw lockedError('create a backup')
        throw new BackupError('io-error', `Failed to encrypt backup data: ${describeError(error)}`)
      }
    },
    open(envelope: string, aad: string): Uint8Array {
      if (vault.status.state !== 'unlocked') throw lockedError('read a backup')
      try {
        return vault.openPayload(envelope, aad)
      } catch (error) {
        if (isVaultError(error) && error.code === 'locked') throw lockedError('read a backup')
        throw error
      }
    }
  }
}
