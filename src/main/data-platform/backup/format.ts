/**
 * Backup format v1: manifest, chunk envelopes, content addressing and associated data.
 *
 * On-disk layout of one backup store (`rootDir`, for example `<userData>/backups`):
 *
 * ```
 * <rootDir>/
 *   <backup-id>/manifest.json.enc               encrypted, authenticated manifest (one per backup)
 *   chunks/<sha256-prefix>/<sha256>.bin         encrypted, content-addressed chunks (shared store)
 * ```
 *
 * The chunk files live in one store-level directory rather than inside each backup directory because
 * identical plaintext must be stored once across every backup ("incremental in bytes", RFC §9).
 * Each backup's manifest is the only thing that is per-backup; it lists the chunk hashes it
 * references, so deleting a backup never deletes chunks another backup still needs and
 * `garbageCollect()` can remove exactly the chunks no manifest references any more.
 *
 * Manifest (the JSON that is encrypted into `manifest.json.enc`):
 *
 * ```json
 * {
 *   "format": "rytenbench.backup",
 *   "version": 1,
 *   "id": "<backup id>",
 *   "createdAt": "<ISO-8601 UTC>",
 *   "cursor": 42,
 *   "datasets": [{
 *     "id": "notes.documents",
 *     "entities": 2,
 *     "entityIds": ["doc-a", "doc-b"],
 *     "bytesUncompressed": 1234,
 *     "bytesStored": 2345,
 *     "chunks": ["<sha256>", "<sha256>"]
 *   }],
 *   "totalStoredBytes": 2345,
 *   "totalUncompressedBytes": 1234
 * }
 * ```
 *
 * `entityIds` and `chunks` are parallel ordered arrays (one chunk per entity payload), which lets
 * restore return entity ids in the original order without storing a second index. One chunk per
 * entity keeps the AAD binding exact: a chunk is always attributable to one dataset + entity.
 *
 * Every byte count is derived from the bytes actually persisted: `bytesUncompressed` is the
 * plaintext length, `bytesStored` is the on-disk size of the unique chunk files a dataset
 * references. `totalStoredBytes` is the size of the union across datasets, so when one payload
 * appears in two datasets it is counted once in the total (and once in each dataset's own figure).
 * The encrypted manifest file itself is not counted in `storedBytes`.
 *
 * Chunk file (`<sha256>.bin`), a small JSON wrapper around the vault payload envelope:
 *
 * ```json
 * { "format": "rytenbench.backup.chunk", "version": 1,
 *   "aad": "<associated data used when the chunk was sealed>",
 *   "data": "v1.<base64url nonce>.<base64url ciphertext||tag>",
 *   "kind": "utf8" | "bytes" }
 * ```
 *
 * The content address is `sha256(plaintext)`, so a chunk is identifiable without the key. The
 * wrapper records the AAD because the AAD binds the backup id, dataset id and entity id at write
 * time, while a deduplicated chunk may be referenced later by a different backup/dataset/entity;
 * keeping the AAD next to the ciphertext lets every reference decrypt the same file while still
 * authenticating the exact context in which it was sealed. The AAD is public by design (AEAD
 * associated data is never secret) and contains no payload bytes.
 */
import { createHash } from 'node:crypto'
import { BackupError } from './errors.ts'

/** Manifest format id; a different format (not version) must never share the same backup store. */
export const BACKUP_FORMAT = 'rytenbench.backup'
/** Manifest format version understood by this build. */
export const BACKUP_FORMAT_VERSION = 1
/** Chunk wrapper format id. */
export const BACKUP_CHUNK_FORMAT = 'rytenbench.backup.chunk'
/** Chunk wrapper format version understood by this build. */
export const BACKUP_CHUNK_FORMAT_VERSION = 1
/** AAD format id for the encrypted manifest (not the same as the payload envelope AAD). */
export const BACKUP_MANIFEST_AAD_FORMAT = 'rytenbench.backup.manifest'

