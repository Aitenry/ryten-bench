/**
 * IPC surface of the data platform (RFC §§7–10): the channel names and the DTOs exchanged between
 * the renderer and the main process.
 *
 * It lives in `src/shared` because three consumers must agree on one contract: the main-process
 * service, the preload bridge and the renderer. It imports only the dataset registry, so it is safe
 * to load in every process.
 *
 * ## Result convention
 *
 * Every channel resolves to a discriminated union:
 *
 * ```
 * { ok: true, data }            — success, with the channel-specific payload
 * { ok: false, code, message }  — typed failure
 * ```
 *
 * The main process never throws across IPC: `code` is the stable value the renderer branches on
 * (and translates through i18n), while `message` is an English diagnostic string safe for logs and
 * developer tooling. `status()` is the only operation that is not fallible today.
 *
 * ## What is deliberately not here
 *
 * - WebAuthn PRF availability: whether the platform authenticator can supply the PRF factor is a
 *   renderer capability (`PublicKeyCredential.getClientCapabilities()` + a real assertion), so it
 *   is decided in the renderer and never claimed by the main process (`prf.available` stays
 *   `false`; enrollment state comes from the public vault slots).
 * - Entity payloads: the renderer never sends or receives dataset contents. Backup creation reads
 *   them from the main-process exporter, and restore hands them to the (pending) importer wiring.
 */
import type { DatasetId } from './datasets.ts'

/** IPC channels of the data platform; registered in both editions by `registerCoreIpc()`. */
export const DATA_PLATFORM_IPC = {
  /** invoke → `DataPlatformResult<VaultStatusDto>`; works before the vault has been initialized. */
  vaultStatus: 'data-platform:vault-status',
  /** invoke(passphrase: string) → `DataPlatformResult<InitializeVaultResultDto>` */
  vaultInitialize: 'data-platform:vault-initialize',
  /** invoke(factor: VaultUnlockFactor) → `DataPlatformResult<VaultStatusDto>` */
  vaultUnlock: 'data-platform:vault-unlock',
  /**
   * invoke(request: EnrollPrfRequest) → `DataPlatformResult<VaultStatusDto>`
   *
   * Enrolls a WebAuthn PRF unlock factor on an unlocked vault. The PRF output is secret-equivalent:
   * it is forwarded to the main process, used to wrap the master key and never persisted.
   */
  vaultEnrollPrf: 'data-platform:vault:enroll-prf',
  /** invoke() → `DataPlatformResult<VaultStatusDto>` */
  vaultLock: 'data-platform:vault-lock',
  /** invoke() → `DataPlatformResult<BackupListEntryDto[]>`; newest first, invalid entries flagged. */
  backupList: 'data-platform:backup-list',
  /** invoke(request?: BackupCreateRequest) → `DataPlatformResult<BackupCreateResultDto>` */
  backupCreate: 'data-platform:backup-create',
  /** invoke(id: string) → `DataPlatformResult<BackupRestoreResultDto>` */
  backupRestore: 'data-platform:backup-restore',
  /** invoke(id: string) → `DataPlatformResult<BackupDeleteResultDto>` */
  backupDelete: 'data-platform:backup-delete',
  /** invoke(id: string, pinned: boolean) → `DataPlatformResult<BackupPinResultDto>` */
  backupPin: 'data-platform:backup-pin',
  /** invoke() → `DataPlatformResult<SyncStatusDto>` */
  syncStatus: 'data-platform:sync-status',
  /** invoke() → `DataPlatformResult<SyncScope>` */
  syncScopeGet: 'data-platform:sync-scope-get',
  /** invoke(scope: SyncScope) → `DataPlatformResult<SyncScope>` (normalised round-trip) */
  syncScopeSet: 'data-platform:sync-scope-set'
} as const

export type DataPlatformChannel = (typeof DATA_PLATFORM_IPC)[keyof typeof DATA_PLATFORM_IPC]

// ---------------------------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------------------------

export type VaultState = 'uninitialized' | 'locked' | 'unlocked'

/**
 * WebAuthn PRF state of the vault. Contains no key material: only the public credential id that is
 * needed to ask the platform authenticator for an assertion.
 */
export interface VaultPrfStatusDto {
  /**
   * Always `false` in this build: whether the platform authenticator can evaluate the `prf`
   * extension is a renderer capability (`isPrfAvailable()`), so the renderer combines both flags.
   */
  readonly available: boolean
  /** True when a `webauthn-prf` key slot exists; reported even while the vault is locked. */
  readonly enrolled: boolean
  /** Credential id enrolled for fingerprint unlock, or `null` when there is no PRF slot. */
  readonly credentialId: string | null
}

/**
 * Read-only vault state for the UI. Contains no key material.
 *
 * PRF *capability* is decided in the renderer (`isPrfAvailable()`); `prf.enrolled` and
 * `prf.credentialId` are read from the vault file's public slots, so they are also available while
 * the vault is locked.
 */
