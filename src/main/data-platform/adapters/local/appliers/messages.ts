/**
 * `assistant.messages` applier: the append-only conversation messages of an `assistant.topics` topic.
 *
 * ## Identity
 *
 * A message is immutable: a row in `harness_dialogue` has no natural key the wire could use, and two
 * devices may store the same message at different local serial ids. The portable entity id is
 * therefore the **deterministic UUIDv5 of the canonical payload** (`messageSyncId`), which includes
 * the owning topic's portable id, the role, the body, the blocks JSON and `created_at`:
 *
 * - local recording writes this mapping before the recorder resolves the local key, so the outbox
 *   carries the same id a re-export of the row derives (mirrors `notes.document-links` / `notes.images`);
 * - two devices that create the same message (or replay it after a crash) agree on one entity, and a
 *   duplicate upsert collapses into the same row;
 * - editing a message changes its content and therefore its id: the write core records a tombstone
 *   for the old entity plus an upsert for the new one, which is the append-only way to replace a
 *   message.
 *
 * ## Append-only apply
 *
 * `apply` is **insert-if-absent**: when the mapping already points at a live local row the change is
 * ignored, so a replayed or re-ordered stream can never duplicate or reorder messages. Ordering is
 * the persisted `created_at` from the payload, not the arrival order.
 *
 * ## Missing topic (deferral)
 *
 * The messages dataset can be applied before the topic it belongs to exists locally (independent
 * dataset pulls, a crash between dataset transactions, a restore order). Because
 * `harness_dialogue.topic_id` is a foreign key, the applier defers instead of failing: the canonical
 * payload is stored in `data_deferred_entity` and the mapping carries the `pending:` marker (see
 * `deferred.ts`). The topic applier calls {@link replayDeferredAssistantMessages} after it creates a
 * topic, so every deferred message materialises in the same transaction that made its topic exist.
 *
 * A tombstone for a still-deferred message removes the payload and the marker. A topic tombstone
 * removes all messages of that topic (the domain rows cascade, the applier also drops their
 * identity mappings and any deferred payloads). Deleting a message also cleans the identity/deferred
 * traces of its `assistant.usage` row (the row itself cascades from the dialogue), and materialising
 * a message replays any usage row that was deferred waiting for this reply.
 */
import { sql } from 'drizzle-orm'
import { canonicalJson, isUuid } from '../../../domain/change.ts'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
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
import { cleanupUsageTracesForDialogue, replayDeferredAssistantUsage } from './usage.ts'
import { uuidV5 } from './uuid.ts'

const DATASET = 'assistant.messages' as const

/**
 * Namespace of the deterministic `assistant.messages` entity ids. Changing it re-keys every message,
 * so it is a wire-contract constant and must never be edited.
 */
const MESSAGE_SYNC_ID_NAMESPACE = '6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e'

/** The only roles `harness_dialogue.role` allows (schema check constraint). */
export type HarnessRole = 'user' | 'assistant'

/** Canonical `assistant.messages` payload. */
export interface MessagePayload {
  /** Portable `assistant.topics` identity of the owning topic. */
  topicId: string
  role: HarnessRole
  /** Plain text body (`harness_dialogue.content`). */
  content: string
  /** Raw JSON text of the message blocks (`harness_dialogue.blocks`), or `null` for none. */
  blocks: string | null
  /**
   * Persisted `harness_dialogue.created_at` text. The applier writes it verbatim, so a restore keeps
   * the message order of the source device.
   */
  createdAt: string
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new Error(`assistant.messages payload: ${field} must be a string`)
  }
  return value
}

/**
 * Validates the canonical payload; malformed remote data is rejected, never half-written.
 * `createdAt` is required because the message entity id and the persisted order derive from it.
 */
