/**
 * Passphrase unlock factor.
 *
 * KEK = scrypt(NFKC(passphrase), per-vault random salt, N, r, p) with the parameters below; the
 * resulting 32-byte KEK wraps the vault master key with AES-256-GCM. scrypt is used instead of
 * Argon2id because the design RFC forbids new native dependencies and Node ships scrypt in
 * `node:crypto`.
 *
 * Parameters: N = 2^17, r = 8, p = 1 → 128 MiB of memory per attempt, measured at roughly
 * 300 ms on the reference machine. This follows the OWASP scrypt recommendation for interactive
 * logins (N=2^17, r=8, p=1) and is deliberately stronger than the 6-digit lock-code hash elsewhere
 * in the app, because the passphrase protects the whole profile.
 *
 * The parameters are stored per slot in vault.json; ageing out an old parameter set therefore
 * requires only writing a new slot, not a format change.
 */
import { randomBytes, randomUUID, scrypt as scryptCallback } from 'node:crypto'
import { MASTER_KEY_BYTES, decodeBase64 } from './encoding.ts'
import { VaultError } from './errors.ts'
import type {
  CreatedKeySlot,
  KeyProvider,
  PassphraseUnlockFactor,
  UnlockFactor
} from './key-provider.ts'
import { unwrapMasterKey, wrapMasterKey, type VaultKeySlot } from './vault-file.ts'

/** Documented scrypt cost parameters written into every passphrase slot. */
export const PASSPHRASE_SCRYPT_N = 131_072
export const PASSPHRASE_SCRYPT_R = 8
export const PASSPHRASE_SCRYPT_P = 1

const SALT_BYTES = 16
/** 128 * N * r is the theoretical scrypt memory need; leave a 2x margin for the implementation. */
const SCRYPT_MAX_MEMORY = 128 * PASSPHRASE_SCRYPT_N * PASSPHRASE_SCRYPT_R * 2

interface ScryptCost {
  n: number
  r: number
  p: number
}

function deriveKek(passphrase: string, salt: Buffer, cost: ScryptCost): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(
      passphrase.normalize('NFKC'),
      salt,
      MASTER_KEY_BYTES,
      {
        N: cost.n,
        r: cost.r,
        p: cost.p,
        maxmem: Math.max(SCRYPT_MAX_MEMORY, 128 * cost.n * cost.r * 2)
      },
      (error, derived) => {
        if (error) reject(error)
        else resolve(derived)
      }
    )
  })
}

export class PassphraseKeyProvider implements KeyProvider {
  readonly kind = 'passphrase'

  supports(factor: UnlockFactor): factor is PassphraseUnlockFactor {
    return (
      factor !== null &&
      typeof factor === 'object' &&
      factor.kind === 'passphrase' &&
      typeof factor.passphrase === 'string' &&
      factor.passphrase.length > 0
    )
  }

  async createSlot(masterKey: Buffer, factor: UnlockFactor | null): Promise<CreatedKeySlot> {
    if (factor === null || !this.supports(factor)) {
      throw new VaultError(
        'invalid-argument',
        'The passphrase key provider requires a passphrase unlock factor'
      )
    }
    const salt = randomBytes(SALT_BYTES)
    const kek = await deriveKek(factor.passphrase, salt, {
      n: PASSPHRASE_SCRYPT_N,
      r: PASSPHRASE_SCRYPT_R,
      p: PASSPHRASE_SCRYPT_P
    })
    try {
      const slot = wrapMasterKey(masterKey, kek, {
        id: randomUUID(),
        kind: this.kind,
        kdf: {
          name: 'scrypt',
          salt: salt.toString('base64'),
          n: PASSPHRASE_SCRYPT_N,
          r: PASSPHRASE_SCRYPT_R,
          p: PASSPHRASE_SCRYPT_P,
          keyLength: MASTER_KEY_BYTES
        }
      })
      return { slot, revealedSecret: null }
    } finally {
      kek.fill(0)
    }
  }

  async unwrap(slot: VaultKeySlot, factor: UnlockFactor): Promise<Buffer> {
    if (!this.supports(factor)) {
      throw new VaultError('invalid-argument', 'The passphrase key provider requires a passphrase')
    }
    if (slot.kind !== this.kind) {
      throw new VaultError(
        'invalid-argument',
        'The passphrase key provider received another slot kind'
      )
    }
    const kdf = slot.kdf
    if (kdf.name !== 'scrypt') {
      throw new VaultError('invalid-vault', 'A passphrase slot must use the scrypt KDF')
    }
    const salt = decodeBase64(kdf.salt, 'vault.json passphrase slot kdf.salt')
    const kek = await deriveKek(factor.passphrase, salt, { n: kdf.n, r: kdf.r, p: kdf.p })
    try {
      return unwrapMasterKey(slot, kek)
    } finally {
      kek.fill(0)
    }
  }
}
