/**
 * Recovery-code unlock factor.
 *
 * The code is 32 random bytes rendered as 52 Crockford base32 symbols in groups of four (for
 * example `7Q2M-...`), shown once at setup and meant to be stored offline. Being 256-bit random
 * input, the code does not need a slow KDF: KEK = HKDF-SHA256(code, per-vault random salt,
 * info="rytenbench/vault/v1/recovery"), and that KEK wraps the same master key that the passphrase
 * slot protects. A per-vault salt is kept anyway so two vaults created from the same (impossible in
 * practice) code still derive different KEKs, and the `info` string separates the recovery key from
 * every other key derived from the master key.
 */
import { hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import {
  MASTER_KEY_BYTES,
  RECOVERY_CODE_BYTES,
  decodeBase64,
  decodeRecoveryCode,
  encodeRecoveryCode,
  formatRecoveryCode
} from './encoding.ts'
import { VaultError } from './errors.ts'
import type {
  CreatedKeySlot,
  KeyProvider,
  RecoveryCodeUnlockFactor,
  UnlockFactor
} from './key-provider.ts'
import { unwrapMasterKey, wrapMasterKey, type VaultKeySlot } from './vault-file.ts'

/** HKDF `info` value stored in the recovery slot; identifies what the code is used for. */
export const RECOVERY_KDF_INFO = 'rytenbench/vault/v1/recovery'
const SALT_BYTES = 16

function deriveKek(codeBytes: Buffer, salt: Buffer, info: string): Buffer {
  const derived = hkdfSync('sha256', codeBytes, salt, Buffer.from(info, 'utf8'), MASTER_KEY_BYTES)
  return Buffer.from(derived)
}

export class RecoveryCodeKeyProvider implements KeyProvider {
  readonly kind = 'recovery-code'

  supports(factor: UnlockFactor): factor is RecoveryCodeUnlockFactor {
    return (
      factor !== null &&
      typeof factor === 'object' &&
      factor.kind === 'recovery-code' &&
      typeof factor.code === 'string'
    )
  }

  /**
   * Creates the recovery slot. With `factor === null` a new 32-byte code is generated and returned
   * as the one-time secret; with a factor the caller's existing code wraps the same master key
   * (used when restoring a vault from a code).
   */
  async createSlot(masterKey: Buffer, factor: UnlockFactor | null): Promise<CreatedKeySlot> {
    let generated = false
    let codeBytes: Buffer
    if (factor === null) {
      generated = true
      codeBytes = randomBytes(RECOVERY_CODE_BYTES)
    } else if (factor.kind === 'recovery-code') {
      codeBytes = decodeRecoveryCode(factor.code)
    } else {
      throw new VaultError(
        'invalid-argument',
        'The recovery-code key provider requires a recovery code'
      )
    }
    const salt = randomBytes(SALT_BYTES)
    const kek = deriveKek(codeBytes, salt, RECOVERY_KDF_INFO)
    try {
      const slot = wrapMasterKey(masterKey, kek, {
        id: randomUUID(),
        kind: this.kind,
        kdf: {
          name: 'hkdf-sha256',
          salt: salt.toString('base64'),
          info: RECOVERY_KDF_INFO,
          keyLength: MASTER_KEY_BYTES
        }
      })
      return {
        slot,
        revealedSecret: generated ? formatRecoveryCode(encodeRecoveryCode(codeBytes)) : null
      }
    } finally {
      codeBytes.fill(0)
      kek.fill(0)
    }
  }

  async unwrap(slot: VaultKeySlot, factor: UnlockFactor): Promise<Buffer> {
    if (!this.supports(factor)) {
      throw new VaultError('invalid-argument', 'The recovery-code key provider requires a code')
    }
    if (slot.kind !== this.kind) {
      throw new VaultError(
        'invalid-argument',
        'The recovery-code key provider received another slot kind'
      )
    }
    const kdf = slot.kdf
    if (kdf.name !== 'hkdf-sha256') {
      throw new VaultError('invalid-vault', 'A recovery slot must use the hkdf-sha256 KDF')
    }
    if (kdf.info !== RECOVERY_KDF_INFO) {
      throw new VaultError('invalid-vault', 'A recovery slot has an unexpected HKDF info string')
    }
    const salt = decodeBase64(kdf.salt, 'vault.json recovery slot kdf.salt')
    let codeBytes: Buffer
    try {
      codeBytes = decodeRecoveryCode(factor.code)
    } catch {
      // A mistyped code must be indistinguishable from a wrong passphrase; the decoder's message
      // (length/symbol) is diagnostic only and the user is shown the generic unlock error.
      throw new VaultError(
        'invalid-factor',
        'Unlock failed: the unlock factor does not match this vault'
      )
    }
    const kek = deriveKek(codeBytes, salt, kdf.info)
    try {
      return unwrapMasterKey(slot, kek)
    } finally {
      codeBytes.fill(0)
      kek.fill(0)
    }
  }
}
