/**
 * Lattice implementation of the `CloudTransport` port (the `/v1/data` contract of RFC §5).
 *
 * The transport is deliberately split from its HTTP client:
 *
 * - `LatticeDataTransport` is pure and receives an `HttpClient` port, so the whole wire mapping —
 *   capability gating, base64 payloads, response-shape validation and error codes — is unit-tested
 *   in plain Node against a fake client (`tests/sync-transport-scheduler.test.mts`);
 * - `createLatticeDataTransport()` is the production factory. It loads `src/main/lattice/client.ts`
 *   through a **dynamic** import, so importing this module never pulls Electron (`electron-log`,
 *   `session`, `settings`) into a plain-Node test, and the only module graph that executes the
 *   factory is the connected `@cloud` seam (`src/main/cloud/data-platform-sync.ts`). A pristine
 *   build never imports this file, so none of the `/v1/data` wire code reaches that bundle.
 *
 * Wire conventions (RFC §5.1–5.2, canonical:
 * `docs/design/2026-12-data-platform-and-editions.md`):
 * - `GET  /v1/data/capabilities` → `{ data_api_version }`; `404`/`501` mean the endpoint does not
 *   exist (the account's server is too old) and map to version `0`, not to an error;
 * - `POST /v1/data/changes:push` with `{ device_id, device_seq, changes: [...] }`;
 * - `GET  /v1/data/changes?cursor=&limit=` → the global, `seq`-dense change stream;
 * - `GET  /v1/data/snapshot?datasets=` → latest state per dataset;
 * - `DELETE /v1/data/entities/{dataset}/{entityId}` → purge one entity from the account. A `404`
 *   means the entity is already gone (a retried forget must succeed); `401`, `5xx` and network
 *   failures keep the local tombstone queued as a pending push;
 * - `PUT  /v1/data/key-record` with `{ record }` → store the account's vault key escrow record
 *   (one opaque, already-encrypted blob, at most {@link KEY_RECORD_MAX_BYTES}); `GET` returns
 *   `{ record }`, or `404` when the account has none (mapped to `null`). The transport does not
 *   encrypt or parse the record: it is authenticated ciphertext already.
 * - `PUT  /v1/data/backups/{backupId}` registers one backup's metadata (sizes, entity counts and
 *   dataset ids only — no payload or ciphertext); `DELETE` removes one registration (`404` means it
 *   is already gone, so a retried delete succeeds) and `GET /v1/data/backups` lists the account's
 *   registered backup ids (`{ items }`, `404` → no registrations). These endpoints are not sealed:
 *   the metadata is exactly what the platform console shows, and nothing payload-derived is sent.
 *
 * Payloads cross the wire as base64 of the port's payload string. The port payload is an opaque
 * string: `EncryptedCloudTransport` hands this adapter the vault AEAD envelope, while plain-Node
 * tests hand it canonical JSON. The transport encodes/decodes the bytes at the boundary and never
 * changes `payload_hash`, which both ends compute over the decoded payload. That keeps the
 * engine's integrity check independent of the transport encoding.
 *
 * The transport also reports the wire-size budget of the contract (`payloadBudget`): the server
 * validates the base64 length of every payload against {@link MAX_WIRE_PAYLOAD_BYTES} and caps the
 * whole push body at 64 MiB. The sync engine uses the reported sizes to stall a payload that can
 * never be sent and to keep one batch below {@link MAX_WIRE_PUSH_BYTES}.
 */
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'
import { isDatasetId } from '../../../../shared/data-platform/datasets.ts'
import { CloudTransportError } from '../../ports/cloud.ts'
import type {
  BackupRegistration,
  CloudCapabilities,
  CloudTransport,
  ForgetEntityRequest,
  PayloadWireBudget,
  PullRequest,
  PullResult,
  PushChange,
  PushConflict,
  PushRequest,
  PushResult,
  RemoteChange,
  SnapshotRequest,
  SnapshotResult
} from '../../ports/cloud.ts'

/** Version of the `/v1/data` contract this client speaks. */
export const DATA_API_VERSION = 1

