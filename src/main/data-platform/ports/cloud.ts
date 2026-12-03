/**
 * The cloud transport port: everything the sync engine needs from an account backend, and nothing
 * else. The Lattice adapter implements it over HTTP; tests implement it in memory.
 *
 * The contract is documented in `docs/design/2026-12-data-platform-and-editions.md` §5:
 * - push is idempotent per `opId` and ordered per device (`deviceSeq` must increase by one);\n *   replaying a processed `deviceSeq` returns the stored outcome (acks, duplicates **and**\n *   conflicts), so an acknowledgement lost after commit cannot lose a conflict;
 * - pull returns the **global** stream, ordered by `seq` with a contiguous cursor; the client
 *   filters what it applies, so out-of-scope datasets cannot create holes in the cursor;
 * - `minCursor` reports the oldest retained change so a client can fall back to a snapshot;
 * - `forgetEntity` purges one entity and its history from the account so a removal is final on every
 *   device, not only on the one that deleted it;
 * - `putKeyRecord` / `getKeyRecord` move one opaque, already-encrypted vault key escrow record per
 *   account, which is what lets a second computer unlock data after signing in.
 */
import type { DatasetId } from '../../../shared/data-platform/datasets'

export type RemoteChangeOp = 'upsert' | 'delete'

/** One change as stored by the account. */
export interface RemoteChange {
  seq: number
  dataset: DatasetId
  entityId: string
  op: RemoteChangeOp
  hlc: string
  payload: string
  payloadHash: string
}

/** A local change to push. `baseCursor` is the server cursor the edit was based on. */
export interface PushChange {
  opId: string
  dataset: DatasetId
  entityId: string
  op: RemoteChangeOp
  baseCursor: number
  hlc: string
  payload: string
  payloadHash: string
}

export interface PushConflict {
  opId: string
  dataset: DatasetId
  entityId: string
  /** The account's current version of the entity. */
  remote: RemoteChange
}

export interface PushRequest {
  deviceId: string
  /** One-based, strictly consecutive batch number per device. */
  deviceSeq: number
  changes: readonly PushChange[]
}

export interface PushResult {
  /** Changes stored by the server. */
  acked: readonly string[]
  /** Changes the server had already stored for the same `opId` (safe retry). */
  duplicates: readonly string[]
  conflicts: readonly PushConflict[]
  cursor: number
}

export interface PullRequest {
  cursor: number
  limit: number
}

export interface PullResult {
  changes: readonly RemoteChange[]
  cursor: number
  hasMore: boolean
  /** Oldest change still retained; a client below this must request a snapshot. */
  minCursor: number
}

export interface SnapshotRequest {
  datasets: readonly DatasetId[]
}

export interface SnapshotResult {
  /** Latest state per dataset; deletions are omitted because a snapshot has no history. */
  entities: Readonly<Record<string, readonly RemoteChange[]>>
  cursor: number
}

export interface CloudCapabilities {
  /** Version of the `/v1/data` contract; 0 means the endpoint does not support it. */
  dataApiVersion: number
}

/**
 * Wire-size budget of one transport, used to keep a push inside the account server's limits.
 *
 * The server caps one opaque payload at 1 MiB (`MAX_PAYLOAD_BYTES` in the `/v1/data` contract) and
 * the whole push body at 64 MiB. A payload that does not fit the per-change cap can never be sent:
 * retrying it fails with a non-retryable `413`, so the sync engine must recognise it **before**
 * preparing a batch instead of letting it wedge the outbox forever.
 *
 * `wirePayloadBytes` takes the *port-level* payload string (the canonical dataset payload for a
 * plain transport, the vault envelope for `EncryptedCloudTransport`) and returns the UTF-8 byte
 * length of that payload after the transport's own wire encoding (base64, for `/v1/data`). The
 * encrypted decorator composes its own sealed-envelope size with the inner transport's encoding, so
 * the number it reports is exactly the byte count the server validates.
 */
export interface PayloadWireBudget {
  /** Largest payload (wire bytes) the account server accepts for one change. */
  readonly maxPayloadBytes: number
  /**
   * Largest total payload bytes the client should put in one push request.
   *
   * Kept below the server's whole-request cap so a burst of near-cap changes cannot be rejected with
   * a `413` after all the work of sealing it; the engine defers the remainder to the next batch.
   */
  readonly maxBatchBytes: number
  /** Wire byte length of one change payload after this transport's own encoding. */
  wirePayloadBytes(payload: string): number
  /**
   * Wire byte length for a payload whose UTF-8 size is `payloadBytes`, without changing its bytes.
   *
   * Lets a wrapping transport (the encrypted decorator) compose its sealed-envelope size with this
   * transport's encoding. Omit it when the encoding is not length-deterministic; the decorator then
   * reports no budget and the engine sends the batch unchanged.
   */
  wireBytesForLength?(payloadBytes: number): number
}

/**
 * Request to purge one entity from the account ("forget"): the entity and its change history are
 * removed so it can never be resurrected on this or any other device. The call carries no payload,
 * so it needs no encryption; the server endpoint is addressed by dataset and entity id.
 */
export interface ForgetEntityRequest {
  readonly dataset: DatasetId
  readonly entityId: string
}

/** One dataset entry of a backup registration record: entity count and stored bytes. */
export interface BackupRegistrationDataset {
  /** Dataset id from the backup manifest; kept as a string so a backup can outlive a registry entry. */
  readonly dataset: string
  /** Number of entity payloads stored for this dataset. */
  readonly entities: number
  /** On-disk bytes of the unique chunk files this dataset references. */
  readonly bytes: number
}

