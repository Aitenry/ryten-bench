/**
 * Shared recorder helpers for the `assistant.topics` / `assistant.messages` /
 * `assistant.usage` write cores.
 *
 * Kept in its own Electron-free module so `topic-transaction.ts` and `dialogue-transaction.ts` can
 * both use it without importing each other (a fork copies a topic *and* its messages, so the two
 * write cores meet there).
 *
 * The recorded values are the canonical payloads parsed by the appliers
 * (`data-platform/adapters/local/appliers/{topics,messages,usage}.ts`), built from the persisted
 * rows: workspace identity is the path-derived `workspaceKey` (never the local serial key), a message
 * entity id is the deterministic UUIDv5 of its canonical payload, and a usage entity id is the
 * deterministic UUIDv5 of the topic's portable id and the assistant reply's portable id. The message
 * and usage mappings are written before the recorder resolves the local key, so `syncIdFor()` reuses
 * the deterministic id instead of generating a random one (the same pattern as
 * `notes.document-links` / `notes.images`).
 */
import { sql } from 'drizzle-orm'
import type {
  ChangeRecorder,
  RecorderTransaction
} from '../../../data-platform/app/change-recorder.ts'
import { messageSyncId } from '../../../data-platform/adapters/local/appliers/messages.ts'
import { usageSyncId } from '../../../data-platform/adapters/local/appliers/usage.ts'
import { workspaceKeyForPath } from '../../../data-platform/adapters/local/appliers/topics.ts'
import { ensureEntityMapping } from '../../../data-platform/adapters/local/appliers/deferred.ts'
import {
  messagePayloadFromRow,
  topicPayloadFromRow,
  usagePayloadFromRow,
  type MessagePayloadRow,
  type TopicPayloadRow,
  type UsageRowPayloadSource
} from '../../../data-platform/adapters/local/payloads.ts'

const TOPICS_DATASET = 'assistant.topics' as const
const MESSAGES_DATASET = 'assistant.messages' as const
const USAGE_DATASET = 'assistant.usage' as const

/** `harness_topic` row plus the owner workspace path needed for the portable workspace key. */
interface TopicRecordRow extends TopicPayloadRow {
  workspace_path: string
}

/** `harness_dialogue` row plus the owning topic's local serial key. */
export interface MessageRecordRow extends MessagePayloadRow {
  id: number
  topic_id: number
}

/** Reads the persisted row and appends the canonical `assistant.topics` upsert. */
export async function recordTopicUpsertInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  topicId: number
): Promise<void> {
  const result = await tx.execute(sql`
    select t.title, t.model, t.selected_tools, t.memory_scope, t.created_at, t.updated_at,
           t.pinned_at, t.archived_at, t.plan_mode, t.team_mode, w.path as workspace_path
    from harness_topic t
    join workspace w on w.id = t.workspace_id
    where t.id = ${topicId}
    limit 1
  `)
  const row = (result.rows as unknown as TopicRecordRow[])[0]
  if (!row) throw new Error(`assistant.topics: topic ${topicId} disappeared inside its transaction`)
  await recorder.recordUpsert(tx, {
    dataset: TOPICS_DATASET,
    localId: String(topicId),
    value: topicPayloadFromRow(row, workspaceKeyForPath(row.workspace_path)),
    baseCursor: 0
  })
}

/** Reads the `assistant.topics` portable id already mapped to a local topic, or `null`. */
export async function findTopicSyncIdForLocalId(
  tx: RecorderTransaction,
  topicId: number
): Promise<string | null> {
  const rows = await tx.execute(sql`
    select sync_id from data_entity_map
    where dataset = ${TOPICS_DATASET} and local_id = ${String(topicId)}
    limit 1
  `)
  return (rows.rows as Array<{ sync_id: string }>)[0]?.sync_id ?? null
}

/** Reads one persisted dialogue row; used by the insert/update/delete recording paths. */
export async function readMessageRecordRow(
  tx: RecorderTransaction,
  dialogueId: number
): Promise<MessageRecordRow | null> {
  const result = await tx.execute(sql`
    select id, topic_id, role, content, blocks, created_at
    from harness_dialogue where id = ${dialogueId} limit 1
  `)
  return (result.rows as unknown as MessageRecordRow[])[0] ?? null
}

/** Reads the `assistant.messages` portable id already mapped to a local dialogue, or `null`. */
export async function findMessageSyncIdForLocalId(
  tx: RecorderTransaction,
  dialogueId: number
): Promise<string | null> {
  const rows = await tx.execute(sql`
    select sync_id from data_entity_map
    where dataset = ${MESSAGES_DATASET} and local_id = ${String(dialogueId)}
    limit 1
  `)
  return (rows.rows as Array<{ sync_id: string }>)[0]?.sync_id ?? null
}

/**
 * Resolves the portable identity of one assistant reply: its topic's portable id and the
 * content-addressed message id.
 *
 * Both the usage write core and the `assistant.usage` exporter need this pair to derive the usage
 * entity id. The message mapping is written (or repaired) here, exactly like the message recorder
 * does, so a usage row of a reply written before the data platform was enabled still references a
 * portable message id instead of inventing a random one.
 */
export async function resolveMessagePortableIdentity(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  dialogueId: number
): Promise<{ topicSyncId: string; messageSyncId: string } | null> {
  const row = await readMessageRecordRow(tx, dialogueId)
  if (!row) return null
  const { syncId: topicSyncId } = await recorder.syncIdFor(tx, TOPICS_DATASET, String(row.topic_id))
  const value = messagePayloadFromRow(row, topicSyncId)
  const messageEntityId = messageSyncId(value)
  await ensureEntityMapping(tx, MESSAGES_DATASET, String(row.id), messageEntityId)
  return { topicSyncId, messageSyncId: messageEntityId }
}