/** Prefix of every data-platform endpoint. */
export const DATA_API_PREFIX = '/v1/data'

const ENDPOINTS = {
  capabilities: `${DATA_API_PREFIX}/capabilities`,
  push: `${DATA_API_PREFIX}/changes:push`,
  pull: `${DATA_API_PREFIX}/changes`,
  snapshot: `${DATA_API_PREFIX}/snapshot`,
  entities: `${DATA_API_PREFIX}/entities`,
  keyRecord: `${DATA_API_PREFIX}/key-record`,
  backups: `${DATA_API_PREFIX}/backups`
} as const

/** Server-side size cap of one account key record (bytes), shared with `vault/key-escrow.ts`. */
export const KEY_RECORD_MAX_BYTES = 4096

/**
 * Largest opaque payload the account server accepts for one change (wire bytes).
 *
 * Mirrors `MAX_PAYLOAD_BYTES` in the server's `/v1/data` contract (`crates/lattice-node/src/data.rs`):
 * the server validates the UTF-8 byte length of the payload string it receives, which for this
 * transport is the base64 of the port payload. Part of the wire contract, so both sides must agree.
 */
export const MAX_WIRE_PAYLOAD_BYTES = 1024 * 1024

/**
 * Largest total wire payload bytes this client puts into one push request.
 *
 * The server caps the whole push body at 64 MiB (`MAX_PUSH_BODY_BYTES`); staying well below it means
 * a burst of near-cap payloads cannot be rejected after the client sealed and encoded it. The sync
 * engine defers the remainder to the next batch instead.
 */
export const MAX_WIRE_PUSH_BYTES = 8 * 1024 * 1024

/**
 * Unpadded base64 length of `bytes` bytes: the exact wire size of {@link encodePayload}'s encoding.
 * Base64 output is ASCII, so its character count equals its UTF-8 byte count.
 */
function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4
}

// ---------------------------------------------------------------------------------------------
// HTTP port
// ---------------------------------------------------------------------------------------------

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'

export interface HttpClientRequest {
  readonly method: HttpMethod
  /** Absolute path below the account base URL; may carry a query string. */
  readonly path: string
  /** JSON request body for `POST`/`PUT`; omitted for `GET` and `DELETE`. */
  readonly body?: unknown
}

/**
 * One HTTP exchange as seen by the transport.
 *
 * `status === 0` means "no HTTP response" (DNS failure, timeout, offline); the transport maps it
 * to a retryable `network` error. Implementations should return `json: null` when the body is not
 * JSON instead of throwing.
 */
export interface HttpClientResponse {
  readonly status: number
  readonly json: unknown
}

export interface HttpClient {
  request(request: HttpClientRequest): Promise<HttpClientResponse>
}

export interface LatticeDataTransportOptions {
  readonly http: HttpClient
}

// ---------------------------------------------------------------------------------------------
// Base64 payload codec (exported for tests and for the future encryption layer)
// ---------------------------------------------------------------------------------------------

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

function isBase64(value: string): boolean {
  return value.length % 4 === 0 && BASE64_RE.test(value)
}

/** Encodes the port payload string as UTF-8 bytes in base64 for the wire. */
export function encodePayload(payload: string): string {
  return Buffer.from(payload, 'utf8').toString('base64')
}

/** Decodes a wire base64 payload back to the exact string the engine hashes and appliers parse. */
export function decodePayload(encoded: string): string {
  return Buffer.from(encoded, 'base64').toString('utf8')
}

// ---------------------------------------------------------------------------------------------
// Response parsing helpers
// ---------------------------------------------------------------------------------------------

function malformed(message: string): CloudTransportError {
  return new CloudTransportError('server', `Malformed ${DATA_API_PREFIX} response: ${message}`)
}