/** Store-level directory that holds the shared content-addressed chunk files (reserved id). */
export const CHUNKS_DIR_NAME = 'chunks'
/** File name of the encrypted manifest inside a backup directory. */
export const MANIFEST_FILE_NAME = 'manifest.json.enc'
/** Marker file inside a backup directory that keeps the backup from automatic retention. */
export const PIN_MARKER_FILE_NAME = 'pinned'
/** Suffix of the staging directory used while a backup is being created. */
export const STAGING_SUFFIX = '.tmp'
/** Suffix of a content-addressed chunk file. */
export const CHUNK_FILE_SUFFIX = '.bin'
/** sha256 content addresses are lowercase hex. */
export const CHUNK_HASH_RE = /^[0-9a-f]{64}$/
/** Upper bound for an entity id accepted in a manifest. */
export const MAX_ENTITY_ID_LENGTH = 512
/** Upper bound for the encrypted manifest; the real file is orders of magnitude smaller. */
export const MAX_MANIFEST_BYTES = 16 * 1024 * 1024

const BACKUP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const DATASET_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const ENVELOPE_RE = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

/** A payload accepted by `create()` and returned by `restore()`. */
export type BackupPayload = string | Uint8Array
/** How the payload bytes were produced; recorded per chunk so restore can reproduce the input shape. */
export type ChunkPayloadKind = 'utf8' | 'bytes'

export interface BackupEntityInput {
  /** Stable entity identity (the data platform's `sync_id`), preserved verbatim by restore. */
  readonly entityId: string
  readonly payload: BackupPayload
}

export interface BackupDatasetInput {
  /** Dataset id from the shared registry (`notes.documents`, ...). */
  readonly id: string
  readonly entities: readonly BackupEntityInput[]
}

export interface BackupCreateInput {
  /** Datasets and entities to snapshot; the order is preserved by `restore()`. */
  readonly datasets: readonly BackupDatasetInput[]
  /** Server cursor the snapshot was taken at; 0 when the device is offline. */
  readonly cursor: number
}

/** One dataset record inside the encrypted manifest. */
export interface BackupDatasetManifest {
  readonly id: string
  /** Number of entity payloads in this dataset. */
  readonly entities: number
  /** Entity ids in payload order; parallel to `chunks`. */
  readonly entityIds: readonly string[]
  /** Sum of plaintext payload bytes (including duplicate payloads). */
  readonly bytesUncompressed: number
  /** Sum of on-disk sizes of the unique chunk files this dataset references. */
  readonly bytesStored: number
  /** Chunk content address per entity; parallel to `entityIds` (duplicates are shared chunks). */
  readonly chunks: readonly string[]
}

/** The decrypted backup manifest (format v1). */
export interface BackupManifest {
  readonly format: typeof BACKUP_FORMAT
  readonly version: typeof BACKUP_FORMAT_VERSION
  readonly id: string
  readonly createdAt: string
  readonly cursor: number
  readonly datasets: readonly BackupDatasetManifest[]
  /** Size of the union of chunk files referenced by the whole backup (deduplicated). */
  readonly totalStoredBytes: number
  /** Sum of every plaintext payload byte in the backup. */
  readonly totalUncompressedBytes: number
}

/** Parsed wrapper of one `chunks/<prefix>/<hash>.bin` file. */
export interface BackupChunkRecord {
  readonly aad: string
  /** Vault payload envelope string (`v1.<nonce>.<ciphertext||tag>`). */
  readonly data: string
  readonly kind: ChunkPayloadKind
}

/** True when `value` is a single safe backup path segment generated by the backup manager. */
export function isSafeBackupId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (!BACKUP_ID_RE.test(value)) return false
  // A single path segment must not be able to resolve anywhere but inside the store.
  if (value.includes('..')) return false
  // A backup id must never collide with the staging directory pattern or the shared chunk tree.
  if (value.endsWith(STAGING_SUFFIX)) return false
  if (value === CHUNKS_DIR_NAME) return false
  return true
}

/** Validates a backup id and throws `unsafe-path` when it is not a safe single path segment. */
export function assertSafeBackupId(value: unknown, context = 'backup id'): string {
  if (!isSafeBackupId(value)) {
    throw new BackupError(
      'unsafe-path',
      `Unsafe ${context}: expected a single safe path segment, received ${JSON.stringify(value)}`
    )
  }
  return value
}

/** True when `value` is a dataset id that can appear in a manifest. */
export function isSafeDatasetId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (!DATASET_ID_RE.test(value)) return false
  return !value.includes('..')
}

/**
 * True when the string contains a C0 control character or DEL. Entity ids end up in AAD and in the
 * encrypted manifest, so control characters are rejected instead of being silently carried around.
 */
function containsControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/** True when `value` is an entity id that can appear in a manifest. */
export function isSafeEntityId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false
  if (value.length > MAX_ENTITY_ID_LENGTH) return false
  return !containsControlCharacters(value)
}

