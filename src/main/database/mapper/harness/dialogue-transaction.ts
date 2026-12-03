/**
 * Transactional write core for the `assistant.messages` mapper (`harness_dialogue`).
 *
 * Kept separate from `mapper/harness/harness.ts` so it can be exercised by the plain Node test
 * runner against an in-memory PGlite database (this module imports no Electron / app-global ORM).
 * The tables are written through SQL because the harness schema modules use extensionless imports,
 * which the plain Node runner cannot resolve; the column names below mirror
 * `src/main/database/schema/harness/harness.ts`.
 *
 * ## Recording semantics
 *
 * `assistant.messages` is append-only, so a message entity is **immutable**:
 *
 * - insert records the message's canonical payload with its content-addressed deterministic id;
 * - delete records the tombstone of that entity;
 * - an in-place content edit (edit-and-resend) is a *replacement*: the old entity gets a tombstone
 *   and the new content is recorded as a new entity (see `recordMessageReplacementInTransaction`).
 *
 * Adding a message also refreshes the owning topic's `updated_at` (activity time, the topic list
 * sort key), so the transaction records a topic upsert as well: otherwise the conversation would
 * sort differently on other devices.
 *
 * Every domain write and its outbox rows commit in one transaction. `options.record` defaults to
 * `true`; the mapper passes the edition-gated `recordingEnabled`, so a pristine build writes only
 * the domain rows. The local-change hook is notified **after** the commit.
 */
import { sql } from 'drizzle-orm'
import type { Orm } from '../../orm'
import type {
  ChangeRecorder,
  RecorderTransaction
} from '../../../data-platform/app/change-recorder.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import { cleanupUsageTracesForDialogue } from '../../../data-platform/adapters/local/appliers/usage.ts'
import {
  findMessageSyncIdForLocalId,
  readMessageRecordRow,
  recordMessageDeleteInTransaction,
  recordMessageReplacementInTransaction,
  recordMessageUpsertInTransaction,
  recordTopicUpsertInTransaction
} from './assistant-record.ts'

/** Edition gate shared by every harness write core: `record: false` is what a pristine build passes. */
export interface DialogueWriteOptions {
  record?: boolean
}

/** Input of a new dialogue row (the same shape the mapper's `addDialogue` accepts). */
export interface AddDialogueInput {
  topic_id: number
  role: 'user' | 'assistant'
  content: string
  blocks: string | null
}

/** Refreshes the owning topic's activity time and records the resulting topic value. */
async function touchTopic(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  topicId: number,
  options: DialogueWriteOptions
): Promise<void> {
  await tx.execute(sql`update harness_topic set updated_at = now() where id = ${topicId}`)
  if (options.record !== false) await recordTopicUpsertInTransaction(tx, recorder, topicId)
}

/**
 * Inserts a dialogue, refreshes its topic's activity time and records both upserts in one
 * transaction. Returns the new `harness_dialogue.id`.
 */
export async function addDialogueTx(
  db: Orm,
  recorder: ChangeRecorder,
  dialogue: AddDialogueInput,
  options: DialogueWriteOptions = {}
): Promise<number> {
  let recorded = false
  const dialogueId = await db.transaction(async (tx) => {
    const { topic_id, role, content, blocks } = dialogue
    const inserted = await tx.execute(sql`
      insert into harness_dialogue (topic_id, role, content, blocks)
      values (${topic_id}, ${role}, ${content}, ${blocks || null})
      returning id
    `)
    const row = (inserted.rows as Array<{ id: number }>)[0]
    if (!row) throw new Error('addDialogue: insert did not return an id')

    // New messages must refresh the topic's activity time (the topic list orders by it).
    await touchTopic(tx, recorder, topic_id, options)
    if (options.record !== false) {
      await recordMessageUpsertInTransaction(tx, recorder, row.id)
      recorded = true
    }
    return row.id
  })
  if (recorded) notifyLocalChange()
  return dialogueId
}

/**
 * Rewrites a dialogue's body in place ("edit and resend").
 *
 * The row id and position are kept (the frontend and the usage rows reference them); in the
 * append-only dataset this is recorded as a tombstone of the old message entity plus an upsert of
 * the new one. Returns `false` when the row does not exist.
 */
export async function updateDialogueContentTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  content: string,
  options: DialogueWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const updated = await db.transaction(async (tx) => {
    const previous = await readMessageRecordRow(tx, id)
    if (!previous) return false
    const result = await tx.execute(sql`
      update harness_dialogue set content = ${content} where id = ${id}
      returning id, topic_id
    `)
    const row = (result.rows as Array<{ id: number; topic_id: number }>)[0]
    if (!row) return false
    await touchTopic(tx, recorder, row.topic_id, options)
    if (options.record !== false) {
      await recordMessageReplacementInTransaction(tx, recorder, id, previous)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return updated
}

/** Deletes one dialogue and records its tombstone. Returns `false` when the row is gone. */
export async function deleteDialogueByIdTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  options: DialogueWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const deleted = await db.transaction(async (tx) => {
    const previous = await readMessageRecordRow(tx, id)
    if (!previous) return false
    // The reply's usage row cascades from the dialogue row; clean its mapping/deferred payload first
    // (no separate usage tombstone: the message tombstone cascades it on every device).
    await cleanupUsageTracesForDialogue(
      tx,
      id,
      await findMessageSyncIdForLocalId(tx, id)
    )
    await tx.execute(sql`delete from harness_dialogue where id = ${id}`)
    if (options.record !== false) {
      await recordMessageDeleteInTransaction(tx, recorder, previous)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return deleted
}

/**
 * Deletes every dialogue of one topic and records one tombstone per message.
 * Returns `false` when the topic had no dialogues (nothing recorded).
 */
export async function deleteDialoguesByTopicIdTx(
  db: Orm,
  recorder: ChangeRecorder,
  topicId: number,
  options: DialogueWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const deleted = await db.transaction(async (tx) => {
    const rows = await tx.execute(sql`
      select id, topic_id, role, content, blocks, created_at
      from harness_dialogue where topic_id = ${topicId} order by id
    `)
    const dialogues = rows.rows as unknown as Array<{
      id: number
      topic_id: number
      role: 'user' | 'assistant'
      content: string
      blocks: string | null
      created_at: string | null
    }>
    if (dialogues.length === 0) return false
    // Usage rows and their mappings cascade with their dialogue; clean the traces before the delete.
    for (const dialogue of dialogues) {
      await cleanupUsageTracesForDialogue(
        tx,
        dialogue.id,
        await findMessageSyncIdForLocalId(tx, dialogue.id)
      )
    }
    await tx.execute(sql`delete from harness_dialogue where topic_id = ${topicId}`)
    if (options.record !== false) {
      for (const dialogue of dialogues) {
        await recordMessageDeleteInTransaction(tx, recorder, dialogue)
      }
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return deleted
}