function asRecord(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw malformed(`${context} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

/** Reads the first defined spelling of a field; the canonical wire form is snake_case. */
function pick(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined) {
      return record[key]
    }
  }
  return undefined
}

function requiredString(
  record: Record<string, unknown>,
  context: string,
  ...keys: string[]
): string {
  const value = pick(record, ...keys)
  if (typeof value !== 'string' || value.length === 0) {
    throw malformed(`${context} must be a non-empty string (${keys.join(' / ')})`)
  }
  return value
}

function optionalString(
  record: Record<string, unknown>,
  context: string,
  ...keys: string[]
): string | undefined {
  const value = pick(record, ...keys)
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string')
    throw malformed(`${context} must be a string (${keys.join(' / ')})`)
  return value
}

function requiredNumber(
  record: Record<string, unknown>,
  context: string,
  ...keys: string[]
): number {
  const value = pick(record, ...keys)
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw malformed(`${context} must be a non-negative integer (${keys.join(' / ')})`)
  }
  return value
}

function optionalNumber(
  record: Record<string, unknown>,
  context: string,
  ...keys: string[]
): number | undefined {
  const value = pick(record, ...keys)
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw malformed(`${context} must be a non-negative integer (${keys.join(' / ')})`)
  }
  return value
}

function optionalBoolean(
  record: Record<string, unknown>,
  context: string,
  ...keys: string[]
): boolean | undefined {
  const value = pick(record, ...keys)
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean')
    throw malformed(`${context} must be a boolean (${keys.join(' / ')})`)
  return value
}

/** Missing arrays decode as empty (a server may omit an empty list), wrong types are malformed. */
function optionalStringArray(record: Record<string, unknown>, context: string): string[] {
  const value = pick(record, context)
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw malformed(`${context} must be an array of strings`)
  return value.map((entry) => {
    if (typeof entry !== 'string' || entry.length === 0) {
      throw malformed(`${context} must be an array of non-empty strings`)
    }
    return entry
  })
}

const PAYLOAD_HASH_RE = /^sha256:[0-9a-f]{64}$/i

function readPayload(
  record: Record<string, unknown>,
  context: string,
  op: 'upsert' | 'delete'
): string {
  const encoded = pick(record, 'payload', 'payload_base64')
  if (typeof encoded !== 'string') {
    throw malformed(`${context} must be a string (payload / payload_base64)`)
  }
  // A server-side tombstone (the "forget this entity" purge) carries an empty payload: the account
  // holds no key material, so it cannot produce a decryptable envelope for a delete. The engine
  // hashes the payload it is given, and `sha256("")` matches the empty-payload hash the server
  // reports, so the tombstone flows through unchanged and the applier only needs the op.
  if (op === 'delete' && encoded === '') return ''
  if (encoded.length === 0) throw malformed(`${context} must be a non-empty string (payload)`)
  // Client-side bound on every payload the account server hands back (DATA-03 hardening): the
  // server validates the same cap on push, so a larger value means a hostile/buggy account and must
  // fail closed as a `server` error instead of being decoded, applied and queued locally. The total
  // response body is bounded by the HttpClient implementation (see the DATA-03 follow-up note).
  if (encoded.length > MAX_WIRE_PAYLOAD_BYTES) {
    throw malformed(
      `${context}.payload exceeds the ${MAX_WIRE_PAYLOAD_BYTES}-byte wire payload cap`
    )
  }
  if (!isBase64(encoded)) throw malformed(`${context}.payload is not valid base64`)
  return decodePayload(encoded)
}

function readPayloadHash(
  record: Record<string, unknown>,
  context: string,
  ...keys: string[]
): string {
  const hash = requiredString(record, context, ...keys)
  if (!PAYLOAD_HASH_RE.test(hash)) {
    throw malformed(`${context} payload hash must look like 'sha256:<hex>'`)
  }
  return hash.toLowerCase()
}

function readOp(record: Record<string, unknown>, context: string): RemoteChange['op'] {
  const op = pick(record, 'op')
  if (op !== 'upsert' && op !== 'delete') {
    throw malformed(`${context}.op must be 'upsert' or 'delete'`)
  }
  return op
}

interface RemoteChangeDefaults {
  /** Dataset known from a request context (conflicts, record-shaped snapshots). */
  readonly dataset?: DatasetId
  /** Sequence known from a request context (conflict `server_cursor`). */
  readonly seq?: number
  /** Entity id known from a request context (conflicts). */
  readonly entityId?: string
  /** Payload hash field spelling for the flat conflict form of RFC §5.1. */
  readonly payloadHashKeys?: readonly string[]
  /** Default sequence for snapshot entities that do not carry one. */
  readonly defaultSeq?: number
}

function parseRemoteChange(
  raw: unknown,
  context: string,
  defaults: RemoteChangeDefaults = {}
): RemoteChange {
  const record = asRecord(raw, context)
  const dataset = defaults.dataset ?? requiredString(record, context, 'dataset')
  if (!isDatasetId(dataset)) {
    throw malformed(`${context}.dataset is not a registered dataset id: ${dataset}`)
  }
  const entityId = defaults.entityId ?? requiredString(record, context, 'entity_id', 'entityId')
  const seq =
    defaults.seq ??
    optionalNumber(record, context, 'seq') ??
    defaults.defaultSeq ??
    requiredNumber(record, context, 'seq')
  const payloadHashKeys = defaults.payloadHashKeys ?? ['payload_hash', 'payloadHash']
  const op = readOp(record, context)
  const payload = readPayload(record, context, op)
  return {
    seq,
    dataset: dataset as DatasetId,
    entityId,
    op,
    hlc: requiredString(record, context, 'hlc'),
    payload,
    payloadHash: readPayloadHash(record, context, ...payloadHashKeys)
  }
}

/** Server error bodies carry `{ code }`; used to distinguish `409 device_sequence_gap`. */
function readServerErrorCode(json: unknown): string | null {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null
  const record = json as Record<string, unknown>
  return optionalString(record, 'error body', 'code') ?? null
}

// ---------------------------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------------------------

type TransportContext =
  'capabilities' | 'push' | 'pull' | 'snapshot' | 'forget' | 'key-record' | 'backup'

export class LatticeDataTransport implements CloudTransport {
  private readonly http: HttpClient

  constructor(options: LatticeDataTransportOptions) {
    if (!options || typeof options.http?.request !== 'function') {
      throw new TypeError('LatticeDataTransport requires an HttpClient')
    }
    this.http = options.http
  }

  async capabilities(): Promise<CloudCapabilities> {
    const response = await this.send({ method: 'GET', path: ENDPOINTS.capabilities })
    // A server without the data API answers 404 (or 501 behind an older gateway). That is the
    // negotiated "version 0", not a failure: the caller keeps local features and reports
    // "server too old" instead of retrying forever.
    if (response.status === 404 || response.status === 501) return { dataApiVersion: 0 }
    if (response.status === 401) throw unauthorized('capabilities')
    this.throwForStatus(response, 'capabilities')
    const record = asRecord(response.json, 'capabilities body')
    const version = pick(record, 'data_api_version', 'dataApiVersion')
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
      throw malformed('capabilities body must contain a non-negative integer data_api_version')
    }
    return { dataApiVersion: version }
  }

  /**
   * Wire budget of the `/v1/data` contract.
   *
   * Payloads cross the wire base64-encoded (`encodePayload`), so the server's per-payload cap applies
   * to the base64 length of the port payload. Reporting it lets the sync engine stall a change that
   * can never fit instead of preparing a batch the server rejects with a non-retryable `413`.
   */
  payloadBudget(): PayloadWireBudget {
    const wireBytesForLength = (payloadBytes: number): number => base64Length(payloadBytes)
    return {
      maxPayloadBytes: MAX_WIRE_PAYLOAD_BYTES,
      maxBatchBytes: MAX_WIRE_PUSH_BYTES,
      wirePayloadBytes: (payload) => wireBytesForLength(Buffer.byteLength(payload, 'utf8')),
      wireBytesForLength
    }
  }

  async push(request: PushRequest): Promise<PushResult> {
    const body = {
      device_id: request.deviceId,
      device_seq: request.deviceSeq,
      changes: request.changes.map((change) => toWireChange(change))
    }
    const response = await this.send({ method: 'POST', path: ENDPOINTS.push, body })
    this.throwForStatus(response, 'push')
    const record = asRecord(response.json, 'push body')
    const byOpId = new Map(request.changes.map((change) => [change.opId, change]))
    const conflictsValue = pick(record, 'conflicts')
    let conflicts: PushConflict[] = []
    if (conflictsValue !== undefined && conflictsValue !== null) {
      if (!Array.isArray(conflictsValue)) throw malformed('push body.conflicts must be an array')
      conflicts = conflictsValue
        .map((entry, index) => parseConflict(entry, `push body.conflicts[${index}]`, byOpId))
        // A conflict naming an op_id that is not part of this push is stale server state (for
        // example a row left over from an earlier rejected batch). It used to fail the whole
        // response as "malformed", so the sync loop retried the same push every interval forever
        // and never advanced (seen every 5 minutes in main.log). Nothing local can be resolved for
        // it, so ignore it and keep the rest of the batch.
        .filter((conflict): conflict is PushConflict => conflict !== null)
    }
    return {
      acked: optionalStringArray(record, 'acked'),
      duplicates: optionalStringArray(record, 'duplicates'),
      conflicts,
      cursor: requiredNumber(record, 'push body', 'cursor')
    }
  }

  async pull(request: PullRequest): Promise<PullResult> {
    const path = `${ENDPOINTS.pull}?cursor=${request.cursor}&limit=${request.limit}`
    const response = await this.send({ method: 'GET', path })
    this.throwForStatus(response, 'pull')
    const record = asRecord(response.json, 'pull body')
    const changes = pick(record, 'changes')
    if (!Array.isArray(changes)) throw malformed('pull body.changes must be an array')
    const cursor = requiredNumber(record, 'pull body', 'cursor')
    return {
      changes: changes.map((entry, index) =>
        parseRemoteChange(entry, `pull body.changes[${index}]`)
      ),
      cursor,
      hasMore: optionalBoolean(record, 'pull body', 'has_more', 'hasMore') ?? false,
      // A server that omits `min_cursor` reports "no retention limit": never force a snapshot.
      minCursor: optionalNumber(record, 'pull body', 'min_cursor', 'minCursor') ?? cursor + 1
    }
  }

  async snapshot(request: SnapshotRequest): Promise<SnapshotResult> {
    // Dataset ids are registry constants (lowercase words, dots and dashes), so a comma-separated
    // list needs no escaping; the field name is plural per the client contract.
    const path = `${ENDPOINTS.snapshot}?datasets=${request.datasets.join(',')}`
    const response = await this.send({ method: 'GET', path })
    this.throwForStatus(response, 'snapshot')
    const record = asRecord(response.json, 'snapshot body')
    return {
      entities: parseSnapshotEntities(pick(record, 'entities', 'datasets')),
      cursor: requiredNumber(record, 'snapshot body', 'cursor')
    }
  }

  /**
   * Purges one entity from the account. Both path segments are URL-encoded even though a dataset id
   * and a UUID normally need no escaping: the caller-supplied entity id must never be able to
   * reshape the path. `404` is success because the endpoint is idempotent (the entity is gone).
   */
  async forgetEntity(request: ForgetEntityRequest): Promise<void> {
    const path = `${ENDPOINTS.entities}/${encodeURIComponent(request.dataset)}/${encodeURIComponent(
      request.entityId
    )}`
    const response = await this.send({ method: 'DELETE', path })
    if (response.status === 404) return
    this.throwForStatus(response, 'forget')
  }

  /**
   * Stores the account's vault key escrow record (`PUT /v1/data/key-record`).
   *
   * The value is opaque authenticated ciphertext produced by `vault/key-escrow.ts`; it is stored
   * verbatim and never parsed here. The endpoint replaces an existing record, so the caller (the
   * data-platform service) checks `getKeyRecord()` first and never overwrites an escrow silently.
   * Size is validated client-side too so an over-limit record fails before the request.
   */
  async putKeyRecord(record: string): Promise<void> {
    if (typeof record !== 'string' || record.length === 0) {
      throw malformed('key record must be a non-empty string')
    }
    if (Buffer.byteLength(record, 'utf8') > KEY_RECORD_MAX_BYTES) {
      throw malformed(`key record exceeds ${KEY_RECORD_MAX_BYTES} bytes`)
    }
    const response = await this.send({
      method: 'PUT',
      path: ENDPOINTS.keyRecord,
      body: { record }
    })
    this.throwForStatus(response, 'key-record')
  }

  /**
   * Reads the account's vault key escrow record (`GET /v1/data/key-record`).
   *
   * `404` means the account has no record yet and is reported as `null` (a normal state, not an
   * error), which is how the service decides whether to create the record after a sign-in.
   */
  async getKeyRecord(): Promise<string | null> {
    const response = await this.send({ method: 'GET', path: ENDPOINTS.keyRecord })
    if (response.status === 404) return null
    this.throwForStatus(response, 'key-record')
    const record = asRecord(response.json, 'key-record body')
    const value = requiredString(record, 'key-record body', 'record')
    if (Buffer.byteLength(value, 'utf8') > KEY_RECORD_MAX_BYTES) {
      throw malformed(`key record body.record exceeds ${KEY_RECORD_MAX_BYTES} bytes`)
    }
    return value
  }

  /**
   * Registers one backup's metadata (`PUT /v1/data/backups/{backupId}`).
   *
   * The body is the fixed server contract in snake_case. It carries no payload bytes, entity ids or
   * chunk hashes: the console only shows what was backed up, how many entities and how many bytes.
   * The endpoint is idempotent per backup id, so a retried registration is safe.
   */
  async putBackup(record: BackupRegistration): Promise<void> {
    if (typeof record?.backupId !== 'string' || record.backupId.length === 0) {
      throw malformed('backup registration must carry a non-empty backup id')
    }
    if (!Array.isArray(record.datasets)) {
      throw malformed('backup registration must carry a dataset list')
    }
    const body = {
      device_id: record.deviceId,
      created_at: record.createdAt,
      format_version: record.formatVersion,
      ...(record.label !== undefined ? { label: record.label } : {}),
      entity_count: record.entityCount,
      total_bytes: record.totalBytes,
      datasets: record.datasets.map((dataset) => ({
        dataset: dataset.dataset,
        entities: dataset.entities,
        bytes: dataset.bytes
      }))
    }
    const response = await this.send({
      method: 'PUT',
      path: `${ENDPOINTS.backups}/${encodeURIComponent(record.backupId)}`,
      body
    })
    this.throwForStatus(response, 'backup')
  }

  /**
   * Removes one backup's account registration (`DELETE /v1/data/backups/{backupId}`).
   *
   * `404` is success: the registration is already gone, and a retried delete (or one for a backup
   * whose registration never reached the server) must not fail the local delete.
   */
  async deleteBackup(backupId: string): Promise<void> {
    if (typeof backupId !== 'string' || backupId.length === 0) {
      throw malformed('backup id must be a non-empty string')
    }
    const response = await this.send({
      method: 'DELETE',
      path: `${ENDPOINTS.backups}/${encodeURIComponent(backupId)}`
    })
    if (response.status === 404) return
    this.throwForStatus(response, 'backup')
  }

  /**
   * Lists the backup ids registered to the account (`GET /v1/data/backups`).
   *
   * Only the ids are projected: that is all the catalog needs to mark a backup as registered. A
   * server without the endpoint (or an account with no registrations) answers `404`/`501` or omits
   * `items`, which all mean "no registered backups" rather than an error.
   */
  async listBackups(): Promise<readonly string[]> {
    const response = await this.send({ method: 'GET', path: ENDPOINTS.backups })
    if (response.status === 404 || response.status === 501) return []
    this.throwForStatus(response, 'backup')
    const record = asRecord(response.json, 'backup list body')
    const items = pick(record, 'items')
    if (items === undefined || items === null) return []
    if (!Array.isArray(items)) throw malformed('backup list body.items must be an array')
    return items.map((entry, index) => {
      const context = `backup list body.items[${index}]`
      const item = asRecord(entry, context)
      return requiredString(item, context, 'backup_id', 'backupId', 'id')
    })
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────────────

  private async send(request: HttpClientRequest): Promise<HttpClientResponse> {
    try {
      return await this.http.request(request)
    } catch (error) {
      if (error instanceof CloudTransportError) throw error
      throw new CloudTransportError(
        'network',
        `The Lattice data API request failed (${request.method} ${request.path}): ${errorMessage(error)}`,
        true
      )
    }
  }

  private throwForStatus(response: HttpClientResponse, context: TransportContext): void {
    const { status } = response
    if (status >= 200 && status < 300) return
    const code = readServerErrorCode(response.json)
    if (status === 401) throw unauthorized(context)
    if (status === 409) {
      if (code === 'device_sequence_gap' || code === 'device-sequence-gap') {
        // Retryable: the client replays the persisted batch with the missing device sequence.
        throw new CloudTransportError(
          'device-sequence-gap',
          `The account rejected the ${context} batch out of order (device sequence gap)`,
          true
        )
      }
      if (code === 'cursor_too_old' || code === 'cursor-too-old') {
        throw new CloudTransportError(
          'cursor-too-old',
          `The ${context} cursor is older than the retained change history`
        )
      }
      throw new CloudTransportError(
        'server',
        `The ${context} request was rejected with HTTP 409${code ? ` (${code})` : ''}`
      )
    }
    if (status === 404 || status === 501) {
      throw new CloudTransportError(
        'unsupported',
        `The account does not support the data API (HTTP ${status})`
      )
    }
    // 0 = no HTTP response (offline/timeout); 408/429 and 5xx are transient by nature.
    if (status === 0 || status === 408 || status === 429 || status >= 500) {
      throw new CloudTransportError(
        'network',
        `The Lattice data API is unreachable or failed (${context}, HTTP ${status})`,
        true
      )
    }
    throw new CloudTransportError(
      'server',
      `The ${context} request failed with HTTP ${status}${code ? ` (${code})` : ''}`
    )
  }
}

function unauthorized(context: TransportContext): CloudTransportError {
  return new CloudTransportError(
    'unauthorized',
    `The Lattice account rejected the ${context} request (HTTP 401); sign in again`
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function toWireChange(change: PushChange): Record<string, unknown> {
  return {
    op_id: change.opId,
    dataset: change.dataset,
    entity_id: change.entityId,
    op: change.op,
    base_cursor: change.baseCursor,
    hlc: change.hlc,
    payload: encodePayload(change.payload),
    payload_hash: change.payloadHash
  }
}

/**
 * Parses one conflict.
 *
 * The preferred shape nests the account's current version (`remote`, a full change); the RFC §5.1
 * sketch lists a flat `{ op_id, entity_id, server_cursor, server_payload_hash }` form, which omits
 * the fields the merge policy needs. The flat form is accepted when it also carries `hlc` and
 * `payload`; otherwise the server is reported as malformed with an explicit message, because
 * guessing the account HLC could resolve an LWW conflict the wrong way.
 *
 * Returns `null` for a conflict that names no change of this push (stale server state): the caller
 * ignores it instead of failing the whole response.
 */
function parseConflict(
  raw: unknown,
  context: string,
  byOpId: ReadonlyMap<string, PushChange>
): PushConflict | null {
  const record = asRecord(raw, context)
  const opId = requiredString(record, context, 'op_id', 'opId')
  const local = byOpId.get(opId)
  if (!local) return null
  const entityId = optionalString(record, context, 'entity_id', 'entityId') ?? local.entityId
  if (entityId !== local.entityId) {
    throw malformed(`${context} names a different entity than the pushed change: ${entityId}`)
  }
  const serverCursor = requiredNumber(record, context, 'server_cursor', 'serverCursor')
  const nested = pick(record, 'remote')
  let remote: RemoteChange
  if (nested !== undefined && nested !== null) {
    remote = parseRemoteChange(nested, `${context}.remote`, {
      dataset: local.dataset,
      entityId,
      seq: serverCursor
    })
  } else {
    if (pick(record, 'hlc') === undefined || pick(record, 'payload') === undefined) {
      throw malformed(
        `${context} does not carry the account's current version (hlc, payload and payload_hash ` +
          'are required to resolve a conflict)'
      )
    }
    remote = parseRemoteChange(record, context, {
      dataset: local.dataset,
      entityId,
      seq: serverCursor,
      payloadHashKeys: ['server_payload_hash', 'serverPayloadHash', 'payload_hash', 'payloadHash']
    })
  }
  if (remote.entityId !== entityId) {
    throw malformed(`${context}.remote names a different entity: ${remote.entityId}`)
  }
  return { opId, dataset: local.dataset, entityId, remote }
}