/** True when `value` is a lowercase sha256 content address. */
export function isChunkHash(value: unknown): value is string {
  return typeof value === 'string' && CHUNK_HASH_RE.test(value)
}

/** sha256 of the plaintext bytes, lowercase hex; this is the chunk's content address. */
export function hashChunk(plaintext: Uint8Array): string {
  return createHash('sha256').update(plaintext).digest('hex')
}

/** Resolves the chunk file path relative to the chunk store root for a content address. */
export function chunkRelativePath(hash: string): string {
  if (!isChunkHash(hash)) throw new BackupError('unsafe-path', 'Invalid backup chunk hash')
  return `${hash.slice(0, 2)}/${hash}${CHUNK_FILE_SUFFIX}`
}

/** AAD of the encrypted manifest: binds the manifest envelope to exactly one backup id. */
export function manifestAad(backupId: string): string {
  return JSON.stringify({
    format: BACKUP_MANIFEST_AAD_FORMAT,
    version: BACKUP_FORMAT_VERSION,
    backupId
  })
}

/**
 * AAD of one chunk: binds the ciphertext to the backup id, dataset id and entity id it was sealed
 * for, plus the plaintext content address. Stored in the chunk wrapper so deduplicated references
 * can still authenticate the original seal context.
 */
export function chunkAad(input: {
  readonly backupId: string
  readonly datasetId: string
  readonly entityId: string
  readonly hash: string
}): string {
  return JSON.stringify({
    format: BACKUP_CHUNK_FORMAT,
    version: BACKUP_CHUNK_FORMAT_VERSION,
    backupId: input.backupId,
    datasetId: input.datasetId,
    entityId: input.entityId,
    hash: input.hash
  })
}

/**
 * Validates the stored AAD of a chunk before the AEAD is opened. `backupId`/`datasetId`/`entityId`
 * may belong to the backup that first wrote a deduplicated chunk, so only the format and the
 * content address are required to match. Throws `chunk-corrupt` for malformed AAD.
 */
export function validateChunkAad(aad: string, expectedHash: string): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(aad)
  } catch {
    throw new BackupError('chunk-corrupt', 'Backup chunk AAD is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BackupError('chunk-corrupt', 'Backup chunk AAD is not an object')
  }
  const record = parsed as Record<string, unknown>
  if (record['format'] !== BACKUP_CHUNK_FORMAT) {
    throw new BackupError('chunk-corrupt', 'Backup chunk AAD has an unexpected format')
  }
  if (record['version'] !== BACKUP_CHUNK_FORMAT_VERSION) {
    throw new BackupError('chunk-corrupt', 'Backup chunk AAD has an unsupported version')
  }
  if (record['hash'] !== expectedHash) {
    throw new BackupError('chunk-corrupt', 'Backup chunk AAD is bound to a different content hash')
  }
  if (!isSafeBackupId(record['backupId'])) {
    throw new BackupError('chunk-corrupt', 'Backup chunk AAD has an unsafe backup id')
  }
  if (!isSafeDatasetId(record['datasetId'])) {
    throw new BackupError('chunk-corrupt', 'Backup chunk AAD has an unsafe dataset id')
  }
  if (!isSafeEntityId(record['entityId'])) {
    throw new BackupError('chunk-corrupt', 'Backup chunk AAD has an unsafe entity id')
  }
}

/** Normalises a payload to bytes plus the kind recorded in the chunk wrapper. */
export function payloadBytes(payload: unknown): { bytes: Buffer; kind: ChunkPayloadKind } {
  if (typeof payload === 'string') {
    return { bytes: Buffer.from(payload, 'utf8'), kind: 'utf8' }
  }
  if (payload instanceof Uint8Array) {
    return { bytes: Buffer.from(payload), kind: 'bytes' }
  }
  throw new BackupError(
    'invalid-argument',
    'A backup entity payload must be a string or a Uint8Array'
  )
}

/** Serialises the chunk wrapper. The key order is fixed so the file is deterministic. */
export function encodeChunkFile(record: BackupChunkRecord): Buffer {
  return Buffer.from(
    JSON.stringify({
      format: BACKUP_CHUNK_FORMAT,
      version: BACKUP_CHUNK_FORMAT_VERSION,
      aad: record.aad,
      data: record.data,
      kind: record.kind
    }),
    'utf8'
  )
}

