/**
 * `assistant.usage` applier: the token accounting rows of the assistant.
 *
 * ## Row granularity (why this is append-only, not an aggregate counter)
 *
 * The usage storage is `harness_dialogue_usage`, whose schema contract is **one row per assistant
 * reply** (`dialogue_id` is unique). A row aggregates the several model calls of one turn (the tool
 * loop) into whole-turn token totals and keeps the raw per-call `usage_metadata` JSON array, but
 * the row itself is an immutable, append-only event: only the device that actually made the model
 * call ever writes it, and it is never updated in place.
 *
 * That makes the whole dataset safe to merge as a **union** (the registry declares
 * `append-only`): the usage summary is a `SUM` over rows, so a merged set of rows can never lose an
 * increment the way an LWW merge of a counter row would, and there is no "counter + 1" to conflict
 * on. (An aggregate-counter design would have needed LWW and would silently drop one device's
 * increments; see the dataset report.)
 *
 * ## Identity
 *
 * The portable entity id is the **deterministic UUIDv5 of the owning topic's portable id and the
 * assistant reply's portable message id**:
 *
 * ```
 * entity_id = uuidv5(namespace, "<assistant.topics sync_id>:<assistant.messages sync_id>")
 * ```
 *
 * The message id is the content-addressed `assistant.messages` id of the assistant reply (see
 * `appliers/messages.ts`), which every device can derive from the reply row. `(topic, reply)` is the
 * natural grain of a usage row, so two devices replaying one accounting event, or a backup restore,
 * collapse onto the same entity instead of duplicating tokens. A content hash of the payload is not
 * used because the payload embeds the (potentially large) raw `usage_metadata` blob and would be
 * re-keyed by any provider detail reformatting; the row identity does not depend on the numbers it
 * carries.
 *
 * Assistant replies are appended, never edited in place: "edit and resend" rewrites the *user*
 * message row and creates a new assistant reply (the old reply, and therefore its usage row, is
 * deleted by the foreign-key cascade). Usage rows never reference user messages, so the reply id
 * used here is stable for the lifetime of the row.
 *
 * ## Payload
 *
 * ```json
 * {
 *   "topicId": "<assistant.topics sync_id>",
 *   "dialogueId": "<assistant.messages sync_id of the assistant reply>",
 *   "provider": "deepseek" | null,          // provider tag snapshot (not the local provider config id)
 *   "model": "deepseek-chat" | null,
 *   "inputTokens": 1234 | null,
 *   "outputTokens": 567 | null,
 *   "totalTokens": 1801 | null,
 *   "calls": 2,                             // model round-trips aggregated into this reply
 *   "usageMetadata": "[...]" | null,        // raw per-call detail JSON text
 *   "createdAt": "2026-12-03 10:00:00" | null
 * }
 * ```
 *
 * `workspace_id` and `provider_id` are deliberately **not** on the wire: the workspace is implied by
 * the topic (the applier writes the topic's local `workspace_id`, so the per-workspace usage
 * summary keeps working on the receiving device) and `provider_id` is a local provider-config serial
 * key that does not exist there (`provider` keeps the human-readable tag, exactly the schema's
 * snapshot rule). `createdAt` is the persisted timestamp text verbatim, so a re-export after a
 * restore is byte-identical; it does not participate in the entity id, so a database session time
 * zone cannot cause identity drift.
 *
 * The schema has no monetary **cost** column (cost is not stored anywhere): the accounting fields
 * are the token counters and the call count, and an API cost, if ever added, would be derived from
 * these rows rather than merged as a counter.
 *
 * ## Append-only apply and double counting
 *
 * `apply` is **insert-if-absent**: when the mapping already points at a live row the change is
 * ignored. `dialogue_id` is unique in the schema, so even a payload with a different (corrupted)
 * entity id cannot create a second row for the same reply; if the insert is skipped the duplicate
 * identity is dropped instead of stealing the local row. Replaying a stream, a snapshot or a backup
 * therefore never duplicates tokens.
 *
 * ## Missing references (deferral)
 *
 * The row has foreign keys to the workspace, the topic **and** the assistant reply. A usage change
 * can arrive before either parent (independent dataset pulls, a restore order, a crash between
 * dataset transactions), so the applier defers with the shared `pending:` marker instead of
 * failing. The topic applier replays deferred usage after it has materialised the topic and its
 * messages, and the message applier replays it when a reply arrives on its own, so a usage row
 * materialises in the same transaction that made its parents exist.
 *
 * ## Tombstones
 *
 * The sync pipeline does not need per-usage tombstones: deleting a message or a topic cascades its
 * usage rows on every device (the message/topic tombstone propagates, the foreign keys remove the
 * rows there too, and the deleting applier also drops the local identity mappings and deferred
 * payloads). An explicit usage tombstone is still honoured (row + mapping + deferred payload), so a
 * future "forget one usage row" feature needs no wire change.
 */
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import { isUuid } from '../../../domain/change.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'
import {
  clearDeferredPayload,
  deferEntity,
  deleteEntityMapping,
  ensureEntityMapping,
  findEntityMapping,
  isDeferredLocalId,
  listDeferredEntities
} from './deferred.ts'
import { uuidV5 } from './uuid.ts'

