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
 * adoptMasterKey(mk, newPassphrase) ──► unlocked (creates the vault from an escrowed MK)
 * addPrfSlot({ credentialId, prfOutput }) ──► enrolls a WebAuthn PRF factor (vault stays unlocked)
 * lock()                 ──► locked
 * unlock(passphrase | recovery-code | webauthn-prf) ──► unlocked
 * ```
 *
 * `adoptMasterKey` is the account-restore path: a second machine fetches the escrowed master key
 * (`vault/key-escrow.ts`), opens it with the account password and creates a normal local vault over
 * the very same MK, so payloads already encrypted on the account decrypt without re-encryption.
 *
 * Key providers are dependency-injected (`VaultServiceOptions.providers`). The defaults are the
 * passphrase, recovery-code and WebAuthn PRF providers. PRF is the one factor that cannot be
 * enrolled during `initialize` (it needs a real platform-authenticator assertion from the
 * renderer), so its provider declares `enrollsAtInitialization = false` and its slot is appended by
 * `addPrfSlot` without changing vault.json's format.
 */
import { hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { writeFileAtomic } from './atomic-file.ts'
import {
  DEFAULT_CHUNK_SIZE,
  MAX_CHUNK_SIZE,
  MIN_CHUNK_SIZE,
  openProfile as openProfileContainer,
  sealProfile as sealProfileContainer,
  verifyProfile as verifyProfileContainer,
  type OpenContainerResult,
  type SealContainerOptions,
  type SealContainerResult,
  type VerifyContainerResult
} from './container.ts'
import { keyIdOf, type DeviceKeyStore } from './device-key.ts'
import { MASTER_KEY_BYTES } from './encoding.ts'
import {
  openPayload as openEnvelope,
  openPayloadBytes as openEnvelopeBytes,
  sealPayload as sealEnvelope,
  sealPayloadBytes as sealEnvelopeBytes
} from './envelope.ts'
import { VaultError, describeError, isVaultError } from './errors.ts'
import {
  passphraseFactor,
  type KeyProvider,
  type PassphraseUnlockFactor,
  type PrfUnlockFactor,
  type UnlockFactor
} from './key-provider.ts'
import { PassphraseKeyProvider } from './passphrase-key-provider.ts'
import { PrfKeyProvider } from './prf-key-provider.ts'
import { RecoveryCodeKeyProvider } from './recovery-code-key-provider.ts'
import {
  PRF_SLOT_KIND,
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

/** Read-only WebAuthn PRF state for the UI. Contains no key material. */
export interface VaultPrfStatus {
  /**
   * Always `false`: whether the platform authenticator can produce PRF output is a renderer
   * capability (`PublicKeyCredential.getClientCapabilities()` plus a real assertion), so the
   * renderer combines this flag with its own probe. The main process never claims capability.
   */
  readonly available: boolean
  /** True when the vault file has at least one `webauthn-prf` key slot. */
  readonly enrolled: boolean
  /** Credential id of the first enrolled PRF slot (public), or `null` when none is enrolled. */
  readonly credentialId: string | null
}

/** Read-only vault state for the UI. Contains no key material. */
export interface VaultStatus {
  readonly state: VaultState
  readonly initialized: boolean
  /** Format version of the on-disk vault; `null` until the vault file has been read. */
  readonly version: number | null
  /** Slot kinds currently enrolled; empty until the vault file has been read. */
  readonly slotKinds: readonly string[]
  /** WebAuthn PRF enrollment state; readable while locked (it is public vault metadata). */
  readonly prf: VaultPrfStatus
}

/**
 * Reduces a parsed vault to the PRF status the UI needs. Only the public credential id leaves this
 * function: the wrapped master key and the HKDF salt never become part of `VaultStatus`.
 */
function prfStatusOf(vault: VaultFile | null): VaultPrfStatus {
  if (!vault) return { available: false, enrolled: false, credentialId: null }
  const slot = vault.slots.find((candidate) => candidate.kind === PRF_SLOT_KIND)
  const credentialId = slot?.['credentialId']
  return {
    available: false,
    enrolled: slot !== undefined,
    credentialId: typeof credentialId === 'string' && credentialId.length > 0 ? credentialId : null
  }
}

export interface VaultServiceOptions {
  /** Profile directory that stores vault.json. Created by `initialize`. */
  vaultDir: string
  /** Unlock-factor providers; defaults to passphrase + recovery code + WebAuthn PRF. */
  providers?: readonly KeyProvider[]
  /** Plaintext bytes per profile-container chunk; defaults to 256 KiB. */
  chunkSize?: number
  /** Clock used for `createdAt`; injectable for tests. */
  now?: () => number
  /**
   * Optional operating-system-keystore custody for the data key. When present, the key can be
   * restored at startup and provisioned without a passphrase, so backups and sync never depend on
   * the user having created a vault first. When absent the service uses the passphrase vault only.
   */
  deviceKeyStore?: DeviceKeyStore
}

export interface InitializeResult {
  /**
   * One-time recovery code the user must store offline. `null` only when a custom provider list
   * does not generate one (the default list always does).
   */
  readonly recoveryCode: string | null
}

/** Input for enrolling a WebAuthn PRF unlock factor on an already-unlocked vault. */
export interface AddPrfSlotOptions {
  /** Base64url credential id chosen by the renderer's platform-authenticator enrollment. */
  readonly credentialId: string
  /** 32-byte PRF output from a successful assertion (base64 or base64url). Never persisted. */
  readonly prfOutput: string
}

export interface AddPrfSlotResult {
  /** False when a slot for this credential id already exists (the call is an idempotent no-op). */
  readonly added: boolean
}

export class VaultService {
  readonly vaultDir: string
  readonly vaultFilePath: string
  private readonly providers: KeyProvider[]
  private readonly chunkSize: number
  private readonly now: () => number
  private deviceKeys: DeviceKeyStore | null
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
      : [new PassphraseKeyProvider(), new RecoveryCodeKeyProvider(), new PrfKeyProvider()]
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
    this.deviceKeys = settings.deviceKeyStore ?? null
    this.initialized = existsSync(this.vaultFilePath)
    // Metadata-only read: `status` must report the enrolled slot kinds / PRF credential id while the
    // vault is locked, including right after a process restart. This reads public vault.json fields
    // only and never derives a key; a corrupt file is ignored here and fails on `unlock` instead.
    if (this.initialized) this.loadVaultMetadata()
  }

  /** Current state; safe to call synchronously from IPC status handlers. */
  get status(): VaultStatus {
    const initialized = this.initialized || existsSync(this.vaultFilePath)
    const state: VaultState = this.masterKey ? 'unlocked' : initialized ? 'locked' : 'uninitialized'
    return {
      state,
      initialized,
      version: this.vault?.version ?? null,
      slotKinds: this.vault ? this.vault.slots.map((slot) => slot.kind) : [],
      prf: prfStatusOf(this.vault)
    }
  }

  // ── Data key custody ────────────────────────────────────────────────────────────────────────
  //
  // The master key is the profile's encryption identity, independent of how it is unlocked. It
  // can come from a vault factor (passphrase / recovery code / PRF), from the operating-system
  // keystore, or from the account escrow record. Keeping the sources behind this small surface is
  // what lets backups and sync work for a user who never creates a vault.

  /** True while the key is installed in memory (regardless of whether a vault file exists). */
  get hasMasterKey(): boolean {
    return this.masterKey !== null
  }

  /** Public SHA-256 fingerprint of the installed key, or `null` while none is installed. */
  get keyId(): string | null {
    return this.masterKey ? keyIdOf(this.masterKey) : null
  }

  /** True when `candidate` is the installed key (constant time; no key material is exposed). */
  matchesMasterKey(candidate: Uint8Array): boolean {
    if (!this.masterKey || !(candidate instanceof Uint8Array)) return false
    if (candidate.length !== this.masterKey.length) return false
    return timingSafeEqual(this.masterKey, Buffer.from(candidate))
  }

  /**
   * Restores the key from the operating-system keystore, if one is configured and usable.
   *
   * Returns `false` (never throws) when the store is absent, unavailable, holds no copy, or the
   * copy is corrupt. A corrupt copy is cleared so the next provisioning starts from a clean state.
   */
  async restoreDeviceKey(): Promise<boolean> {
    if (this.masterKey) return true
    const store = this.deviceKeys
    if (!store || !store.available) return false
    let stored: Buffer | null
    try {
      stored = await store.load()
    } catch {
      return false
    }
    if (!stored) return false
    if (!Buffer.isBuffer(stored) || stored.length !== MASTER_KEY_BYTES) {
      if (Buffer.isBuffer(stored)) stored.fill(0)
      await store.clear().catch(() => undefined)
      return false
    }
    if (this.masterKey) {
      stored.fill(0)
      return true
    }
    this.masterKey = stored
    return true
  }

  /**
   * Makes sure a data key exists, generating one into the operating-system keystore when needed.
   *
   * This is the zero-setup path: a fresh profile that has no vault gets a key the first time a
   * feature that needs encryption runs (backup, sync, account escrow), so the user is not forced to
   * create a passphrase before their data can be protected. A service without a device key store
   * cannot provision a key and returns `false`; adding a vault remains the only option there.
   *
   * @returns `true` when a key is installed afterwards.
   */
  async ensureMasterKey(): Promise<boolean> {
    if (this.masterKey) return true
    if (await this.restoreDeviceKey()) return true
    const store = this.deviceKeys
    if (!store || !store.available) return false
    const generated = randomBytes(MASTER_KEY_BYTES)
    this.masterKey = generated
    if (!(await this.persistDeviceKey())) {
      // The key still protects this process's writes, but it cannot be called "provisioned": it
      // would be lost on restart and the data it sealed would become unreadable.
      this.masterKey.fill(0)
      this.masterKey = null
      return false
    }
    return true
  }

  /**
   * Installs a key obtained elsewhere (account escrow adoption) without creating a vault file.
   *
   * The caller owns `key` and must zero it after the call. Persisting the copy makes the adopted
   * identity survive a restart; a failed persist is not fatal for the current session because the
   * account escrow record can restore it again.
   */
  async installDataKey(
    key: Buffer,
    options: { readonly persist?: boolean } = {}
  ): Promise<void> {
    if (!Buffer.isBuffer(key) || key.length !== MASTER_KEY_BYTES) {
      throw new VaultError('invalid-argument', `The data key must be ${MASTER_KEY_BYTES} bytes`)
    }
    if (this.masterKey) this.masterKey.fill(0)
    this.masterKey = Buffer.from(key)
    if (options.persist !== false) await this.persistDeviceKey()
  }

  /** Persists the installed key through the device key store. Returns false when unavailable. */
  async persistDeviceKey(): Promise<boolean> {
    const store = this.deviceKeys
    if (!store || !store.available || !this.masterKey) return false
    try {
      await store.save(Buffer.from(this.masterKey))
      return true
    } catch {
      return false
    }
  }

  /**
   * Forgets the persisted device key copy (for example when the user enables the lock screen, where
   * a transparent keystore unlock would defeat the lock). The in-memory key is kept.
   */
  async forgetDeviceKey(): Promise<void> {
    const store = this.deviceKeys
    if (!store) return
    await store.clear().catch(() => undefined)
  }

  /**
   * Attaches the OS-keystore custody after construction.
   *
   * The process-wide vault service is created lazily by `getVaultService()`, and the Electron
   * composition installs the store factory from `registerCoreIpc()`; attaching keeps the two orders
   * safe instead of relying on a call-order invariant. A store that is already attached is kept.
   */
  attachDeviceKeyStore(store: DeviceKeyStore | null): void {
    if (this.deviceKeys && store) return
    this.deviceKeys = store
  }


  /**
   * Creates a new vault: generates a random master key, wraps it for every configured provider
   * (passphrase slot + recovery-code slot; interactive factors such as WebAuthn PRF are skipped and
   * enrolled later through `addPrfSlot`), validates the serialised file and writes it atomically.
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
    // A data key may already exist (provisioned into the OS keystore or adopted from the account):
    // the vault must wrap that same identity, never replace it, or every payload/backup sealed with
    // it would become unreadable.
    const masterKey = this.masterKey
      ? Buffer.from(this.masterKey)
      : randomBytes(MASTER_KEY_BYTES)
    try {
      const created = await this.buildVault(masterKey, factor)
      if (this.masterKey) this.masterKey.fill(0)
      this.masterKey = masterKey
      this.vault = created.vault
      this.initialized = true
      await this.persistDeviceKey()
      return { recoveryCode: created.recoveryCode }
    } catch (error) {
      if (this.masterKey !== masterKey) masterKey.fill(0)
      if (isVaultError(error)) throw error
      throw new VaultError('io-error', `Failed to initialize the vault: ${describeError(error)}`)
    }
  }

  /**
   * Creates the local vault from a master key that already protects synced account data.
   *
   * This is the "restore on a second computer" path: the caller opens the account escrow record
   * with the account password (`vault/key-escrow.ts`), passes the raw MK here and chooses a new
   * local passphrase. The resulting `vault.json` is byte-compatible with a vault created by
   * `initialize`: a fresh passphrase slot plus a fresh recovery-code slot wrap **the same MK**, so
   * every payload already encrypted on the account decrypts immediately and no data is rewritten.
   *
   * The vault directory must not hold a vault yet (`already-initialized` otherwise): adopting over
   * an existing local vault would silently change its encryption identity. The input buffer stays
   * owned by the caller, which must zero it; this method only reads it. Returns the one-time
   * recovery code of the new vault.
   */
  async adoptMasterKey(masterKey: Buffer, newPassphrase: string): Promise<InitializeResult> {
    if (!Buffer.isBuffer(masterKey) || masterKey.length !== MASTER_KEY_BYTES) {
      throw new VaultError('invalid-argument', `Master key must be ${MASTER_KEY_BYTES} bytes`)
    }
    if (typeof newPassphrase !== 'string' || newPassphrase.length === 0) {
      throw new VaultError('invalid-argument', 'A non-empty passphrase is required')
    }
    if (this.initialized || existsSync(this.vaultFilePath)) {
      throw new VaultError(
        'already-initialized',
        'A vault already exists in this profile directory'
      )
    }
    const ownedKey = Buffer.from(masterKey)
    try {
      const created = await this.buildVault(ownedKey, passphraseFactor(newPassphrase))
      this.masterKey = ownedKey
      this.vault = created.vault
      this.initialized = true
      await this.persistDeviceKey()
      return { recoveryCode: created.recoveryCode }
    } catch (error) {
      ownedKey.fill(0)
      if (isVaultError(error)) throw error
      throw new VaultError('io-error', `Failed to adopt the vault key: ${describeError(error)}`)
    }
  }

  /**
   * Exports a copy of the raw 32-byte master key while the vault is unlocked.
   *
   * Only the account-escrow flow uses this: it wraps the MK under a key derived from the account
   * password and uploads the resulting ciphertext (`vault/key-escrow.ts`). The copy is returned so
   * the caller can zero it without touching the service's live key; it must never be logged,
   * persisted in clear or sent to the renderer.
   */
  exportMasterKeyForEscrow(): Buffer {
    return Buffer.from(this.requireMasterKey())
  }

  /**
   * Builds the key slots for `masterKey`, serialises the vault, validates it and writes it
   * atomically. Shared by `initialize` (random MK) and `adoptMasterKey` (escrowed MK) so both
   * produce the exact same on-disk format; the caller decides what happens to the MK buffer.
   */
  private async buildVault(
    masterKey: Buffer,
    factor: PassphraseUnlockFactor
  ): Promise<{ vault: VaultFile; recoveryCode: string | null }> {
    const slots: VaultKeySlot[] = []
    let recoveryCode: string | null = null
    for (const provider of this.providers) {
      // Providers such as WebAuthn PRF need an interactive factor from the renderer; their slot
      // is enrolled later through `addPrfSlot` instead.
      if (provider.enrollsAtInitialization === false) continue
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
    return { vault, recoveryCode }
  }

  /**
   * Enrolls a WebAuthn PRF unlock factor by appending one `webauthn-prf` slot that wraps the live
   * master key under a KEK derived from `prfOutput`. Requires an unlocked vault, because only then
   * is the master key available to wrap.
   *
   * Idempotent per credential id: enrolling the same credential again returns `{ added: false }`
   * and leaves vault.json byte-identical. A second, different credential is appended as another
   * PRF slot (unlock tries every slot of the kind), so a user can enroll several devices.
   */
  async addPrfSlot(options: AddPrfSlotOptions): Promise<AddPrfSlotResult> {
    const masterKey = this.requireMasterKey()
    if (options === null || typeof options !== 'object') {
      throw new VaultError('invalid-argument', 'addPrfSlot requires credentialId and prfOutput')
    }
    if (typeof options.credentialId !== 'string' || options.credentialId.length === 0) {
      throw new VaultError('invalid-argument', 'addPrfSlot requires a non-empty credentialId')
    }
    if (typeof options.prfOutput !== 'string' || options.prfOutput.length === 0) {
      throw new VaultError('invalid-argument', 'addPrfSlot requires a non-empty prfOutput')
    }
    const factor: PrfUnlockFactor = {
      kind: PRF_SLOT_KIND,
      credentialId: options.credentialId,
      prfOutput: options.prfOutput
    }
    const provider = this.providers.find((candidate) => candidate.supports(factor))
    if (!provider) {
      throw new VaultError(
        'invalid-argument',
        'The vault service has no WebAuthn PRF key provider configured'
      )
    }
    const vault = this.vault ?? (await this.readVault())
    const alreadyEnrolled = vault.slots.some(
      (slot) => slot.kind === PRF_SLOT_KIND && slot['credentialId'] === factor.credentialId
    )
    if (alreadyEnrolled) {
      this.vault = vault
      this.initialized = true
      return { added: false }
    }
    const created = await provider.createSlot(masterKey, factor)
    const nextVault: VaultFile = { ...vault, slots: [...vault.slots, created.slot] }
    const text = serializeVaultFile(nextVault)
    // Validate the new file before writing: a provider bug must not corrupt the only vault.
    const parsed = parseVaultFile(text)
    try {
      await writeFileAtomic(this.vaultFilePath, text)
    } catch (error) {
      throw new VaultError(
        'io-error',
        `Failed to update ${this.vaultFilePath}: ${describeError(error)}`
      )
    }
    this.vault = parsed
    this.initialized = true
    return { added: true }
  }

  /**
   * Unlocks the vault with a passphrase, recovery code or WebAuthn PRF output. A wrong factor fails
   * with the generic `invalid-factor` error (indistinguishable between the factors) and leaves the
   * vault locked. Calling it while already unlocked is a no-op.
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
        // A successful factor unlock refreshes the keystore copy, so the next launch can start
        // without a passphrase when the user has not enabled the lock screen (the store policy
        // decides; an enabled lock screen means "never persist", and this is a no-op).
        await this.persistDeviceKey()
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
   * Encrypts a payload and returns the **binary** envelope (`version || nonce || ciphertext||tag`).
   *
   * Same key hierarchy and AAD binding as {@link sealPayload}; it only skips the base64 encoding.
   * Added for whole-database snapshots, whose payload is several MiB: base64 would add 33% on disk
   * and a full extra pass over the bytes.
   */
  sealPayloadBytes(plaintext: string | Uint8Array, aad: string): Buffer {
    return sealEnvelopeBytes(this.requireMasterKey(), plaintext, aad)
  }

  /** Decrypts and authenticates a binary envelope produced by {@link sealPayloadBytes}. */
  openPayloadBytes(envelope: Uint8Array, aad: string): Buffer {
    return openEnvelopeBytes(this.requireMasterKey(), envelope, aad)
  }

  /**
   * Derives a purpose-specific 32-byte subkey from the master key while the vault is unlocked.
   *
   * The database snapshot layer uses this once per unlock to obtain its own key
   * (`rytenbench/vault/v1/pglite-snapshot`), so locking can drop the master key while the open
   * database keeps taking encrypted snapshots. The caller owns the returned buffer and must wipe it
   * when it is no longer needed; it is never persisted or exposed through IPC.
   */
  deriveSubkey(info: string): Buffer {
    if (typeof info !== 'string' || info.length === 0) {
      throw new VaultError('invalid-argument', 'A non-empty HKDF info string is required')
    }
    const masterKey = this.requireMasterKey()
    const derived = hkdfSync(
      'sha256',
      masterKey,
      Buffer.alloc(0),
      Buffer.from(info, 'utf8'),
      MASTER_KEY_BYTES
    )
    return Buffer.from(derived)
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

  /**
   * Reads a container back and authenticates its manifest and every chunk **without extracting
   * plaintext**. The lock/quit seal path uses this before removing the plaintext profile.
   */
  async verifyProfile(containerPath: string): Promise<VerifyContainerResult> {
    return verifyProfileContainer(containerPath, this.requireMasterKey())
  }

  private requireMasterKey(): Buffer {
    if (!this.masterKey) {
      throw new VaultError('locked', 'The vault is locked; unlock it before using keys')
    }
    return this.masterKey
  }

  /**
   * Loads the public vault metadata (`version`, slot kinds, PRF credential id) synchronously so the
   * status getter can answer while locked. Never throws: a corrupt or oversized vault.json leaves
   * the metadata empty and the explicit error surfaces on the next read that needs the vault.
   */
  private loadVaultMetadata(): void {
    try {
      const raw = readFileSync(this.vaultFilePath)
      if (raw.length > MAX_VAULT_FILE_BYTES) return
      this.vault = parseVaultFile(raw.toString('utf8'))
    } catch {
      this.vault = null
    }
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