/** Parses and validates a chunk wrapper; structural problems are `chunk-corrupt`. */
export function parseChunkFile(bytes: Uint8Array): BackupChunkRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString('utf8'))
  } catch {
    throw new BackupError('chunk-corrupt', 'Backup chunk file is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BackupError('chunk-corrupt', 'Backup chunk file is not an object')
  }
  const record = parsed as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!['format', 'version', 'aad', 'data', 'kind'].includes(key)) {
      throw new BackupError('chunk-corrupt', `Backup chunk file has unknown field "${key}"`)
    }
  }
  if (record['format'] !== BACKUP_CHUNK_FORMAT) {
    throw new BackupError('chunk-corrupt', 'Backup chunk file has an unexpected format')
  }
  if (record['version'] !== BACKUP_CHUNK_FORMAT_VERSION) {
    throw new BackupError('chunk-corrupt', 'Backup chunk file has an unsupported version')
  }
  const aad = record['aad']
  if (typeof aad !== 'string' || aad.length === 0) {
    throw new BackupError('chunk-corrupt', 'Backup chunk file is missing its associated data')
  }
  const data = record['data']
  if (typeof data !== 'string' || !ENVELOPE_RE.test(data)) {
    throw new BackupError('chunk-corrupt', 'Backup chunk file has an invalid payload envelope')
  }
  const kind = record['kind']
  if (kind !== 'utf8' && kind !== 'bytes') {
    throw new BackupError('chunk-corrupt', 'Backup chunk file has an invalid payload kind')
  }
  return { aad, data, kind }
}

/** Serialises the manifest with a fixed key order (the file is then sealed by the caller). */
export function serializeManifest(manifest: BackupManifest): string {
  return JSON.stringify({
    format: manifest.format,
    version: manifest.version,
    id: manifest.id,
    createdAt: manifest.createdAt,
    cursor: manifest.cursor,
    datasets: manifest.datasets.map((dataset) => ({
      id: dataset.id,
      entities: dataset.entities,
      entityIds: [...dataset.entityIds],
      bytesUncompressed: dataset.bytesUncompressed,
      bytesStored: dataset.bytesStored,
      chunks: [...dataset.chunks]
    })),
    totalStoredBytes: manifest.totalStoredBytes,
    totalUncompressedBytes: manifest.totalUncompressedBytes
  })
}

function invalidManifest(reason: string): never {
  throw new BackupError('backup-invalid', `Invalid backup manifest: ${reason}`)
}

function readNonNegativeInteger(
  record: Record<string, unknown>,
  field: string,
  context: string
): number {
  const value = record[field]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    invalidManifest(`${context} field "${field}" must be a non-negative safe integer`)
  }
  return value
}

function assertExactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  context: string
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) invalidManifest(`${context} has unknown field "${key}"`)
  }
}

function readEntityIds(value: unknown, expectedCount: number, context: string): string[] {
  if (!Array.isArray(value)) invalidManifest(`${context} entityIds must be an array`)
  if (value.length !== expectedCount) {
    invalidManifest(`${context} entityIds must have one entry per entity`)
  }
  const ids: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!isSafeEntityId(entry)) invalidManifest(`${context} contains an unsafe entity id`)
    if (seen.has(entry as string)) invalidManifest(`${context} contains a duplicate entity id`)
    seen.add(entry as string)
    ids.push(entry as string)
  }
  return ids
}

function readChunks(value: unknown, expectedCount: number, context: string): string[] {
  if (!Array.isArray(value)) invalidManifest(`${context} chunks must be an array`)
  if (value.length !== expectedCount) {
    invalidManifest(`${context} chunks must have one content address per entity`)
  }
  const chunks: string[] = []
  for (const entry of value) {
    if (!isChunkHash(entry)) {
      // A chunk hash becomes a path segment under the chunk store; reject anything else here.
      throw new BackupError(
        'unsafe-path',
        `Unsafe chunk content address in ${context}: expected a sha256 hash`
      )
    }
    chunks.push(entry)
  }
  return chunks
}

/**
 * Parses and validates an already-decrypted manifest. Structural problems fail with
 * `backup-invalid`, an unsupported version with `unsupported-version`, and ids that could escape
 * the store with `unsafe-path`. Unknown fields are rejected so a future format bump is explicit.
 */