/**
 * Resolves the deterministic entity id of a message row and appends its canonical
 * `assistant.messages` upsert. Returns `false` when the row no longer exists.
 */
export async function recordMessageUpsertInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  dialogueId: number
): Promise<boolean> {
  const row = await readMessageRecordRow(tx, dialogueId)
  if (!row) return false
  await recordMessageRowUpsert(tx, recorder, row)
  return true
}

async function recordMessageRowUpsert(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  row: MessageRecordRow
): Promise<void> {
  // The message payload references the owning topic's portable id; resolving it may create the
  // topic mapping for a legacy topic that was never recorded, so the reference is portable.
  const { syncId: topicSyncId } = await recorder.syncIdFor(tx, TOPICS_DATASET, String(row.topic_id))
  const value = messagePayloadFromRow(row, topicSyncId)
  const entityId = messageSyncId(value)
  await ensureEntityMapping(tx, MESSAGES_DATASET, String(row.id), entityId)
  await recorder.recordUpsert(tx, {
    dataset: MESSAGES_DATASET,
    localId: String(row.id),
    value,
    baseCursor: 0
  })
}

/**
 * Appends the tombstone of a message that is being deleted locally.
 *
 * The deterministic mapping must exist before the recorder resolves the local key, otherwise the
 * delete would be stamped with a random entity id; the caller supplies the row snapshot because the
 * row is already gone inside the transaction.
 */
export async function recordMessageDeleteInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  row: MessageRecordRow
): Promise<void> {
  const { syncId: topicSyncId } = await recorder.syncIdFor(tx, TOPICS_DATASET, String(row.topic_id))
  const value = messagePayloadFromRow(row, topicSyncId)
  await ensureEntityMapping(tx, MESSAGES_DATASET, String(row.id), messageSyncId(value))
  await recorder.recordDelete(tx, {
    dataset: MESSAGES_DATASET,
    localId: String(row.id),
    baseCursor: 0
  })
}

/**
 * Replaces a message's content in the append-only dataset: the old content-addressed entity gets a
 * tombstone and the new content is recorded as its own entity. The mapping of the local row is
 * re-pointed at the new entity (the primary key is `(dataset, local_id)`, so the old mapping row is
 * removed first). A no-op edit (same content) records nothing for the message.
 */
export async function recordMessageReplacementInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  dialogueId: number,
  previousRow: MessageRecordRow
): Promise<void> {
  const nextRow = await readMessageRecordRow(tx, dialogueId)
  if (!nextRow) throw new Error(`assistant.messages: dialogue ${dialogueId} disappeared on update`)
  const { syncId: topicSyncId } = await recorder.syncIdFor(
    tx,
    TOPICS_DATASET,
    String(previousRow.topic_id)
  )
  const previousValue = messagePayloadFromRow(previousRow, topicSyncId)
  const nextValue = messagePayloadFromRow(nextRow, topicSyncId)
  const oldEntityId = messageSyncId(previousValue)
  const newEntityId = messageSyncId(nextValue)
  if (oldEntityId === newEntityId) return

  // Tombstone the old entity, then re-point the local row at the new one.
  await ensureEntityMapping(tx, MESSAGES_DATASET, String(dialogueId), oldEntityId)
  await recorder.recordDelete(tx, {
    dataset: MESSAGES_DATASET,
    localId: String(dialogueId),
    baseCursor: 0
  })
  await tx.execute(sql`
    delete from data_entity_map
    where dataset = ${MESSAGES_DATASET} and local_id = ${String(dialogueId)}
  `)
  await ensureEntityMapping(tx, MESSAGES_DATASET, String(dialogueId), newEntityId)
  await recorder.recordUpsert(tx, {
    dataset: MESSAGES_DATASET,
    localId: String(dialogueId),
    value: nextValue,
    baseCursor: 0
  })
}

// --- harness_dialogue_usage (assistant.usage) ---

/** `harness_dialogue_usage` row plus its serial id (the canonical payload does not carry it). */
export interface UsageRecordRow extends UsageRowPayloadSource {
  id: number
}

/** Reads one persisted usage row; `null` when the row does not exist. */
export async function readUsageRecordRow(
  tx: RecorderTransaction,
  usageId: number
): Promise<UsageRecordRow | null> {
  const result = await tx.execute(sql`
    select id, dialogue_id, provider, model, input_tokens, output_tokens, total_tokens, calls,
           usage_metadata, created_at
    from harness_dialogue_usage where id = ${usageId} limit 1
  `)
  return (result.rows as unknown as UsageRecordRow[])[0] ?? null
}

/**
 * Appends the canonical `assistant.usage` upsert of one persisted usage row.
 *
 * The entity id is the deterministic UUIDv5 of the topic's portable id and the assistant reply's
 * portable id (see `appliers/usage.ts`), and the mapping is written before the recorder resolves the
 * local key, so the outbox carries exactly the id a re-export of the same row derives. Returns
 * `false` when the row (or its reply) disappeared inside the transaction.
 */
export async function recordUsageUpsertInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  usageId: number
): Promise<boolean> {
  const row = await readUsageRecordRow(tx, usageId)
  if (!row) return false
  const identity = await resolveMessagePortableIdentity(tx, recorder, row.dialogue_id)
  if (identity === null) return false
  const value = usagePayloadFromRow(row, {
    topicId: identity.topicSyncId,
    dialogueId: identity.messageSyncId
  })
  const entityId = usageSyncId(identity.topicSyncId, identity.messageSyncId)
  await ensureEntityMapping(tx, USAGE_DATASET, String(row.id), entityId)
  await recorder.recordUpsert(tx, {
    dataset: USAGE_DATASET,
    localId: String(row.id),
    value,
    baseCursor: 0
  })
  return true
}