/**
 * Snapshot entities arrive either as a record `{ "<dataset>": [change, …] }` (canonical: it keeps
 * the grouping explicit) or as a flat array of changes that each name their dataset.
 * Snapshot entries do not need a `seq` (they are current state, not stream positions); it defaults
 * to 0, which no code path uses for snapshot application.
 */
function parseSnapshotEntities(raw: unknown): Readonly<Record<string, readonly RemoteChange[]>> {
  const entities: Record<string, RemoteChange[]> = {}
  if (raw === undefined || raw === null) return entities
  if (Array.isArray(raw)) {
    raw.forEach((entry, index) => {
      const change = parseRemoteChange(entry, `snapshot body.entities[${index}]`, { defaultSeq: 0 })
      const list = entities[change.dataset]
      if (list) list.push(change)
      else entities[change.dataset] = [change]
    })
    return entities
  }
  const record = asRecord(raw, 'snapshot body.entities')
  for (const [dataset, list] of Object.entries(record)) {
    if (!isDatasetId(dataset)) {
      throw malformed(`snapshot body.entities has an unknown dataset id: ${dataset}`)
    }
    if (!Array.isArray(list)) {
      throw malformed(`snapshot body.entities["${dataset}"] must be an array`)
    }
    entities[dataset] = list.map((entry, index) =>
      parseRemoteChange(entry, `snapshot body.entities["${dataset}"][${index}]`, {
        dataset: dataset as DatasetId,
        defaultSeq: 0
      })
    )
  }
  return entities
}