const DATASET = 'assistant.usage' as const

/**
 * Namespace of the deterministic `assistant.usage` entity ids. Changing it re-keys every usage row,
 * so it is a wire-contract constant and must never be edited.
 */
const USAGE_SYNC_ID_NAMESPACE = '7c8d9e0f-1a2b-4c3d-9e4f-5a6b7c8d9e0f'

/** Canonical `assistant.usage` payload. */
export interface UsagePayload {
  /** Portable `assistant.topics` id of the owning conversation. */
  topicId: string
  /** Portable `assistant.messages` id of the assistant reply this usage row belongs to. */
  dialogueId: string
  /** Provider tag snapshot (`harness_dialogue_usage.provider`), or `null`. */
  provider: string | null
  /** Model name snapshot, or `null`. */
  model: string | null
  /** Whole-turn input tokens, or `null` when the provider reported none. */
  inputTokens: number | null
  /** Whole-turn output tokens, or `null`. */
  outputTokens: number | null
  /** Whole-turn total tokens, or `null`. */
  totalTokens: number | null
  /** Number of model calls aggregated into this reply. */
  calls: number
  /** Raw per-call `usage_metadata` JSON text, or `null`. */
  usageMetadata: string | null
  /** Persisted `harness_dialogue_usage.created_at` text, or `null`. */
  createdAt: string | null
}

/** The `harness_dialogue_usage` columns the canonical payload is built from. */
export interface UsageRowPayloadSource {
  dialogue_id: number
  provider: string | null
  model: string | null
  input_tokens: number | null
  output_tokens: number | null
  total_tokens: number | null
  calls: number | null
  usage_metadata: string | null
  created_at: string | null
}

/** Portable ids of the two parents one usage row references. */
export interface UsagePayloadRefs {
  topicId: string
  dialogueId: string
}

/** Deterministic entity id of one usage row: UUIDv5 of the topic id and the assistant reply id. */
export function usageSyncId(topicSyncId: string, dialogueSyncId: string): string {
  return uuidV5(USAGE_SYNC_ID_NAMESPACE, `${topicSyncId}:${dialogueSyncId}`)
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new Error(`assistant.usage payload: ${field} must be a string or null`)
  }
  return value
}

function optionalTokenCount(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`assistant.usage payload: ${field} must be a non-negative integer or null`)
  }
  return value
}

/**
 * Validates the canonical payload; malformed remote data is rejected, never half-written.
 *
 * Numbers are normalized through the same projection the exporter applies (`null` tokens stay
 * `null`, a missing call count becomes `0`), so `parse(payload) -> canonicalJson` is byte-stable and
 * an "already current" comparison in the importer is safe.
 */
