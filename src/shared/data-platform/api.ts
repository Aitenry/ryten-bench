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
  /**
   * invoke() → `DataPlatformResult<VaultEscrowStatusDto>`
   *
   * Read-only account-side key escrow state: whether a connected account transport is available,
   * whether the account already holds an escrow record, and whether the local vault can still be
   * restored from it. A pristine build has no transport and answers `unsupported`.
   */
  vaultEscrowStatus: 'data-platform:vault-escrow-status',
  /**
   * invoke(request: RestoreVaultFromAccountRequest) → `DataPlatformResult<RestoreVaultFromAccountResultDto>`
   *
   * Fetches the account's escrow record, opens it with the account password and creates a local
   * vault over the same master key. Returns the new vault's one-time recovery code, never the key.
   */
  vaultRestoreFromAccount: 'data-platform:vault-restore-from-account',
  /**
   * invoke() → `DataPlatformResult<ProfileVaultStatusDto>`
   *
   * Read-only at-rest state of the local profile (plaintext / sealed / in progress / error). It is
   * deliberately separate from the key state above: the vault can be unlocked while the profile is
   * sealed (lock screen) and vice versa during a failed lifecycle operation.
   */
  vaultProfileStatus: 'data-platform:vault-profile-status',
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
  /**
   * invoke() → `DataPlatformResult<BackupStoreUsageDto>`
   *
   * Exact on-disk usage of the whole store (every chunk file once plus every manifest file), which
   * is deliberately not the sum of the per-backup manifest totals: chunks are shared.
   */
  backupUsage: 'data-platform:backup-usage',
  /**
   * invoke(request: BackupIdRequest) → `DataPlatformResult<BackupBytesDto>`
   *
   * Bytes a delete followed by garbage collection would actually free for one backup.
   */
  backupBytes: 'data-platform:backup-bytes',
  /**
   * invoke() → `DataPlatformResult<BackupMaintenanceStateDto>`
   *
   * Status of the background maintenance loop (last/next run, counters, failed state). Works while
   * the vault is locked: it reports the stopped job instead of keys.
   */
  backupMaintenanceState: 'data-platform:backup-maintenance-state',
  /**
   * invoke() → `DataPlatformResult<BackupMaintenanceStateDto>`
   *
   * Runs one verify → retention → garbage-collection cycle immediately and resolves with the
   * post-run state. Resolves with `vault-locked` while the vault is locked.
   */
  backupMaintenanceRun: 'data-platform:backup-maintenance-run',
  /** invoke() → `DataPlatformResult<SyncStatusDto>` */
  syncStatus: 'data-platform:sync-status',
  /** invoke() → `DataPlatformResult<SyncScope>` */
  syncScopeGet: 'data-platform:sync-scope-get',
  /** invoke(scope: SyncScope) → `DataPlatformResult<SyncScope>` (normalised round-trip) */
  syncScopeSet: 'data-platform:sync-scope-set',
  /**
   * invoke(request: ListSyncEntitiesRequest) → `DataPlatformResult<SyncEntitySummaryDto[]>`
   *
   * Lists the mapped entities of one dataset for the "Synced items" picker (documents / todos only,
   * capped by the main process). Plugin data is never listed.
   */
  entityList: 'data-platform:entity:list',
  /**
   * invoke(request: ForgetEntityRequest) → `DataPlatformResult<ForgetEntityResultDto>`
   *
   * Removes one item from sync: deletes it locally, queues the delete change and asks the account to
   * purge the entity. Without the account endpoint the local removal still succeeds with
   * `pending: true` and a later push converges.
   */
  entityForget: 'data-platform:entity:forget'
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

/**
 * Account-side key escrow state for the vault panel.
 *
 * "Escrow" is the one opaque record the account stores so a second computer can create a local
 * vault over the same master key after signing in. It contains no key material in clear and is
 * never returned through IPC; only these flags are.
 */
export interface VaultEscrowStatusDto {
  /** True when this build has a connected account transport for the signed-in account. */
  readonly available: boolean
  /** True when the account already holds an escrow record for this vault. */
  readonly recordExists: boolean
  /** True when the local vault is uninitialized, so restoring from the record is meaningful. */
  readonly restorable: boolean
  /**
   * Whether the installed data key matches the account record.
   *
   * `null` when the answer is unknown (no record, no local key yet, or a legacy record without a
   * key id). `false` means the account's data on other devices cannot be decrypted here; sync is
   * expected to stay paused until the user resolves the conflict.
   */
  readonly keyMatches: boolean | null
}