export function parseMessagePayload(payload: string): MessagePayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('assistant.messages payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('assistant.messages payload must be an object')
  }
  const record = raw as Record<string, unknown>
  const topicId = record.topicId
  if (typeof topicId !== 'string' || !isUuid(topicId)) {
    throw new Error('assistant.messages payload: topicId must be a UUID')
  }
  const role = record.role
  if (role !== 'user' && role !== 'assistant') {
    throw new Error('assistant.messages payload: role must be "user" or "assistant"')
  }
  if (typeof record.content !== 'string') {
    throw new Error('assistant.messages payload: content must be a string')
  }
  const createdAt = record.createdAt
  if (typeof createdAt !== 'string' || createdAt.trim() === '') {
    throw new Error('assistant.messages payload: createdAt is required and must be a string')
  }
  return {
    topicId,
    role,
    content: record.content,
    blocks: optionalString(record.blocks, 'blocks'),
    createdAt
  }
}

/** Deterministic entity id of a message: the UUIDv5 of its canonical payload. */
export function messageSyncId(payload: MessagePayload): string {
  return uuidV5(MESSAGE_SYNC_ID_NAMESPACE, canonicalJson(payload))
}

/**
 * Resolves a portable topic id to the local `harness_topic.id` that currently exists. Joining the
 * domain table rejects a stale mapping whose row was deleted.
 */
async function resolveTopicLocalId(
  tx: PgliteTransaction,
  topicSyncId: string
): Promise<number | null> {
  const rows = await tx.execute(sql`
    select m.local_id
    from data_entity_map m
    join harness_topic t on t.id::text = m.local_id
    where m.dataset = 'assistant.topics' and m.sync_id = ${topicSyncId}
      and m.local_id ~ '^[0-9]+$'
    limit 1
  `)
  const row = (rows.rows as Array<{ local_id: string }>)[0]
  if (!row) return null
  const topicId = Number(row.local_id)
  return Number.isSafeInteger(topicId) ? topicId : null
}

async function messageRowExists(tx: PgliteTransaction, dialogueId: number): Promise<boolean> {
  const rows = await tx.execute(
    sql`select 1 from harness_dialogue where id = ${dialogueId} limit 1`
  )
  return rows.rows.length > 0
}

/** Cheap probe before the deferred-usage replay, which scans the whole deferred table. */
async function hasDeferredUsage(tx: PgliteTransaction): Promise<boolean> {
  const rows = await tx.execute(sql`
    select 1 from data_deferred_entity where dataset = 'assistant.usage' limit 1
  `)
  return rows.rows.length > 0
}

/** Inserts the `harness_dialogue` row and rewrites the mapping from the marker to the real row. */
async function insertMessage(
  tx: PgliteTransaction,
  syncId: string,
  payload: MessagePayload,
  topicLocalId: number
): Promise<void> {
  const inserted = await tx.execute(sql`
    insert into harness_dialogue (topic_id, role, content, blocks, created_at)
    values (${topicLocalId}, ${payload.role}, ${payload.content}, ${payload.blocks},
            ${payload.createdAt})
    returning id
  `)
  const row = (inserted.rows as Array<{ id: number }>)[0]
  if (!row) throw new Error('assistant.messages insert did not return an id')
  await ensureEntityMapping(tx, DATASET, String(row.id), syncId)
  await clearDeferredPayload(tx, DATASET, syncId)
  // A usage row may have been deferred because this assistant reply did not exist yet. The cheap
  // existence probe keeps a large message replay from scanning the deferred table per message.
  if (await hasDeferredUsage(tx)) await replayDeferredAssistantUsage(tx, syncId)
}

/**
 * Materialises one deferred message when its topic exists.
 *
 * Returns `false` without writing anything while the topic is still missing, so the caller keeps the
 * deferred payload for the next replay.
 */
async function materializeDeferredMessage(
  tx: PgliteTransaction,
  syncId: string,
  payload: MessagePayload
): Promise<boolean> {
  const topicLocalId = await resolveTopicLocalId(tx, payload.topicId)
  if (topicLocalId === null) return false
  const mapping = await findEntityMapping(tx, DATASET, syncId)
  if (mapping !== null && !isDeferredLocalId(mapping) && /^\d+$/.test(mapping)) {
    if (await messageRowExists(tx, Number(mapping))) {
      // Already materialised (a replay or a racing apply): only the marker needs repairing.
      await ensureEntityMapping(tx, DATASET, mapping, syncId)
      await clearDeferredPayload(tx, DATASET, syncId)
      return true
    }
  }
  await insertMessage(tx, syncId, payload, topicLocalId)
  return true
}