export function parseUsagePayload(payload: string): UsagePayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('assistant.usage payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('assistant.usage payload must be an object')
  }
  const record = raw as Record<string, unknown>
  const topicId = record.topicId
  if (typeof topicId !== 'string' || !isUuid(topicId)) {
    throw new Error('assistant.usage payload: topicId must be a UUID')
  }
  const dialogueId = record.dialogueId
  if (typeof dialogueId !== 'string' || !isUuid(dialogueId)) {
    throw new Error('assistant.usage payload: dialogueId must be a UUID')
  }
  const calls = record.calls
  if (calls !== undefined && calls !== null) {
    if (typeof calls !== 'number' || !Number.isSafeInteger(calls) || calls < 0) {
      throw new Error('assistant.usage payload: calls must be a non-negative integer')
    }
  }
  return {
    topicId,
    dialogueId,
    provider: optionalString(record.provider, 'provider'),
    model: optionalString(record.model, 'model'),
    inputTokens: optionalTokenCount(record.inputTokens, 'inputTokens'),
    outputTokens: optionalTokenCount(record.outputTokens, 'outputTokens'),
    totalTokens: optionalTokenCount(record.totalTokens, 'totalTokens'),
    calls: calls ?? 0,
    usageMetadata: optionalString(record.usageMetadata, 'usageMetadata'),
    createdAt: optionalString(record.createdAt, 'createdAt')
  }
}

/** Builds the canonical `assistant.usage` payload from the persisted row and its portable parents. */
export function usagePayloadFromRow(
  row: UsageRowPayloadSource,
  refs: UsagePayloadRefs
): UsagePayload {
  return {
    topicId: refs.topicId,
    dialogueId: refs.dialogueId,
    provider: row.provider,
    model: row.model,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    totalTokens: row.total_tokens,
    calls: row.calls ?? 0,
    usageMetadata: row.usage_metadata,
    createdAt: row.created_at
  }
}

/** Resolved local parents of one usage row: the topic row (with its workspace) and the reply row. */
async function resolveTopicTarget(
  tx: PgliteTransaction,
  topicSyncId: string
): Promise<{ topicId: number; workspaceId: number } | null> {
  const rows = await tx.execute(sql`
    select m.local_id, t.workspace_id
    from data_entity_map m
    join harness_topic t on t.id::text = m.local_id
    where m.dataset = 'assistant.topics' and m.sync_id = ${topicSyncId}
      and m.local_id ~ '^[0-9]+$'
    limit 1
  `)
  const row = (rows.rows as Array<{ local_id: string; workspace_id: number | string }>)[0]
  if (!row) return null
  const topicId = Number(row.local_id)
  const workspaceId = Number(row.workspace_id)
  if (!Number.isSafeInteger(topicId) || !Number.isSafeInteger(workspaceId)) return null
  return { topicId, workspaceId }
}

/** Resolves a portable message id to the live local `harness_dialogue` row that owns it. */
async function resolveDialogueTarget(
  tx: PgliteTransaction,
  dialogueSyncId: string
): Promise<{ dialogueId: number; topicId: number } | null> {
  const rows = await tx.execute(sql`
    select m.local_id, d.topic_id
    from data_entity_map m
    join harness_dialogue d on d.id::text = m.local_id
    where m.dataset = 'assistant.messages' and m.sync_id = ${dialogueSyncId}
      and m.local_id ~ '^[0-9]+$'
    limit 1
  `)
  const row = (rows.rows as Array<{ local_id: string; topic_id: number | string }>)[0]
  if (!row) return null
  const dialogueId = Number(row.local_id)
  const topicId = Number(row.topic_id)
  if (!Number.isSafeInteger(dialogueId) || !Number.isSafeInteger(topicId)) return null
  return { dialogueId, topicId }
}

async function usageRowExists(tx: PgliteTransaction, usageId: number): Promise<boolean> {
  const rows = await tx.execute(
    sql`select 1 from harness_dialogue_usage where id = ${usageId} limit 1`
  )
  return rows.rows.length > 0
}

/**
 * Inserts the usage row and rewrites the mapping from the marker to the real row.
 *
 * `on conflict (dialogue_id) do nothing` is the second guard against double counting: one reply has
 * at most one usage row, so if a row already exists for the dialogue the incoming identity is
 * dropped instead of stealing the local row (`ensureEntityMapping` would otherwise re-point the
 * primary key).
 */