export interface VaultStatusDto {
  readonly state: VaultState
  readonly initialized: boolean
  /** Format version of the on-disk vault; `null` until the vault file has been read. */
  readonly version: number | null
  /** Enrolled key-slot kinds (`passphrase`, `recovery-code`, `webauthn-prf`, …). */
  readonly slotKinds: readonly string[]
  readonly prf: VaultPrfStatusDto
}

/** The unlock factor the renderer supplies; structurally the vault core's `UnlockFactor`. */
export type VaultUnlockFactor =
  | { readonly kind: 'passphrase'; readonly passphrase: string }
  | { readonly kind: 'recovery-code'; readonly code: string }
  | { readonly kind: 'webauthn-prf'; readonly credentialId: string; readonly prfOutput: string }

/**
 * `vault-enroll-prf` request: the platform credential plus the 32-byte PRF output from the
 * assertion that was just performed.
 *
 * `prfOutput` is secret-equivalent: the main process uses it once to wrap the master key, never
 * persists it and never logs it.
 */
export interface EnrollPrfRequest {
  /** Base64url `PublicKeyCredential.rawId` (opaque, not secret). */
  readonly credentialId: string
  /** Base64url 32-byte PRF output; must decode to exactly 32 bytes. */
  readonly prfOutput: string
}

/** `vault-initialize` request: the passphrase the user chose at setup. */
export interface InitializeVaultRequest {
  readonly passphrase: string
}

/** `vault-unlock` request: one of the enrolled unlock factors. */
export interface UnlockVaultRequest {
  readonly factor: VaultUnlockFactor
}

export interface InitializeVaultResultDto {
  /** One-time recovery code the user must store offline; `null` only with custom key providers. */
  readonly recoveryCode: string | null
  /** The vault is unlocked after a successful initialization. */
  readonly status: VaultStatusDto
}

// ---------------------------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------------------------

/** One dataset inside a backup manifest, without the raw entity ids or chunk hashes. */
export interface BackupDatasetSummary {
  /**
   * Registry id (`notes.documents`, …), kept as a plain string because a restoreable backup may
   * outlive a registry entry. The renderer falls back to the raw id when it has no label for it.
   */
  readonly id: string
  /** Number of entity payloads stored for this dataset. */
  readonly entities: number
  /** Unique content-addressed chunks this dataset references. */
  readonly chunks: number
  /** Sum of the plaintext payload bytes. */
  readonly bytesUncompressed: number
  /** On-disk bytes of the unique chunk files this dataset references. */
  readonly bytesStored: number
}

/**
 * The part of a backup manifest the UI shows: "what was backed up and how much space it uses".
 *
 * The manifest also stores parallel `entityIds`/`chunks` arrays, which are deliberately not sent
 * through IPC: the renderer has no use for them and they would balloon the message.
 */
export interface BackupManifestSummary {
  readonly id: string
  /** Canonical ISO-8601 UTC timestamp. */
  readonly createdAt: string
  /** Sync cursor the snapshot was taken at; 0 while the sync engine is not wired. */
  readonly cursor: number
  readonly datasets: readonly BackupDatasetSummary[]
  /** On-disk bytes of the union of chunk files referenced by the whole backup (deduplicated). */
  readonly totalStoredBytes: number
  /** Sum of every plaintext payload byte in the backup. */
  readonly totalUncompressedBytes: number
}

/** A backup whose encrypted manifest was read and validated. */
export interface BackupValidEntryDto {
  readonly valid: true
  readonly id: string
  /** Pinned backups are never removed by the retention policy. */
  readonly pinned: boolean
  readonly manifest: BackupManifestSummary
}

/** A backup directory that exists but cannot be read; reported instead of failing the list. */
export interface BackupInvalidEntryDto {
  readonly valid: false
  readonly id: string
  readonly error: BackupErrorSummary
}

export interface BackupErrorSummary {
  /** Stable machine-readable code (`backup-invalid`, `unsafe-path`, `unknown`, …). */
  readonly code: string
  /** English diagnostic; safe to log, not a user-facing i18n string. */
  readonly message: string
}

export type BackupListEntryDto = BackupValidEntryDto | BackupInvalidEntryDto

/**
 * Backup creation request.
 *
 * The renderer never supplies entity payloads: the main process exports the selected datasets
 * through its `DatasetExporter` port (a no-op until the exporter wiring lands). `datasetIds` only
 * narrows the selection; omitted means the registry's `backupByDefault` datasets.
 */
export interface BackupCreateRequest {
  readonly datasetIds?: readonly DatasetId[]
}

export interface BackupCreateResultDto {
  readonly backup: BackupManifestSummary
}