/**
 * `vault-restore-from-account` request: the account password that opens the escrow record plus the
 * passphrase the new local vault should use.
 *
 * Both are secret-equivalent: they are used once in the main process, never persisted and never
 * logged.
 */
export interface RestoreVaultFromAccountRequest {
  /** Password of the signed-in Lattice account (opens the escrow record). */
  readonly accountPassword: string
  /** Passphrase chosen for the new local vault. */
  readonly newPassphrase: string
}

export interface RestoreVaultFromAccountResultDto {
  /** One-time recovery code of the newly adopted local vault; show it once. */
  readonly recoveryCode: string | null
  /** The adopted vault is unlocked after a successful restore. */
  readonly status: VaultStatusDto
}

/**
 * At-rest state of the local profile while the app is running.
 *
 * - `plaintext`: the profile directory is open (unlocked app); no container content is in use;
 * - `sealed`: the verified container is the only copy on disk;
 * - `sealing` / `unsealing`: a background lifecycle operation is in progress;
 * - `error`: the last seal/open failed (the plaintext is preserved; see `lastError`).
 */
export type ProfileVaultMode = 'plaintext' | 'sealed' | 'unsealing' | 'sealing' | 'error'

/** `vault-profile-status`: read-only at-rest profile state for the Vault settings page. */
export interface ProfileVaultStatusDto {
  readonly mode: ProfileVaultMode
  /** English diagnostic of the last failed operation; `null` when there is none. */
  readonly lastError: string | null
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
  /**
   * Whether the backup's metadata is registered to the connected account (so the platform console
   * can show it). `null` means unknown: no connected account transport (pristine build), signed out,
   * the account is unreachable, or the account server has no backup metadata endpoint.
   */
  readonly registeredToAccount: boolean | null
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

/**
 * Exact on-disk usage of the whole backup store.
 *
 * A backup references content-addressed chunk files that are shared with every other backup that
 * contains the same payload, so summing `BackupManifestSummary.totalStoredBytes` over the catalog
 * overstates the real usage. This DTO is measured by walking the store instead: every chunk file is
 * counted once, then every encrypted manifest file once.
 */
export interface BackupStoreUsageDto {
  /** `chunkBytes + manifestBytes`: the storage the backup store occupies. */
  readonly totalBytes: number
  /** On-disk bytes of every unique `chunks/<prefix>/<hash>.bin` file. */
  readonly chunkBytes: number
  /** On-disk bytes of every `manifest.json.enc` file, including unreadable backups. */
  readonly manifestBytes: number
  /** Number of unique chunk files on disk. */
  readonly chunkCount: number
  /** Readable backups in the catalog. */
  readonly backupCount: number
  /** Catalog entries whose manifest cannot be read (they still occupy disk). */
  readonly invalidCount: number
}

/**
 * Bytes a `delete` followed by garbage collection would actually free for one backup: the backup's
 * own files (manifest and pin marker) plus the chunk files no other readable backup references.
 * Chunks shared with another backup are not counted, exactly like garbage collection keeps them.
 */
export interface BackupBytesDto {
  readonly id: string
  readonly bytes: number
}

/** Counters of one finished maintenance cycle. All are zero when the cycle failed before that step. */
export interface BackupMaintenanceResultDto {
  /** Backups re-read and fully verified. */
  readonly verified: number
  /** Backups that failed verification plus unreadable catalog entries. */
  readonly corrupt: number
  /** Backups removed by the retention policy. */
  readonly deleted: number
  /** Bytes freed by garbage collection (0 when the store deferred it). */
  readonly freedBytes: number
}

/**
 * Status of the background backup maintenance loop.
 *
 * The loop verifies the newest backups, applies the retention policy and reclaims unreferenced
 * chunks once on start and then daily. It is started when the vault unlocks and stopped when the
 * vault locks (so a locked profile reports `started: false` and `nextRunAt: null`). A locked or
 * uninitialized vault is a paused state, not a failure: `pausedReason` explains it and `lastError`
 * stays `null`.
 */
export interface BackupMaintenanceStateDto {
  /** True while the loop is scheduled for this profile; false after a vault lock / before unlock. */
  readonly started: boolean
  /** True while a maintenance cycle is executing. */
  readonly running: boolean
  /** Epoch milliseconds of the last finished cycle (success or failure); `null` before the first. */
  readonly lastRunAt: number | null
  /** Epoch milliseconds of the next daily cycle; `null` while stopped. */
  readonly nextRunAt: number | null
  /** Counters of the last finished cycle; `null` before the first run. */
  readonly lastResult: BackupMaintenanceResultDto | null
  /** English diagnostic of the last failed cycle, or `null` when it succeeded (or is running). */
  readonly lastError: string | null
  /**
   * Why the loop is paused instead of scheduled (`'vault-locked'` for a locked/uninitialized vault,
   * `'database-not-ready'` while the profile is opening); `null` while running or explicitly stopped.
   * A paused loop is not an error, so `lastError` stays `null`.
   */
  readonly pausedReason: string | null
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
  /**
   * Subset of {@link stalled}: changes whose payload can never fit the account server's per-change
   * wire cap, even after the transport's wire compression. They are reported as "too large to sync"
   * instead of being retried forever.
   */
  readonly stalledTooLarge: number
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
  /**
   * Local outbox housekeeping (folding superseded pending changes and pruning acknowledged rows).
   * Present when the build wires the maintenance job; `null` while it is not scheduled. Purely local:
   * both editions report it, independent of the account connection.
   */
  readonly outboxMaintenance?: SyncOutboxMaintenanceDto | null
}

/**
 * Status of the local outbox maintenance job for the Data Platform page.
 *
 * The job bounds the append-only `data_change` outbox: it folds superseded `pending` changes (only the
 * newest per entity needs to be sent) and deletes `acked` rows older than the retention window.
 * Timestamps are epoch milliseconds; all counters describe the last finished cycle.
 */
export interface SyncOutboxMaintenanceDto {
  /** When the last finished cycle ended; `null` before the first run. */
  readonly lastRunAt: number | null
  /** When the next scheduled cycle is due; `null` while the job is stopped. */
  readonly nextRunAt: number | null
  /** Superseded pending rows folded by the last finished cycle. */
  readonly lastCompacted: number
  /** Acknowledged rows deleted by the last finished cycle. */
  readonly lastPruned: number
  /** English diagnostic of the last failed pass, or `null` when it succeeded. */
  readonly lastError: string | null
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

/**
 * One synced entity in the "Synced items" list.
 *
 * Contains no payload: only the portable id, a display title from the local domain table and the
 * row's last-updated timestamp. Only documents and todos are ever listed.
 */
export interface SyncEntitySummaryDto {
  /** Portable `sync_id`; pass it back verbatim to `forgetEntity`. */
  readonly entityId: string
  readonly title: string
  /** Stored timestamp of the local row, or `null` when the table has none. */
  readonly updatedAt: string | null
}

/** Request of the entity picker: exactly one dataset (ids are validated against the registry). */
export interface ListSyncEntitiesRequest {
  readonly dataset: DatasetId
}

/** Request of "remove one item from sync". */
export interface ForgetEntityRequest {
  readonly dataset: DatasetId
  /** Portable `sync_id` returned by the entity list. */
  readonly entityId: string
}

/**
 * Result of "remove one item from sync".
 *
 * `pending` is true when the local deletion (row, outbox tombstone and forgotten marker) committed
 * but the account purge could not run — offline, signed out, vault locked, or an older account
 * server without the forget endpoint. The queued delete change converges later, and the local
 * tombstone keeps the entity from being resurrected in the meantime.
 */
export interface ForgetEntityResultDto {
  readonly dataset: DatasetId
  readonly entityId: string
  readonly pending: boolean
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
  /**
   * The local data key differs from the account escrow record.
   *
   * Sync/backup are paused instead of uploading payloads encrypted with a key the account's other
   * devices cannot open. The user resolves this explicitly (use the account key, or keep the local
   * one and re-escrow); the service never picks silently.
   */
  | 'key-mismatch'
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
  /** The dataset is registered but this build cannot list/remove its entities. */
  | 'unsupported-dataset'
  /** The entity id is not mapped to a local row (already removed or never synced). */
  | 'entity-not-found'
  /** The account has no stored vault key escrow record (restore was requested before one exists). */
  | 'not-found'
  /** This build has no connected account transport for escrow (pristine edition or signed out). */
  | 'unsupported'
  /** The account session expired or was rejected by the account server. */
  | 'unauthorized'
  /** The account server could not be reached (offline, timeout, 5xx); the request may be retried. */
  | 'network'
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
