/**
 * Transactional write core for the `assistant.topics` mapper (`harness_topic`).
 *
 * Kept separate from `mapper/harness/harness.ts` so it can be exercised by the plain Node test
 * runner against an in-memory PGlite database (this module imports no Electron / app-global ORM).
 * The tables are written through SQL because the harness schema modules use extensionless imports,
 * which the plain Node runner cannot resolve; the column names and defaults below mirror
 * `src/main/database/schema/harness/harness.ts`.
 *
 * Every domain write and its outbox row commit in one transaction, so a crash can never persist one
 * without the other. `options.record` defaults to `true`; the mapper passes the process-wide
 * edition-gated `recordingEnabled`, so a pristine build writes only the domain row and appends no
 * outbox row / identity mapping. A write that recorded a change notifies the edition-neutral
 * local-change hook **after** the commit.
 *
 * The recorded payload mirrors the `assistant.topics` contract parsed by `TopicsApplier`
 * (`data-platform/adapters/local/appliers/topics.ts`): the workspace is identified by a path-derived
 * `workspaceKey`, never by its local serial key.
 *
 * Pinning/archiving/plan/team toggles deliberately do not touch `updated_at` (activity time), so the
 * topic list ordering is preserved; they still record an upsert because those fields are part of the
 * synced value.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { Orm } from '../../orm'
import type {
  ChangeRecorder,
  RecorderTransaction
} from '../../../data-platform/app/change-recorder.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import { deleteDeferredMessagesForTopic } from '../../../data-platform/adapters/local/appliers/messages.ts'
import { cleanupSchedulesForDeletedTopic } from '../../../data-platform/adapters/local/appliers/schedules.ts'
import { cleanupUsageTracesForTopic } from '../../../data-platform/adapters/local/appliers/usage.ts'
import {
  findTopicSyncIdForLocalId,
  readMessageRecordRow,
  recordMessageUpsertInTransaction,
  recordTopicUpsertInTransaction
} from './assistant-record.ts'

const DATASET = 'assistant.topics' as const

/** Edition gate shared by every harness write core: `record: false` is what a pristine build passes. */
export interface TopicWriteOptions {
  record?: boolean
}

/** `harness_topic` row as the mapper returns it (kept structurally identical to its schema row). */
export interface TopicRecord {
  id: number
  workspace_id: number
  title: string
  model: string | null
  selected_tools: string | null
  memory_scope: string | null
  created_at: string | null
  updated_at: string | null
  pinned_at: string | null
  archived_at: string | null
  plan_mode: boolean
  team_mode: boolean
}

/** Outcome of a topic/dialogue update: `no-fields` and `missing` both mean "nothing was written". */
export type TopicUpdateOutcome = 'updated' | 'no-fields' | 'missing'

async function readTopicRecord(
  tx: RecorderTransaction,
  id: number
): Promise<TopicRecord | null> {
  const result = await tx.execute(sql`
    select id, workspace_id, title, model, selected_tools, memory_scope, created_at, updated_at,
           pinned_at, archived_at, plan_mode, team_mode
    from harness_topic where id = ${id} limit 1
  `)
  return (result.rows as unknown as TopicRecord[])[0] ?? null
}

/**
 * Inserts a topic inside its own transaction and records the outbox row in that same transaction.
 *
 * The memory scope fallback (by workspace kind) is resolved by the IPC layer before this call, so
 * the write core stays a pure persistence primitive.
 */
export async function createTopicTx(
  db: Orm,
  recorder: ChangeRecorder,
  workspaceId: number,
  title: string,
  model?: string,
  selectedTools?: string,
  memoryScope?: string | null,
  teamMode?: boolean,
  options: TopicWriteOptions = {}
): Promise<number> {
  let recorded = false
  const topicId = await db.transaction(async (tx) => {
    const inserted = await tx.execute(sql`
      insert into harness_topic
        (workspace_id, title, model, selected_tools, memory_scope, team_mode)
      values
        (${workspaceId}, ${title}, ${model || null}, ${selectedTools || null},
         ${memoryScope || null}, ${teamMode === true})
      returning id
    `)
    const row = (inserted.rows as Array<{ id: number }>)[0]
    if (!row) throw new Error('createTopic: insert did not return an id')
    if (options.record !== false) {
      await recordTopicUpsertInTransaction(tx, recorder, row.id)
      recorded = true
    }
    return row.id
  })
  // Notify only after the commit: a rolled-back write must not request a push.
  if (recorded) notifyLocalChange()
  return topicId
}

/**
 * Updates a topic and records the resulting row in the same transaction.
 *
 * Returns `no-fields` when the caller supplied no updatable field and `missing` when no row matched,
 * so the mapper keeps its exact `boolean` return and logging.
 */
