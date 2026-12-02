/**
 * VaultService — the facade the main process uses for encryption at rest and on the wire.
 *
 * It owns exactly one piece of secret state: the 32-byte master key while the vault is unlocked.
 * `lock()` overwrites it, and no key material is ever written in clear, logged or exposed through
 * `status`. All storage paths are injected, so this module has no Electron/UI imports and can be
 * unit-tested with a temporary directory.
 *
 * Lifecycle:
 * ```
 * initialize(passphrase) ──► unlocked (returns the one-time recovery code)
 * lock()                 ──► locked
 * unlock(passphrase | recovery-code) ──► unlocked
 * ```
 *
 * Key providers are dependency-injected (`VaultServiceOptions.providers`). The defaults are the
 * passphrase and recovery-code providers; a WebAuthn PRF provider can be added later by passing a
 * provider that writes a new slot kind, without changing vault.json's format.
 */
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { writeFileAtomic } from './atomic-file.ts'
import {
  DEFAULT_CHUNK_SIZE,
  MAX_CHUNK_SIZE,
  MIN_CHUNK_SIZE,
  openProfile as openProfileContainer,
  sealProfile as sealProfileContainer,
  type OpenContainerResult,
  type SealContainerOptions,
  type SealContainerResult
} from './container.ts'
import { MASTER_KEY_BYTES } from './encoding.ts'
import { openPayload as openEnvelope, sealPayload as sealEnvelope } from './envelope.ts'
import { VaultError, describeError, isVaultError } from './errors.ts'
import { passphraseFactor, type KeyProvider, type UnlockFactor } from './key-provider.ts'
import { PassphraseKeyProvider } from './passphrase-key-provider.ts'
import { RecoveryCodeKeyProvider } from './recovery-code-key-provider.ts'
import {
  parseVaultFile,
  serializeVaultFile,
  VAULT_FORMAT,
  VAULT_FORMAT_VERSION,
  type VaultFile,
  type VaultKeySlot
} from './vault-file.ts'

/** File name of the vault metadata inside the profile directory. */
export const VAULT_FILE_NAME = 'vault.json'
/** Upper bound for vault.json; the real file is a few KiB. */
const MAX_VAULT_FILE_BYTES = 1024 * 1024

export type VaultState = 'uninitialized' | 'locked' | 'unlocked'

/** Read-only vault state for the UI. Contains no key material. */
export interface VaultStatus {
  readonly state: VaultState
  readonly initialized: boolean
  /** Format version of the on-disk vault; `null` until the vault file has been read. */
  readonly version: number | null
  /** Slot kinds currently enrolled; empty until the vault file has been read. */
  readonly slotKinds: readonly string[]
}

export interface VaultServiceOptions {
  /** Profile directory that stores vault.json. Created by `initialize`. */
  vaultDir: string
  /** Unlock-factor providers; defaults to passphrase + recovery code. */
  providers?: readonly KeyProvider[]
  /** Plaintext bytes per profile-container chunk; defaults to 256 KiB. */
  chunkSize?: number
  /** Clock used for `createdAt`; injectable for tests. */
  now?: () => number
}

export interface InitializeResult {
  /**
   * One-time recovery code the user must store offline. `null` only when a custom provider list
   * does not generate one (the default list always does).
   */
  readonly recoveryCode: string | null
}

export class VaultService {
  readonly vaultDir: string
  readonly vaultFilePath: string
  private readonly providers: KeyProvider[]
  private readonly chunkSize: number
  private readonly now: () => number
  private masterKey: Buffer | null = null
  private vault: VaultFile | null = null
  private initialized: boolean