// ---------------------------------------------------------------------------------------------
// Production factory (connected seam only)
// ---------------------------------------------------------------------------------------------

/** Maps a `LatticeApiError` to the `{ status, json }` shape the transport understands. */
function httpResponseFromLatticeError(error: {
  readonly status: number
  readonly code: string
  readonly message: string
  readonly details?: unknown
}): HttpClientResponse {
  const json = {
    code: error.code,
    message: error.message,
    ...(error.details !== undefined ? { details: error.details } : {})
  }
  if (error.status > 0) return { status: error.status, json }
  // A Lattice client "not signed in / login expired" error carries no HTTP status; expose it as
  // 401 so the transport's public error code is `unauthorized` instead of a generic network error.
  if (error.code === 'AUTH_REQUIRED' || error.code === 'AUTH_FAIL') {
    return { status: 401, json }
  }
  // NETWORK / TIMEOUT / any other client-side failure: no HTTP response.
  return { status: 0, json: null }
}

/**
 * Builds the production transport over the Lattice client.
 *
 * Async because the Lattice client is loaded with a dynamic `import()` (see the module comment):
 * that keeps this module importable by plain-Node tests while still living in the connected
 * module graph. Only `src/main/cloud/data-platform-sync.ts` calls this.
 */
export async function createLatticeDataTransport(): Promise<LatticeDataTransport> {
  const client = await import('../../../lattice/client.ts')
  const http: HttpClient = {
    async request({ method, path, body }) {
      try {
        // Bind both halves of the lattice client explicitly: the token refresh decides whether the
        // account is usable at all (`AUTH_REQUIRED` -> unauthorized), and `latticeRequest` handles
        // Authorization + a single 401 refresh/retry.
        await client.ensureLatticeAccessToken()
        const json = await client.latticeRequest<unknown>(path, { method, body })
        return { status: 200, json }
      } catch (error) {
        if (error instanceof client.LatticeApiError) {
          return httpResponseFromLatticeError(error)
        }
        throw error
      }
    }
  }
  return new LatticeDataTransport({ http })
}