export async function updateTopicTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  updates: Partial<Pick<TopicRecord, 'title' | 'model' | 'selected_tools'>>,
  options: TopicWriteOptions = {}
): Promise<TopicUpdateOutcome> {
  let recorded = false
  const outcome = await db.transaction(async (tx) => {
    const sets: SQL[] = []
    if (updates.title !== undefined) sets.push(sql`title = ${updates.title}`)
    if (updates.model !== undefined) sets.push(sql`model = ${updates.model}`)
    if (updates.selected_tools !== undefined) {
      sets.push(sql`selected_tools = ${updates.selected_tools}`)
    }
    if (sets.length === 0) return 'no-fields'

    sets.push(sql`updated_at = now()`)
    const updated = await tx.execute(sql`
      update harness_topic set ${sql.join(sets, sql`, `)} where id = ${id} returning id
    `)
    if (updated.rows.length === 0) return 'missing'
    if (options.record !== false) {
      await recordTopicUpsertInTransaction(tx, recorder, id)
      recorded = true
    }
    return 'updated'
  })
  if (recorded) notifyLocalChange()
  return outcome
}

/** Pin/unpin; does not touch `updated_at` (the topic list sort key). */
export async function setTopicPinnedTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  pinned: boolean,
  options: TopicWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const updated = await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      update harness_topic set pinned_at = ${pinned ? sql`now()` : null}
      where id = ${id} returning id
    `)
    if (result.rows.length === 0) return false
    if (options.record !== false) {
      await recordTopicUpsertInTransaction(tx, recorder, id)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return updated
}

/** Archive/unarchive; does not touch `updated_at` (same reason as pinning). */
export async function setTopicArchivedTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  archived: boolean,
  options: TopicWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const updated = await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      update harness_topic set archived_at = ${archived ? sql`now()` : null}
      where id = ${id} returning id
    `)
    if (result.rows.length === 0) return false
    if (options.record !== false) {
      await recordTopicUpsertInTransaction(tx, recorder, id)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return updated
}

/** Plan-mode toggle; does not touch `updated_at`. */
export async function setTopicPlanModeTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  active: boolean,
  options: TopicWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const updated = await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      update harness_topic set plan_mode = ${active} where id = ${id} returning id
    `)
    if (result.rows.length === 0) return false
    if (options.record !== false) {
      await recordTopicUpsertInTransaction(tx, recorder, id)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return updated
}

/** Agent-Teams toggle; does not touch `updated_at`. */
export async function setTopicTeamModeTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  enabled: boolean,
  options: TopicWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const updated = await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      update harness_topic set team_mode = ${enabled} where id = ${id} returning id
    `)
    if (result.rows.length === 0) return false
    if (options.record !== false) {
      await recordTopicUpsertInTransaction(tx, recorder, id)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return updated
}

/**
 * Session model selection (a portable `provider:model` spec; null = follow the default model).
 *
 * Does not touch `updated_at`: picking a model is a session preference, not conversation
 * activity, and must not push the session to the top of the sidebar.
 */