  constructor(options: VaultServiceOptions | string) {
    const settings: VaultServiceOptions =
      typeof options === 'string' ? { vaultDir: options } : options
    if (!settings || typeof settings.vaultDir !== 'string' || settings.vaultDir.length === 0) {
      throw new VaultError('invalid-argument', 'VaultService requires a vault directory')
    }
    this.vaultDir = resolve(settings.vaultDir)
    this.vaultFilePath = join(this.vaultDir, VAULT_FILE_NAME)
    this.providers = settings.providers
      ? [...settings.providers]
      : [new PassphraseKeyProvider(), new RecoveryCodeKeyProvider()]
    this.chunkSize = settings.chunkSize ?? DEFAULT_CHUNK_SIZE
    if (
      !Number.isInteger(this.chunkSize) ||
      this.chunkSize < MIN_CHUNK_SIZE ||
      this.chunkSize > MAX_CHUNK_SIZE
    ) {
      throw new VaultError(
        'invalid-argument',
        `Chunk size must be an integer between ${MIN_CHUNK_SIZE} and ${MAX_CHUNK_SIZE} bytes`
      )
    }
    this.now = settings.now ?? Date.now
    this.initialized = existsSync(this.vaultFilePath)
  }

  /** Current state; safe to call synchronously from IPC status handlers. */
  get status(): VaultStatus {
    const initialized = this.initialized || existsSync(this.vaultFilePath)
    const state: VaultState = this.masterKey ? 'unlocked' : initialized ? 'locked' : 'uninitialized'
    return {
      state,
      initialized,
      version: this.vault?.version ?? null,
      slotKinds: this.vault ? this.vault.slots.map((slot) => slot.kind) : []
    }
  }

  /**
   * Creates a new vault: generates a random master key, wraps it for every configured provider
   * (passphrase slot + recovery-code slot), validates the serialised file and writes it atomically.
   * The vault is left unlocked. Exactly one provider may reveal a one-time secret.
   */
  async initialize(passphrase: string): Promise<InitializeResult> {
    if (typeof passphrase !== 'string' || passphrase.length === 0) {
      throw new VaultError('invalid-argument', 'A non-empty passphrase is required')
    }
    if (this.initialized || existsSync(this.vaultFilePath)) {
      throw new VaultError(
        'already-initialized',
        'A vault already exists in this profile directory'
      )
    }
    const factor = passphraseFactor(passphrase)
    const masterKey = randomBytes(MASTER_KEY_BYTES)
    try {
      const slots: VaultKeySlot[] = []
      let recoveryCode: string | null = null
      for (const provider of this.providers) {
        const providerFactor = provider.supports(factor) ? factor : null
        const created = await provider.createSlot(masterKey, providerFactor)
        if (created.revealedSecret !== null) {
          if (recoveryCode !== null) {
            throw new VaultError(
              'invalid-argument',
              'Only one key provider may generate a one-time secret during initialization'
            )
          }
          recoveryCode = created.revealedSecret
        }
        slots.push(created.slot)
      }
      const kinds = new Set(slots.map((slot) => slot.kind))
      if (!kinds.has('passphrase') || !kinds.has('recovery-code')) {
        throw new VaultError(
          'invalid-argument',
          'Vault initialization requires a passphrase provider and a recovery-code provider'
        )
      }
      const vault: VaultFile = {
        format: VAULT_FORMAT,
        version: VAULT_FORMAT_VERSION,
        createdAt: new Date(this.now()).toISOString(),
        slots
      }
      const text = serializeVaultFile(vault)
      // Round-trip through the reader before writing: a bug in a provider must not create a vault
      // that the same build cannot unlock.
      parseVaultFile(text)
      await mkdir(this.vaultDir, { recursive: true, mode: 0o700 })
      await writeFileAtomic(this.vaultFilePath, text)
      this.masterKey = masterKey
      this.vault = vault
      this.initialized = true
      return { recoveryCode }
    } catch (error) {
      masterKey.fill(0)
      if (isVaultError(error)) throw error
      throw new VaultError('io-error', `Failed to initialize the vault: ${describeError(error)}`)
    }
  }