async function insertUsage(
  tx: PgliteTransaction,
  syncId: string,
  payload: UsagePayload,
  topicId: number,
  workspaceId: number,
  dialogueId: number
): Promise<void> {
  const inserted = await tx.execute(sql`
    insert into harness_dialogue_usage
      (workspace_id, topic_id, dialogue_id, provider_id, provider, model,
       input_tokens, output_tokens, total_tokens, calls, usage_metadata, created_at)
    values
      (${workspaceId}, ${topicId}, ${dialogueId}, ${null}, ${payload.provider}, ${payload.model},
       ${payload.inputTokens}, ${payload.outputTokens}, ${payload.totalTokens}, ${payload.calls},
       ${payload.usageMetadata}, ${payload.createdAt})
    on conflict (dialogue_id) do nothing
    returning id
  `)
  const row = (inserted.rows as Array<{ id: number }>)[0]
  await clearDeferredPayload(tx, DATASET, syncId)
  if (!row) {
    // A usage row for this reply already exists under another identity: never create a second row.
    await deleteEntityMapping(tx, DATASET, syncId)
    return
  }
  await ensureEntityMapping(tx, DATASET, String(row.id), syncId)
}

/**
 * Materialises one usage row when both parents exist.
 *
 * Returns `false` without writing anything while a parent is still missing, so the caller keeps the
 * deferred payload for the next replay. Throws when the payload references a reply of another topic:
 * that is corrupt data, and inserting it would record tokens under the wrong conversation.
 */
async function materializeUsage(
  tx: PgliteTransaction,
  syncId: string,
  payload: UsagePayload
): Promise<boolean> {
  const mapping = await findEntityMapping(tx, DATASET, syncId)
  if (mapping !== null && !isDeferredLocalId(mapping) && /^\d+$/.test(mapping)) {
    if (await usageRowExists(tx, Number(mapping))) {
      // Append-only: the row is already there; a replay must not duplicate it.
      await ensureEntityMapping(tx, DATASET, mapping, syncId)
      await clearDeferredPayload(tx, DATASET, syncId)
      return true
    }
    // A stale mapping whose row is gone (cascade, partial loss): recreate it below.
    await deleteEntityMapping(tx, DATASET, syncId)
  }
  const topic = await resolveTopicTarget(tx, payload.topicId)
  if (topic === null) return false
  const dialogue = await resolveDialogueTarget(tx, payload.dialogueId)
  if (dialogue === null) return false
  if (dialogue.topicId !== topic.topicId) {
    throw new Error('assistant.usage payload: the assistant reply belongs to another topic')
  }
  await insertUsage(tx, syncId, payload, topic.topicId, topic.workspaceId, dialogue.dialogueId)
  return true
}

/** Deletes one usage row and its mapping (an explicit usage tombstone). */
async function deleteUsage(tx: PgliteTransaction, syncId: string): Promise<void> {
  const mapping = await findEntityMapping(tx, DATASET, syncId)
  if (mapping !== null && !isDeferredLocalId(mapping) && /^\d+$/.test(mapping)) {
    await tx.execute(sql`delete from harness_dialogue_usage where id = ${Number(mapping)}`)
  }
  await deleteEntityMapping(tx, DATASET, syncId)
  await clearDeferredPayload(tx, DATASET, syncId)
}

/**
 * Drops every deferred usage payload that belongs to one assistant reply.
 *
 * Called when a message tombstone removes the reply: a usage row can never materialise without it,
 * so keeping the payload would retry forever.
 */
export async function deleteDeferredUsageForDialogue(
  tx: PgliteTransaction,
  dialogueSyncId: string
): Promise<void> {
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: UsagePayload
    try {
      payload = parseUsagePayload(entity.payload)
    } catch {
      // A corrupt deferred payload can never materialise; drop it instead of retrying forever.
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    if (payload.dialogueId !== dialogueSyncId) continue
    await deleteEntityMapping(tx, DATASET, entity.syncId)
    await clearDeferredPayload(tx, DATASET, entity.syncId)
  }
}

/**
 * Removes the identity/deferred traces of the usage rows a deleted assistant reply cascades away.
 *
 * The foreign key removes the usage rows themselves; their mappings and any still-deferred payload
 * must be cleaned here, otherwise a snapshot replacement would later try to delete an entity that
 * no longer has a mapping. Pass `dialogueSyncId` when it is known (the remote tombstone path) to also
 * drop a payload that never materialised; a local delete without a recorded message mapping passes
 * `null` and only cleans the mappings.
 */