export async function setTopicModelTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  model: string | null,
  options: TopicWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const updated = await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      update harness_topic set model = ${model} where id = ${id} returning id
    `)
    if (result.rows.length === 0) return false
    if (options.record !== false) {
      await recordTopicUpsertInTransaction(tx, recorder, id)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return updated
}

/**
 * Deletes a topic row (its dialogues and their usage rows cascade) and records the tombstone.
 *
 * `harness_goals` and `topic_compactions` have no foreign key to the topic, so they are deleted
 * explicitly in the same transaction (mirrors `deleteWorkspace`). The identity mappings of the
 * topic's messages cannot survive the local rows either: they are dropped together with the row, and
 * any still-deferred messages of the topic are discarded, exactly like the remote tombstone path in
 * `TopicsApplier`.
 */
export async function deleteTopicTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  options: TopicWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const deleted = await db.transaction(async (tx) => {
    const topic = await readTopicRecord(tx, id)
    if (!topic) return false

    // The topic's portable id may already be mapped (it was recorded before the local delete); a
    // deferred-message cleanup needs it, but creating a mapping here when recording is disabled
    // would leave sync state behind in a pristine build.
    const topicSyncId = await findTopicSyncIdForLocalId(tx, id)

    // Rows without a cascading foreign key.
    await tx.execute(sql`delete from harness_goals where topic_id = ${id}`)
    await tx.execute(sql`delete from topic_compactions where topic_id = ${id}`)
    // Message identity mappings of the rows the cascade is about to remove.
    const dialogues = await tx.execute(
      sql`select id from harness_dialogue where topic_id = ${id}`
    )
    const dialogueIds = (dialogues.rows as Array<{ id: number }>).map((row) => row.id)
    if (dialogueIds.length > 0) {
      const localIds = sql.join(
        dialogueIds.map((dialogueId) => sql`${String(dialogueId)}`),
        sql`, `
      )
      await tx.execute(sql`
        delete from data_entity_map
        where dataset = 'assistant.messages' and local_id in (${localIds})
      `)
    }
    if (options.record !== false) {
      await recorder.recordDelete(tx, { dataset: DATASET, localId: String(id), baseCursor: 0 })
      recorded = true
    }
    // Still-deferred messages can never materialise once the topic is gone.
    if (topicSyncId !== null) await deleteDeferredMessagesForTopic(tx, topicSyncId)
    // Usage rows cascade with the topic's dialogues; their identity/deferred traces do not.
    await cleanupUsageTracesForTopic(tx, id, topicSyncId)
    // Schedules that target this session cascade from the topic row; clean their identity/deferred
    // traces first (the topic tombstone propagates, so no schedule tombstones are needed here).
    await cleanupSchedulesForDeletedTopic(tx, id)

    await tx.execute(sql`delete from harness_topic where id = ${id}`)
    return true
  })
  if (recorded) notifyLocalChange()
  return deleted
}

/**
 * Reparents plugin topics into their plugin workspace and records one upsert per moved topic.
 *
 * The workspace id is part of the synced value (through its path-derived key), so a reparent must
 * be recorded; otherwise existing sessions would keep pointing at the old workspace on every device.
 */
export async function reparentPluginTopicsTx(
  db: Orm,
  recorder: ChangeRecorder,
  workspaceId: number,
  memoryScope: string,
  options: TopicWriteOptions = {}
): Promise<number> {
  let recorded = false
  const moved = await db.transaction(async (tx) => {
    const updated = await tx.execute(sql`
      update harness_topic set workspace_id = ${workspaceId}
      where memory_scope = ${memoryScope} and workspace_id <> ${workspaceId}
      returning id
    `)
    const ids = (updated.rows as Array<{ id: number }>).map((row) => row.id)
    if (options.record !== false) {
      for (const id of ids) await recordTopicUpsertInTransaction(tx, recorder, id)
      recorded = ids.length > 0
    }
    return ids.length
  })
  if (recorded) notifyLocalChange()
  return moved
}

/**
 * Forks a conversation: copies the topic row and all its dialogues into an independent new topic.
 *
 * The copied messages keep their original `created_at` (the fork's history timeline matches the
 * source), the new topic's `updated_at` is now (so it appears at the top of the list), and pin /
 * archive / plan / team state is not copied (the fork is a normal new conversation). The summary
 * compaction checkpoint is not copied either: it points at a row of the source conversation.
 *
 * With recording enabled, the new topic and every copied message are recorded in the transaction:
 * the message ids are content-addressed, so the fork is a completely independent append-only stream.
 */
export async function forkTopicTx(
  db: Orm,
  recorder: ChangeRecorder,
  sourceId: number,
  title: string,
  options: TopicWriteOptions = {}
): Promise<TopicRecord | null> {
  let recorded = false
  const forked = await db.transaction(async (tx): Promise<TopicRecord | null> => {
    const source = await readTopicRecord(tx, sourceId)
    if (!source) return null

    const inserted = await tx.execute(sql`
      insert into harness_topic (workspace_id, title, model, selected_tools, memory_scope)
      values (${source.workspace_id}, ${title}, ${source.model}, ${source.selected_tools},
              ${source.memory_scope})
      returning id
    `)
    const forkedId = (inserted.rows as Array<{ id: number }>)[0]?.id
    if (forkedId === undefined) throw new Error('forkTopic: insert did not return an id')

    const dialogues = await tx.execute(sql`
      select id, role, content, blocks, created_at
      from harness_dialogue where topic_id = ${sourceId}
      order by created_at, id
    `)
    const copiedIds: number[] = []
    for (const dialogue of dialogues.rows as Array<{
      role: string
      content: string
      blocks: string | null
      created_at: string | null
    }>) {
      const copied = await tx.execute(sql`
        insert into harness_dialogue (topic_id, role, content, blocks, created_at)
        values (${forkedId}, ${dialogue.role}, ${dialogue.content}, ${dialogue.blocks},
                ${dialogue.created_at})
        returning id
      `)
      const copiedId = (copied.rows as Array<{ id: number }>)[0]?.id
      if (copiedId === undefined) throw new Error('forkTopic: dialogue insert did not return an id')
      copiedIds.push(copiedId)
    }

    if (options.record !== false) {
      await recordTopicUpsertInTransaction(tx, recorder, forkedId)
      for (const copiedId of copiedIds) {
        // Every copied row was just inserted; reading it back keeps the recorded payload exact.
        if ((await readMessageRecordRow(tx, copiedId)) === null) {
          throw new Error(`forkTopic: copied dialogue ${copiedId} disappeared`)
        }
        await recordMessageUpsertInTransaction(tx, recorder, copiedId)
      }
      recorded = true
    }
    return readTopicRecord(tx, forkedId)
  })
  if (recorded) notifyLocalChange()
  return forked
}