/** Deletes a message row and its identity mapping (tombstone and snapshot replacement path). */
async function deleteMessage(tx: PgliteTransaction, syncId: string): Promise<void> {
  const mapping = await findEntityMapping(tx, DATASET, syncId)
  if (mapping !== null && /^\d+$/.test(mapping)) {
    // The reply's usage row cascades from the dialogue row; its identity/deferred traces do not.
    await cleanupUsageTracesForDialogue(tx, Number(mapping), syncId)
    await tx.execute(sql`delete from harness_dialogue where id = ${Number(mapping)}`)
  } else {
    // The reply itself was still deferred: drop any usage payload waiting for it as well.
    await cleanupUsageTracesForDialogue(tx, null, syncId)
  }
  await deleteEntityMapping(tx, DATASET, syncId)
  await clearDeferredPayload(tx, DATASET, syncId)
}

/**
 * Drops every deferred message that belongs to `topicSyncId`.
 *
 * Called from the topic applier when a topic tombstone removes the conversation: those messages can
 * never materialise afterwards, so keeping their payloads would only retry forever.
 */
export async function deleteDeferredMessagesForTopic(
  tx: PgliteTransaction,
  topicSyncId: string
): Promise<void> {
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: MessagePayload
    try {
      payload = parseMessagePayload(entity.payload)
    } catch {
      // A corrupt deferred payload can never materialise; drop it instead of retrying forever.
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
 * Retries every deferred message, optionally limited to one topic.
 *
 * Called by the topic applier inside its own transaction, so a message becomes visible in the same
 * commit that created its topic. Malformed payloads (a corrupt deferred row) are dropped: they can
 * never materialise and would otherwise be retried forever.
 */
export async function replayDeferredAssistantMessages(
  tx: PgliteTransaction,
  topicSyncId?: string
): Promise<void> {
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: MessagePayload
    try {
      payload = parseMessagePayload(entity.payload)
    } catch {
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    // A payload that does not hash to its entity id is corrupt or was written under another
    // identity: applying it would break the content-addressed message identity.
    if (messageSyncId(payload) !== entity.syncId) {
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    if (topicSyncId !== undefined && payload.topicId !== topicSyncId) continue
    await materializeDeferredMessage(tx, entity.syncId, payload)
  }
}

export class MessagesApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) throw new Error(`MessagesApplier received ${change.dataset}`)
    if (change.op === 'delete') {
      await deleteMessage(tx, change.entityId)
      return
    }
    const payload = parseMessagePayload(change.payload)
    // A payload that does not hash to its entity id would store the message under the wrong
    // content-addressed identity, so it is rejected instead of applied.
    if (messageSyncId(payload) !== change.entityId) {
      throw new Error('assistant.messages payload does not match the entity id')
    }
    const mapping = await findEntityMapping(tx, DATASET, change.entityId)
    if (mapping !== null) {
      if (!isDeferredLocalId(mapping) && /^\d+$/.test(mapping)) {
        // Append-only: a live row means the message is already there; never insert a second copy.
        if (await messageRowExists(tx, Number(mapping))) return
      }
      // A deferred marker or a stale mapping: retry the materialisation below. Keeping the payload
      // deferred also repairs a missing deferred row in a corrupted/partial database.
      if (await materializeDeferredMessage(tx, change.entityId, payload)) return
      await deferEntity(tx, DATASET, change.entityId, change.payload)
      return
    }
    const topicLocalId = await resolveTopicLocalId(tx, payload.topicId)
    if (topicLocalId === null) {
      // Missing topic: remember the message without writing a row the foreign key would reject.
      await deferEntity(tx, DATASET, change.entityId, change.payload)
      return
    }
    await insertMessage(tx, change.entityId, payload, topicLocalId)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`MessagesApplier received ${dataset}`)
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
      await deleteMessage(tx, row.sync_id)
    }
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
  }
}