/** Summary of a verified restore. The payloads are applied by the main process, never sent down. */
export interface RestoredDatasetSummary {
  readonly id: string
  readonly entities: number
  readonly bytesUncompressed: number
}

export interface BackupRestoreResultDto {
  readonly id: string
  readonly datasets: readonly RestoredDatasetSummary[]
  readonly totalEntities: number
  readonly totalUncompressedBytes: number
}

export interface BackupIdRequest {
  readonly id: string
}

export interface BackupDeleteResultDto {
  readonly id: string
}

export interface BackupPinRequest {
  readonly id: string
  readonly pinned: boolean
}

export interface BackupPinResultDto {
  readonly id: string
  readonly pinned: boolean
}

// ---------------------------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------------------------

export interface SyncDatasetStatus {
  /** Dataset id from the shared registry (kept as a plain string for forward compatibility). */
  readonly dataset: string
  readonly pending: number
  readonly inflight: number
  readonly acked: number
}

/** Sync snapshot for the Data Platform page; mirrors the main-process `SyncStatusSnapshot`. */
export interface SyncStatusDto {
  readonly cursor: number
  readonly deviceSeq: number
  readonly pending: number
  readonly inflight: number
  readonly acked: number
  /** Changes that hit the attempt cap and are no longer sent automatically. */
  readonly stalled: number
  /** Per-dataset counts, only for datasets that have any row. */
  readonly datasets: readonly SyncDatasetStatus[]
  /**
   * Live scheduler snapshot from the connected sync runtime; timestamps are epoch milliseconds.
   * `null` when no sync runtime is registered (a pristine build).
   */
  readonly scheduler: SyncSchedulerStatusDto | null
  /**
   * Whether the signed-in account supports the cloud data API, and if not, why.
   * `null` when no sync runtime is registered (a pristine build).
   */
  readonly availability: SyncAvailabilityDto | null
}

/**
 * Live scheduler state for the Data Platform page.
 *
 * `lastRunAt` / `nextRunAt` are epoch milliseconds; `null` means "never ran" / "no run scheduled"
 * (for example after the loop was stopped). `lastError` is the English diagnostic of the latest
 * failed cycle, or `null` after a successful one.
 */
export interface SyncSchedulerStatusDto {
  readonly lastRunAt: number | null
  readonly nextRunAt: number | null
  readonly lastError: string | null
  readonly running: boolean
  /** Why a precondition paused the loop (`'vault-locked'`); `null` while running normally. */
  readonly pausedReason: string | null
}

/** Cloud data-API support of the account server, as advertised through `/v1/data/capabilities`. */
export interface SyncAvailabilityDto {
  /** True while the scheduler exists and the account server supports the data API. */
  readonly enabled: boolean
  /** `/v1/data` contract version the server advertised; 0 when it does not support the API. */
  readonly dataApiVersion: number
  /** Why cloud sync is not running; `null` while enabled. */
  readonly reason: string | null
}

/** Resolved per-dataset sync switches; every registry id has an explicit boolean. */
export type SyncScope = Record<DatasetId, boolean>

export interface SetSyncScopeRequest {
  readonly scope: SyncScope
}

// ---------------------------------------------------------------------------------------------
// Result unions
// ---------------------------------------------------------------------------------------------

/**
 * Stable failure codes of the data-platform IPC surface. The renderer branches on these; new codes
 * are additive, so a renderer never has to string-match a message.
 */
export type DataPlatformErrorCode =
  /** The request body or one of its arguments has the wrong shape. */
  | 'invalid-argument'
  /** A key-dependent operation was attempted while the vault is locked. */
  | 'vault-locked'
  /** No vault exists in this profile yet. */
  | 'vault-uninitialized'
  /** `initializeVault` was called although a vault already exists. */
  | 'vault-already-initialized'
  /** The passphrase / recovery code / PRF output did not authenticate. */
  | 'invalid-factor'
  /** The vault has no key slot for the requested unlock factor. */
  | 'vault-missing-slot'
  /** vault.json is structurally invalid or has an unsupported version. */
  | 'vault-invalid'
  /** No backup exists with the requested id. */
  | 'backup-not-found'
  /** A backup exists but its manifest or chunks are invalid. */
  | 'backup-invalid'
  /** Deleting a pinned backup was refused; unpin it first. */
  | 'backup-pinned'
  /** A path/id could escape the store (defense in depth; the renderer never controls paths). */
  | 'unsafe-path'
  /** An operating-system file operation failed. */
  | 'io-error'
  /** Unexpected main-process failure (logged with the channel name; not for control flow). */
  | 'internal'

export interface DataPlatformSuccess<T> {
  readonly ok: true
  readonly data: T
}

export interface DataPlatformFailure {
  readonly ok: false
  readonly code: DataPlatformErrorCode
  readonly message: string
}

export type DataPlatformResult<T> = DataPlatformSuccess<T> | DataPlatformFailure
