/**
 * Vault core — public API for the main process.
 *
 * Everything here is pure Node (no Electron, no renderer, no network). The composition root
 * creates one `VaultService` for the profile directory and injects key providers; the rest of the
 * data platform only sees envelope encryption (`sealPayload`/`openPayload`) and profile sealing.
 *
 * See `service.ts` for the lifecycle, `vault-file.ts` for the persisted format and
 * `container.ts` for the `vault-data.bin` format.
 */
export { VaultError, isVaultError, type VaultErrorCode } from './errors.ts'
export {
  MASTER_KEY_BYTES,
  RECOVERY_CODE_BYTES,
  RECOVERY_CODE_SYMBOLS,
  decodeRecoveryCode,
  encodeRecoveryCode,
  formatRecoveryCode,
  normalizeRecoveryCode
} from './encoding.ts'
export {
  BINARY_ENVELOPE_VERSION,
  ENVELOPE_VERSION,
  openPayload,
  openPayloadBytes,
  sealPayload,
  sealPayloadBytes
} from './envelope.ts'
export {
  passphraseFactor,
  recoveryCodeFactor,
  type CreatedKeySlot,
  type KeyProvider,
  type PassphraseUnlockFactor,
  type PrfUnlockFactor,
  type RecoveryCodeUnlockFactor,
  type UnlockFactor
} from './key-provider.ts'
export {
  PASSPHRASE_SCRYPT_N,
  PASSPHRASE_SCRYPT_P,
  PASSPHRASE_SCRYPT_R,
  PassphraseKeyProvider
} from './passphrase-key-provider.ts'
export {
  isValidPrfCredentialId,
  isValidPrfOutput,
  PRF_CREDENTIAL_ID_MAX_LENGTH,
  PRF_KDF_INFO,
  PRF_OUTPUT_BYTES,
  PrfKeyProvider,
  prfFactor
} from './prf-key-provider.ts'
export { RECOVERY_KDF_INFO, RecoveryCodeKeyProvider } from './recovery-code-key-provider.ts'
export {
  DEVICE_KEY_FILE_FORMAT,
  DEVICE_KEY_FILE_MAX_BYTES,
  DEVICE_KEY_FILE_NAME,
  DEVICE_KEY_FILE_VERSION,
  isDeviceKeyStore,
  keyIdOf,
  parseDeviceKeyFile,
  serializeDeviceKeyFile,
  type DeviceKeyFile,
  type DeviceKeyStore
} from './device-key.ts'
export {
  ESCROW_FORMAT,
  ESCROW_FORMAT_VERSION,
  ESCROW_MIN_SUPPORTED_VERSION,
  ESCROW_RECORD_MAX_BYTES,
  ESCROW_SCRYPT_N,
  ESCROW_SCRYPT_P,
  ESCROW_SCRYPT_R,
  createEscrowRecord,
  openEscrowRecord,
  parseEscrowRecord,
  type CreateEscrowRecordOptions,
  type EscrowKdfParameters,
  type EscrowWrap,
  type VaultEscrowRecord
} from './key-escrow.ts'
export {
  PRF_SLOT_KIND,
  parseVaultFile,
  serializeVaultFile,
  VAULT_FORMAT,
  VAULT_FORMAT_VERSION,
  type HkdfKdfParameters,
  type ScryptKdfParameters,
  type SlotDescriptor,
  type VaultFile,
  type VaultKdfParameters,
  type VaultKeySlot,
  type WrappedMasterKey
} from './vault-file.ts'
export {
  DEFAULT_CHUNK_SIZE,
  MAX_CHUNK_SIZE,
  MIN_CHUNK_SIZE,
  PROFILE_CONTAINER_FILE,
  PROFILE_CONTAINER_VERSION,
  SEALING_SUFFIX,
  normalizeProfilePath,
  openProfile,
  sealProfile,
  validateProfileEntries,
  verifyProfile,
  type OpenContainerResult,
  type ProfileEntry,
  type ProfileManifestEntry,
  type SealContainerOptions,
  type SealContainerResult,
  type SealProgress,
  type VerifyContainerResult
} from './container.ts'
export {
  VAULT_FILE_NAME,
  VaultService,
  type AddPrfSlotOptions,
  type AddPrfSlotResult,
  type InitializeResult,
  type VaultPrfStatus,
  type VaultServiceOptions,
  type VaultState,
  type VaultStatus
} from './service.ts'