export function parseManifest(text: string): BackupManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    invalidManifest('it is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    invalidManifest('it must be a JSON object')
  }
  const record = parsed as Record<string, unknown>
  if (record['version'] !== BACKUP_FORMAT_VERSION) {
    const version = record['version']
    throw new BackupError(
      'unsupported-version',
      `Unsupported backup manifest version ${String(version)}; this build supports version ${BACKUP_FORMAT_VERSION}`
    )
  }
  if (record['format'] !== BACKUP_FORMAT) {
    invalidManifest(`expected format "${BACKUP_FORMAT}"`)
  }
  assertExactKeys(
    record,
    [
      'format',
      'version',
      'id',
      'createdAt',
      'cursor',
      'datasets',
      'totalStoredBytes',
      'totalUncompressedBytes'
    ],
    'manifest'
  )
  const id = record['id']
  if (!isSafeBackupId(id)) {
    throw new BackupError(
      'unsafe-path',
      'Unsafe backup id in manifest: expected a single safe path segment'
    )
  }
  const createdAt = record['createdAt']
  if (typeof createdAt !== 'string' || !ISO_UTC_RE.test(createdAt)) {
    invalidManifest('createdAt must be a canonical ISO-8601 UTC timestamp')
  }
  const createdAtMs = Date.parse(createdAt as string)
  if (!Number.isFinite(createdAtMs) || new Date(createdAtMs).toISOString() !== createdAt) {
    invalidManifest('createdAt is not a real timestamp')
  }
  const cursor = readNonNegativeInteger(record, 'cursor', 'manifest')
  const datasetsValue = record['datasets']
  if (!Array.isArray(datasetsValue)) invalidManifest('datasets must be an array')

  const datasets: BackupDatasetManifest[] = []
  const seenDatasetIds = new Set<string>()
  for (const entry of datasetsValue) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      invalidManifest('every dataset entry must be an object')
    }
    const dataset = entry as Record<string, unknown>
    const datasetId = dataset['id']
    if (!isSafeDatasetId(datasetId)) {
      throw new BackupError(
        'unsafe-path',
        'Unsafe dataset id in manifest: expected a safe dataset identifier'
      )
    }
    const context = `dataset "${datasetId}"`
    assertExactKeys(
      dataset,
      ['id', 'entities', 'entityIds', 'bytesUncompressed', 'bytesStored', 'chunks'],
      context
    )
    if (seenDatasetIds.has(datasetId as string)) {
      invalidManifest(`duplicate ${context}`)
    }
    seenDatasetIds.add(datasetId as string)
    const entities = readNonNegativeInteger(dataset, 'entities', context)
    const entityIds = readEntityIds(dataset['entityIds'], entities, context)
    const chunks = readChunks(dataset['chunks'], entities, context)
    const bytesUncompressed = readNonNegativeInteger(dataset, 'bytesUncompressed', context)
    const bytesStored = readNonNegativeInteger(dataset, 'bytesStored', context)
    datasets.push({
      id: datasetId as string,
      entities,
      entityIds,
      bytesUncompressed,
      bytesStored,
      chunks
    })
  }

  const totalStoredBytes = readNonNegativeInteger(record, 'totalStoredBytes', 'manifest')
  const totalUncompressedBytes = readNonNegativeInteger(
    record,
    'totalUncompressedBytes',
    'manifest'
  )
  let expectedUncompressed = 0
  let sumStored = 0
  for (const dataset of datasets) {
    expectedUncompressed += dataset.bytesUncompressed
    sumStored += dataset.bytesStored
  }
  if (expectedUncompressed !== totalUncompressedBytes) {
    invalidManifest('totalUncompressedBytes does not equal the sum of the datasets')
  }
  // The union across datasets can only be smaller than the per-dataset sums (dedupe), never larger.
  if (totalStoredBytes > sumStored) {
    invalidManifest('totalStoredBytes is larger than the sum of the datasets')
  }
  if (!Number.isSafeInteger(expectedUncompressed) || !Number.isSafeInteger(sumStored)) {
    invalidManifest('the manifest byte counts overflow')
  }
  // Empty datasets carry no chunk bytes; a non-empty dataset must reference at least one chunk.
  for (const dataset of datasets) {
    if (dataset.entities > 0 && dataset.chunks.length === 0) {
      invalidManifest(`dataset "${dataset.id}" has entities but no chunks`)
    }
    if (dataset.entities > 0 && dataset.bytesStored === 0) {
      invalidManifest(`dataset "${dataset.id}" has entities but occupies no stored bytes`)
    }
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_FORMAT_VERSION,
    id: id as string,
    createdAt: createdAt as string,
    cursor,
    datasets,
    totalStoredBytes,
    totalUncompressedBytes
  }
}