export async function cleanupUsageTracesForDialogue(
  tx: PgliteTransaction,
  dialogueLocalId: number | null,
  dialogueSyncId: string | null
): Promise<void> {
  if (dialogueLocalId !== null) {
    await tx.execute(sql`
      delete from data_entity_map
      where dataset = ${DATASET}
        and local_id in (
          select id::text from harness_dialogue_usage where dialogue_id = ${dialogueLocalId}
        )
    `)
  }
  if (dialogueSyncId !== null) await deleteDeferredUsageForDialogue(tx, dialogueSyncId)
}

/** Same as {@link cleanupUsageTracesForDialogue}, for every reply of one deleted topic. */
export async function cleanupUsageTracesForTopic(
  tx: PgliteTransaction,
  topicLocalId: number | null,
  topicSyncId: string | null
): Promise<void> {
  if (topicLocalId !== null) {
    await tx.execute(sql`
      delete from data_entity_map
      where dataset = ${DATASET}
        and local_id in (
          select u.id::text
          from harness_dialogue_usage u
          join harness_dialogue d on d.id = u.dialogue_id
          where d.topic_id = ${topicLocalId}
        )
    `)
  }
  if (topicSyncId === null) return
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: UsagePayload
    try {
      payload = parseUsagePayload(entity.payload)
    } catch {
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    if (payload.topicId !== topicSyncId) continue
    await deleteEntityMapping(tx, DATASET, entity.syncId)
    await clearDeferredPayload(tx, DATASET, entity.syncId)
  }
}

/**
 * Retries every deferred usage row.
 *
 * Called by the topic applier (after the topic and its deferred messages materialised) and by the
 * message applier (when a reply arrives on its own), so usage rows become visible in the transaction
 * that made their parents exist. Malformed or mismatched payloads are dropped: they can never
 * materialise and would otherwise be retried forever.
 */
export async function replayDeferredAssistantUsage(
  tx: PgliteTransaction,
  dialogueSyncId?: string
): Promise<void> {
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: UsagePayload
    try {
      payload = parseUsagePayload(entity.payload)
    } catch {
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    // A payload that does not hash to its entity id is corrupt or was written under another
    // identity: applying it would break the deterministic usage identity.
    if (usageSyncId(payload.topicId, payload.dialogueId) !== entity.syncId) {
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    if (dialogueSyncId !== undefined && payload.dialogueId !== dialogueSyncId) continue
    try {
      await materializeUsage(tx, entity.syncId, payload)
    } catch {
      // A payload whose reply/topic relation is corrupt can never materialise; drop it.
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
    }
  }
}

export class UsageApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) throw new Error(`UsageApplier received ${change.dataset}`)
    if (change.op === 'delete') {
      await deleteUsage(tx, change.entityId)
      return
    }
    const payload = parseUsagePayload(change.payload)
    // The entity id is derived from the payload: a payload that does not hash to its id would store
    // the usage row under the wrong deterministic identity.
    if (usageSyncId(payload.topicId, payload.dialogueId) !== change.entityId) {
      throw new Error('assistant.usage payload does not match the entity id')
    }
    if (await materializeUsage(tx, change.entityId, payload)) return
    // Missing topic/reply: remember the row without writing a row a foreign key would reject.
    await deferEntity(tx, DATASET, change.entityId, change.payload)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`UsageApplier received ${dataset}`)
    const present = new Set(entities.map((entity) => entity.entityId))
    // Never delete an entity that still has an unsent local change: the snapshot predates it.
    const pending = await tx.execute(sql`
      select entity_id from data_change
      where dataset = ${DATASET} and state in ('pending', 'inflight')
    `)
    for (const row of pending.rows as Array<{ entity_id: string }>) {
      present.add(row.entity_id)
    }
    const mapped = await tx.execute(sql`
      select sync_id from data_entity_map where dataset = ${DATASET}
    `)
    for (const row of mapped.rows as Array<{ sync_id: string }>) {
      if (present.has(row.sync_id)) continue
      await deleteUsage(tx, row.sync_id)
    }
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
    // The snapshot may list usage before its messages/topics; retry at the end.
    await replayDeferredAssistantUsage(tx)
  }
}