/**
 * Metadata of one local backup as registered with the account, so the platform console can show it.
 *
 * Deliberately metadata-only: sizes, counts and the dataset list, never entity ids, chunk hashes or
 * payload bytes. The values are projected from the encrypted manifest (`backup/format.ts`), so a
 * registration never re-reads chunk files. The record is addressed by `backupId`, which makes the
 * `PUT` idempotent (a retry writes the same row).
 */
export interface BackupRegistration {
  /** Backup id (the manifest id); the server keys the registration by it. */
  readonly backupId: string
  /** Device that created the backup. */
  readonly deviceId: string
  /** Canonical ISO-8601 UTC creation timestamp from the manifest. */
  readonly createdAt: string
  /** Backup manifest format version. */
  readonly formatVersion: number
  /** Optional human-readable label; this build does not set one. */
  readonly label?: string
  /** Total entity payloads across every dataset. */
  readonly entityCount: number
  /** On-disk bytes of the union of chunk files referenced by the backup (manifest excluded). */
  readonly totalBytes: number
  readonly datasets: readonly BackupRegistrationDataset[]
}

export interface CloudTransport {
  capabilities(): Promise<CloudCapabilities>
  /**
   * Optional wire-size budget, so the engine can detect a payload that can never be sent before it
   * prepares a batch (see {@link PayloadWireBudget}). Omitted by transports that do not know their
   * server's cap (or by a decorator whose inner transport cannot report one); the engine then pushes
   * the batch as before.
   */
  payloadBudget?(): PayloadWireBudget | undefined
  push(request: PushRequest): Promise<PushResult>
  pull(request: PullRequest): Promise<PullResult>
  snapshot(request: SnapshotRequest): Promise<SnapshotResult>
  /**
   * Purges one entity from the account. Optional because older/fake transports predate the
   * endpoint: when it is absent the local tombstone still wins, and the caller reports the purge
   * as pending instead of failing the local removal. A `404` is success (the entity is already
   * gone), because a retried forget must be idempotent.
   */
  forgetEntity?(request: ForgetEntityRequest): Promise<void>
  /**
   * Stores the account's vault key escrow record (one opaque, already-encrypted blob per account).
   * Optional like `forgetEntity`: a transport (or an account server) that predates the endpoint
   * reports `unsupported`, and the escrow feature stays off instead of retrying forever. The value
   * is produced and validated by `vault/key-escrow.ts`; the transport never inspects it and never
   * adds another encryption layer.
   */
  putKeyRecord?(record: string): Promise<void>
  /**
   * Reads the account's vault key escrow record, or `null` when the account has none (`404`).
   * The record is authenticated ciphertext; callers must open it with the account password before
   * trusting any key material.
   */
  getKeyRecord?(): Promise<string | null>
  /**
   * Registers (or replaces) one backup's metadata on the account, so the platform console can list
   * it. Optional like `forgetEntity`: a transport (or an account server) that predates the endpoint
   * reports `unsupported`, and the backup simply stays local-only. The call carries no payload
   * bytes or hashes — only sizes, counts and dataset ids — and is idempotent per `backupId`.
   */
  putBackup?(record: BackupRegistration): Promise<void>
  /**
   * Removes one backup's account registration. Optional like `putBackup`; a `404` is success (the
   * registration is already gone), because a retried delete must be idempotent.
   */
  deleteBackup?(backupId: string): Promise<void>
  /**
   * Ids of the backups registered to the account (`GET /v1/data/backups`, newest first). Only the
   * ids are needed to mark the local catalog; a server without the endpoint answers `404`, which
   * maps to an empty list instead of an error.
   */
  listBackups?(): Promise<readonly string[]>
}

export type CloudErrorCode =
  | 'network'
  | 'unauthorized'
  | 'device-sequence-gap'
  | 'cursor-too-old'
  | 'unsupported'
  | 'server'
  /**
   * The local vault is locked (or not initialized), so a sync payload could not be
   * (de)crypted. Raised by a `PayloadCipher` implementation, never by the account server; it is
   * not retryable as-is, but the sync scheduler treats it as a **pause**: the loop must wait for
   * the user to unlock the vault instead of backing off as if a request had failed.
   */
  | 'vault-locked'

export class CloudTransportError extends Error {
  readonly code: CloudErrorCode
  /** When true the same request may be retried as-is. */
  readonly retryable: boolean

  constructor(code: CloudErrorCode, message: string, retryable = false) {
    super(message)
    this.name = 'CloudTransportError'
    this.code = code
    this.retryable = retryable
  }
}

/**
 * True when `error` reports that the local vault is locked, so the operation cannot succeed until
 * the user unlocks it. The sync scheduler branches on this before counting a failure.
 */
export function isVaultLockedError(error: unknown): error is CloudTransportError {
  return error instanceof CloudTransportError && error.code === 'vault-locked'
}

/**
 * True when `error` reports that the server no longer retains the changes a request is based on
 * (a `base_cursor` below the retention window, or a cursor below `min_cursor`). The sync scheduler
 * recovers by resetting local progress so the next pull rebuilds from a snapshot.
 */
export function isCursorTooOldError(error: unknown): error is CloudTransportError {
  return error instanceof CloudTransportError && error.code === 'cursor-too-old'
}
