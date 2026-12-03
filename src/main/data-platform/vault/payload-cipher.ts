/**
 * `PayloadCipher` bound to the profile's `VaultService`.
 *
 * This is the production implementation of the payload cipher port: every sync payload is sealed
 * and opened with the unlocked vault master key through the purpose-specific envelope key
 * (`vault/envelope.ts`), and the transport's AAD binds dataset + entity id + op (`payload-aad.ts`).
 *
 * Error mapping (this is the documented scheduler interaction):
 * - a locked or uninitialized vault becomes `CloudTransportError('vault-locked')`. That is a
 *   **pause**, not a failure: the sync scheduler does not grow its retry backoff on this code and
 *   resumes on the normal cadence once the user unlocks the vault;
 * - any other vault error (a malformed envelope, failed AEAD authentication, a mismatched key)
 *   becomes a non-retryable `CloudTransportError('server')`: tampered or foreign ciphertext must
 *   never be applied.
 *
 * The cipher wraps a live `VaultService`, so locking and unlocking the same service switches this
 * port between "pause" and "normal sync" without rebuilding the sync loop.
 */
import { CloudTransportError } from '../ports/cloud.ts'
import type { PayloadCipher } from '../ports/payload-cipher.ts'
import { describeError, isVaultError } from './errors.ts'
import { sealedEnvelopeLength } from './envelope.ts'
import type { VaultService } from './service.ts'

function lockedError(): CloudTransportError {
  return new CloudTransportError(
    'vault-locked',
    'The vault is locked; unlock it before syncing payloads'
  )
}

export class VaultPayloadCipher implements PayloadCipher {
  private readonly vault: VaultService

  constructor(vault: VaultService) {
    if (
      !vault ||
      typeof vault.sealPayload !== 'function' ||
      typeof vault.openPayload !== 'function'
    ) {
      throw new TypeError('VaultPayloadCipher requires a VaultService')
    }
    this.vault = vault
  }

  seal(plaintext: string, aad: string): string {
    this.requireUnlocked()
    try {
      return this.vault.sealPayload(plaintext, aad)
    } catch (error) {
      if (isVaultError(error) && error.code === 'locked') throw lockedError()
      throw new CloudTransportError(
        'server',
        `Failed to encrypt a sync payload: ${describeError(error)}`
      )
    }
  }

  open(envelope: string, aad: string): string {
    this.requireUnlocked()
    try {
      return this.vault.openPayload(envelope, aad).toString('utf8')
    } catch (error) {
      if (isVaultError(error) && error.code === 'locked') throw lockedError()
      throw new CloudTransportError(
        'server',
        `Failed to decrypt a sync payload: ${describeError(error)}`
      )
    }
  }

  /**
   * Exact envelope length for a plaintext of this size, computed without sealing.
   *
   * The AEAD envelope is a header plus base64url of (nonce, ciphertext, tag); the length depends only
   * on the plaintext size, so the transport can budget a change before deciding to send it.
   */
  sealedBytes(plaintext: string): number {
    this.requireUnlocked()
    return sealedEnvelopeLength(Buffer.byteLength(plaintext, 'utf8'))
  }

  /** Fails before touching the envelope so a locked vault always maps to the pause code. */
  private requireUnlocked(): void {
    if (this.vault.status.state !== 'unlocked') throw lockedError()
  }
}
