/**
 * Change records: the unit the data platform stores locally and sends to the account.
 *
 * A change is immutable once appended. `op_id` is its idempotency key (retries reuse it), `hlc`
 * orders it against concurrent edits, and `payload_hash` lets both ends detect truncation or
 * tampering without decoding the payload.
 */
import { createHash, randomUUID } from 'node:crypto'
import { getDataset, type DatasetId } from '../../../shared/data-platform/datasets.ts'

export type ChangeOp = 'upsert' | 'delete'

/** Lifecycle of an outbox row: pending → inflight → acked (or back to pending on a retry). */
export type ChangeState = 'pending' | 'inflight' | 'acked'

export interface ChangeInput {
  dataset: DatasetId
  entityId: string
  op: ChangeOp
  /** Server cursor the edit was based on; 0 for a new entity or an offline-first edit. */
  baseCursor?: number
  hlc: string
  /**
   * Canonical payload string. It stays plaintext in the local outbox; the cloud transport
   * decorator seals it into a vault envelope on the wire.
   */
  payload: string
  opId?: string
}

export interface ChangeRecord {
  opId: string
  dataset: DatasetId
  entityId: string
  op: ChangeOp
  baseCursor: number
  hlc: string
  payload: string
  payloadHash: string
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

/**
 * Serialises a JSON value with object keys sorted recursively, so two devices that build the same
 * entity produce byte-identical payloads (and therefore identical hashes). Arrays keep their order:
 * they are meaningful data, not a set.
 */
export function canonicalJson(value: unknown): string {
  const seen = new Set<object>()
  const normalize = (input: unknown, path: string): unknown => {
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) throw new TypeError(`Non-finite number at ${path}`)
      return input
    }
    if (Array.isArray(input)) {
      if (seen.has(input)) throw new TypeError(`Circular array at ${path}`)
      seen.add(input)
      const result = input.map((item, index) => normalize(item, `${path}[${index}]`))
      seen.delete(input)
      return result
    }
    if (typeof input === 'object') {
      const record = input as Record<string, unknown>
      if (seen.has(record)) throw new TypeError(`Circular object at ${path}`)
      seen.add(record)
      const result: Record<string, unknown> = {}
      for (const key of Object.keys(record).sort()) {
        const item = record[key]
        if (item === undefined) continue
        result[key] = normalize(item, path === '' ? key : `${path}.${key}`)
      }
      seen.delete(record)
      return result
    }
    throw new TypeError(`Unsupported JSON value at ${path || '<root>'}: ${typeof input}`)
  }
  return JSON.stringify(normalize(value, ''))
}

/** `sha256:<hex>` over the exact payload bytes, used for integrity checks and dedup diagnostics. */
export function hashPayload(payload: string): string {
  return `sha256:${createHash('sha256').update(payload, 'utf8').digest('hex')}`
}

/**
 * Synthetic HLC stamped on the changes a **backup restore** replays.
 *
 * A restore is explicitly requested by the user and must return the dataset to the backed-up state,
 * so an applier treats a change with this marker as authoritative instead of applying its normal
 * last-writer-wins check (a restored backup may legitimately carry an older revision). It is never
 * written to the outbox, so it can never reach the account: a restore is local recovery, not sync
 * work.
 */
export const BACKUP_RESTORE_HLC = '0:0:backup-restore'

/**
 * Builds and validates a change record. Invalid input throws instead of producing a row the sync
 * engine would later push and the server would reject.
 */
export function buildChange(input: ChangeInput): ChangeRecord {
  const dataset = getDataset(input.dataset)
  if (!dataset) throw new Error(`Unknown dataset: ${input.dataset}`)
  if (!isUuid(input.entityId)) throw new Error(`Invalid entity id: ${input.entityId}`)
  if (input.op !== 'upsert' && input.op !== 'delete') {
    throw new Error(`Invalid change op: ${String(input.op)}`)
  }
  const baseCursor = input.baseCursor ?? 0
  if (!Number.isSafeInteger(baseCursor) || baseCursor < 0) {
    throw new Error(`Invalid base cursor: ${String(input.baseCursor)}`)
  }
  if (input.hlc === '') throw new Error('A change requires an HLC timestamp')
  const opId = input.opId ?? randomUUID()
  if (!isUuid(opId)) throw new Error(`Invalid op id: ${opId}`)
  return {
    opId,
    dataset: dataset.id,
    entityId: input.entityId,
    op: input.op,
    baseCursor,
    hlc: input.hlc,
    payload: input.payload,
    payloadHash: hashPayload(input.payload)
  }
}

/** Convenience for building a payload + change from a domain object. */
export function buildChangeForValue(
  input: Omit<ChangeInput, 'payload'> & { value: unknown }
): ChangeRecord {
  return buildChange({ ...input, payload: canonicalJson(input.value) })
}