  /**
   * Unlocks the vault with a passphrase or recovery code. A wrong factor fails with the generic
   * `invalid-factor` error (indistinguishable between the two factors) and leaves the vault locked.
   * Calling it while already unlocked is a no-op.
   */
  async unlock(factor: UnlockFactor): Promise<void> {
    if (!factor || typeof factor !== 'object') {
      throw new VaultError('invalid-argument', 'An unlock factor is required')
    }
    if (this.masterKey) return
    const providers = this.providers.filter((provider) => provider.supports(factor))
    if (providers.length === 0) {
      throw new VaultError('invalid-argument', 'Unsupported unlock factor kind')
    }
    const vault = await this.readVault()
    for (const provider of providers) {
      const slots = vault.slots.filter((slot) => slot.kind === provider.kind)
      if (slots.length === 0) {
        throw new VaultError('missing-slot', `This vault has no "${provider.kind}" key slot`)
      }
      for (const slot of slots) {
        let masterKey: Buffer
        try {
          masterKey = await provider.unwrap(slot, factor)
        } catch {
          // A failed attempt must not distinguish "wrong factor" from "tampered slot"; try the next
          // slot of the same kind (a future rotation may keep more than one passphrase slot).
          continue
        }
        if (!Buffer.isBuffer(masterKey) || masterKey.length !== MASTER_KEY_BYTES) {
          if (Buffer.isBuffer(masterKey)) masterKey.fill(0)
          continue
        }
        this.masterKey = masterKey
        this.vault = vault
        this.initialized = true
        return
      }
    }
    throw new VaultError(
      'invalid-factor',
      'Unlock failed: the unlock factor does not match this vault'
    )
  }

  /** Overwrites the in-memory master key. Idempotent. */
  lock(): void {
    if (this.masterKey) {
      this.masterKey.fill(0)
      this.masterKey = null
    }
  }

  /** Encrypts a payload with the unlocked master key. Returns the `v1....` envelope string. */
  sealPayload(plaintext: string | Uint8Array, aad: string): string {
    return sealEnvelope(this.requireMasterKey(), plaintext, aad)
  }

  /** Decrypts and authenticates a payload envelope. */
  openPayload(envelope: string, aad: string): Buffer {
    return openEnvelope(this.requireMasterKey(), envelope, aad)
  }

  /**
   * Seals a directory tree into one authenticated container. The destination defaults to
   * `vault-data.bin` next to the sealed directory; sealing is atomic and leaves a previous
   * container untouched on failure.
   */
  async sealProfile(
    sourceDir: string,
    options: SealContainerOptions = {}
  ): Promise<SealContainerResult> {
    const masterKey = this.requireMasterKey()
    return sealProfileContainer(sourceDir, masterKey, {
      containerPath: options.containerPath,
      chunkSize: options.chunkSize ?? this.chunkSize,
      onProgress: options.onProgress
    })
  }

  /**
   * Opens a sealed container into `targetDir` (which must be missing or empty). Extraction is
   * staged and atomically moved into place only after the whole container authenticated.
   */
  async openProfile(containerPath: string, targetDir: string): Promise<OpenContainerResult> {
    return openProfileContainer(containerPath, targetDir, this.requireMasterKey())
  }

  private requireMasterKey(): Buffer {
    if (!this.masterKey) {
      throw new VaultError('locked', 'The vault is locked; unlock it before using keys')
    }
    return this.masterKey
  }

  private async readVault(): Promise<VaultFile> {
    let raw: Buffer
    try {
      raw = await readFile(this.vaultFilePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new VaultError('not-initialized', 'No vault exists in this profile directory')
      }
      throw new VaultError('io-error', `Cannot read ${this.vaultFilePath}: ${describeError(error)}`)
    }
    if (raw.length > MAX_VAULT_FILE_BYTES) {
      throw new VaultError('invalid-vault', 'vault.json is larger than the supported limit')
    }
    return parseVaultFile(raw.toString('utf8'))
  }
}
