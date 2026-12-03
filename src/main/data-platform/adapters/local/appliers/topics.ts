/**
 * `assistant.topics` applier: the conversation (session) rows of the assistant, one entity per
 * `harness_topic` row.
 *
 * ## Workspace identity (the hard part)
 *
 * `harness_topic.workspace_id` is a machine-local serial key, so a topic cannot travel with it: the
 * portable payload must identify the workspace in a device-independent way. The `workspace` table
 * has no portable id column, but it does have a **unique `path`** — the stable identity of a
 * workspace within an installation. The payload therefore carries
 *
 * ```
 * workspaceKey = uuidV5(namespace, normalizeWorkspacePath(workspace.path))
 * ```
 *
 * Normalisation is forward slashes and no trailing slash, plus lower-casing on Windows (paths are
 * case-insensitive there; POSIX paths stay case-sensitive). Two installations that use the same
 * workspace directory at the same path derive the same key, and the applier resolves it by hashing
 * every local workspace path — no new mapping table is needed.
 *
 * **Choice on a missing workspace: defer.** Auto-creating a workspace is wrong: a workspace is a
 * working directory the user explicitly picked (and `workspace.path` is unique), so a topic merged
 * from another machine would otherwise create a phantom workspace for a path that may not exist on
 * this disk. Instead the topic is kept with its payload in `data_deferred_entity` and materialises
 * as soon as a workspace with a matching key exists — see
 * {@link replayDeferredAssistantTopics}, which the workspace-create write core calls inside its own
 * transaction. The consequence is documented in the dataset report: a topic whose workspace path
 * differs across machines (a different drive/root) stays deferred until the user creates that
 * workspace locally.
 *
 * ## Tombstones and snapshots
 *
 * A tombstone removes the topic row, its dialogues (the schema cascades them), the rows without a
 * foreign-key cascade (`harness_goals`, `topic_compactions`), the identity mappings of the deleted
 * messages and any deferred message of the topic. A snapshot replaces exactly the mapped topics,
 * keeps a topic with an unsent local change, and retries deferred topics/messages at the end so a
 * snapshot that lists changes out of dependency order still converges.
 */
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import { isUuid } from '../../../domain/change.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'
import {
  deferEntity,
  deleteEntityMapping,
  ensureEntityMapping,
  findEntityMapping,
  isDeferredLocalId,
  listDeferredEntities
} from './deferred.ts'
import { deleteDeferredMessagesForTopic, replayDeferredAssistantMessages } from './messages.ts'
import { cleanupSchedulesForDeletedTopic, replayDeferredSchedules } from './schedules.ts'
import { cleanupUsageTracesForTopic, replayDeferredAssistantUsage } from './usage.ts'
import { normalizeWorkspacePath, workspaceKeyForPath } from './workspace-identity.ts'

const DATASET = 'assistant.topics' as const

// Re-exported for the existing importers (the helpers themselves live in a neutral module because
// the schedules applier also resolves workspace keys and the topic applier replays deferred
// schedules, so importing each other directly would be a cycle).
export { normalizeWorkspacePath, workspaceKeyForPath }

/** Canonical `assistant.topics` payload. */
export interface TopicPayload {
  /** Portable workspace identity (see {@link workspaceKeyForPath}); maps to a local `workspace.id`. */
  workspaceKey: string
  title: string
  model: string | null
  /** Raw `selected_tools` text (the UI's JSON array string) or `null`. */
  selectedTools: string | null
  memoryScope: string | null
  createdAt: string | null
  updatedAt: string | null
  pinnedAt: string | null
  archivedAt: string | null
  planMode: boolean
  teamMode: boolean
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new Error(`assistant.topics payload: ${field} must be a string`)
  }
  return value
}

function optionalBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'boolean') {
    throw new Error(`assistant.topics payload: ${field} must be a boolean`)
  }
  return value
}

/** Validates the canonical payload; malformed remote data is rejected, never half-written. */
export function parseTopicPayload(payload: string): TopicPayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('assistant.topics payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('assistant.topics payload must be an object')
  }
  const record = raw as Record<string, unknown>
  const workspaceKey = record.workspaceKey
  if (typeof workspaceKey !== 'string' || !isUuid(workspaceKey)) {
    throw new Error('assistant.topics payload: workspaceKey must be a UUID')
  }
  if (typeof record.title !== 'string') {
    throw new Error('assistant.topics payload: title must be a string')
  }
  return {
    workspaceKey,
    title: record.title,
    model: optionalString(record.model, 'model'),
    selectedTools: optionalString(record.selectedTools, 'selectedTools'),
    memoryScope: optionalString(record.memoryScope, 'memoryScope'),
    createdAt: optionalString(record.createdAt, 'createdAt'),
    updatedAt: optionalString(record.updatedAt, 'updatedAt'),
    pinnedAt: optionalString(record.pinnedAt, 'pinnedAt'),
    archivedAt: optionalString(record.archivedAt, 'archivedAt'),
    planMode: optionalBoolean(record.planMode, 'planMode', false),
    teamMode: optionalBoolean(record.teamMode, 'teamMode', false)
  }
}

/**
 * Resolves a workspace key to a local `workspace.id` by hashing every workspace path.
 *
 * A workspace row is the only durable source of the key, so this is a scan over the (small)
 * workspace table; it must run inside the applier transaction so it sees a workspace created in the
 * same transaction (the workspace-create core creates the row and replays deferred topics together).
 */
async function resolveWorkspaceLocalId(
  tx: PgliteTransaction,
  workspaceKey: string
): Promise<number | null> {
  const rows = await tx.execute(sql`select id, path from workspace order by id`)
  for (const row of rows.rows as Array<{ id: number; path: string }>) {
    if (workspaceKeyForPath(row.path) === workspaceKey) return Number(row.id)
  }
  return null
}

async function topicRowExists(tx: PgliteTransaction, topicId: number): Promise<boolean> {
  const rows = await tx.execute(sql`select 1 from harness_topic where id = ${topicId} limit 1`)
  return rows.rows.length > 0
}

/** Writes the canonical topic fields; `workspaceId` is only changed when it could be resolved. */
async function updateTopicRow(
  tx: PgliteTransaction,
  topicId: number,
  payload: TopicPayload,
  workspaceId: number | null
): Promise<void> {
  await tx.execute(sql`
    update harness_topic set
      workspace_id = coalesce(${workspaceId}, workspace_id),
      title = ${payload.title},
      model = ${payload.model},
      selected_tools = ${payload.selectedTools},
      memory_scope = ${payload.memoryScope},
      created_at = coalesce(${payload.createdAt}, created_at),
      updated_at = coalesce(${payload.updatedAt}, now()),
      pinned_at = ${payload.pinnedAt},
      archived_at = ${payload.archivedAt},
      plan_mode = ${payload.planMode},
      team_mode = ${payload.teamMode}
    where id = ${topicId}
  `)
}

/** Inserts the topic row and rewrites the mapping from the marker to the real row. */
async function insertTopic(
  tx: PgliteTransaction,
  syncId: string,
  payload: TopicPayload,
  workspaceId: number
): Promise<void> {
  const inserted = await tx.execute(sql`
    insert into harness_topic
      (workspace_id, title, model, selected_tools, memory_scope, created_at, updated_at,
       pinned_at, archived_at, plan_mode, team_mode)
    values
      (${workspaceId}, ${payload.title}, ${payload.model}, ${payload.selectedTools},
       ${payload.memoryScope}, ${payload.createdAt ?? new Date().toISOString()},
       ${payload.updatedAt ?? new Date().toISOString()}, ${payload.pinnedAt}, ${payload.archivedAt},
       ${payload.planMode}, ${payload.teamMode})
    returning id
  `)
  const row = (inserted.rows as Array<{ id: number }>)[0]
  if (!row) throw new Error('assistant.topics insert did not return an id')
  await ensureEntityMapping(tx, DATASET, String(row.id), syncId)
}

/**
 * Applies (or defers) one topic payload. Returns `false` while the workspace is still missing, so
 * the caller keeps the payload deferred for the next replay.
 */
async function materializeTopic(
  tx: PgliteTransaction,
  syncId: string,
  payload: TopicPayload,
  rawPayload: string
): Promise<boolean> {
  const workspaceId = await resolveWorkspaceLocalId(tx, payload.workspaceKey)
  const mapping = await findEntityMapping(tx, DATASET, syncId)
  if (mapping !== null && !isDeferredLocalId(mapping) && /^\d+$/.test(mapping)) {
    const localId = Number(mapping)
    if (await topicRowExists(tx, localId)) {
      // The row already exists: an update never needs the workspace (and a relocated workspace
      // path must not move a topic that is already attached to a valid workspace).
      await updateTopicRow(tx, localId, payload, workspaceId)
      await clearDeferredPayloadIfAny(tx, syncId)
      await replayDeferredAssistantMessages(tx, syncId)
      // A usage row may have been deferred because its topic/reply did not exist yet.
      await replayDeferredAssistantUsage(tx)
      // A schedule may have been deferred because its target session did not exist yet.
      await replayDeferredSchedules(tx)
      return true
    }
    // A stale mapping whose row is gone (partial data loss): recreate the row below.
    await deleteEntityMapping(tx, DATASET, syncId)
  }
  if (workspaceId === null) {
    await deferEntity(tx, DATASET, syncId, rawPayload)
    return false
  }
  await insertTopic(tx, syncId, payload, workspaceId)
  await clearDeferredPayloadIfAny(tx, syncId)
  await replayDeferredAssistantMessages(tx, syncId)
  // The topic a deferred usage row references now exists (its messages were just replayed too).
  await replayDeferredAssistantUsage(tx)
  // The topic a deferred schedule targets now exists: materialise those schedules (and their
  // deferred runs) in the same transaction that made the topic visible.
  await replayDeferredSchedules(tx)
  return true
}

/** Deletes a topic, its dialogues and all identity/deferred traces (tombstone and snapshot path). */
async function deleteTopic(tx: PgliteTransaction, syncId: string): Promise<void> {
  const mapping = await findEntityMapping(tx, DATASET, syncId)
  const liveTopicId =
    mapping !== null && !isDeferredLocalId(mapping) && /^\d+$/.test(mapping)
      ? Number(mapping)
      : null
  if (liveTopicId !== null && (await topicRowExists(tx, liveTopicId))) {
    const topicId = liveTopicId
    // `harness_goals` and `topic_compactions` have no foreign-key cascade (see the schema).
    await tx.execute(sql`delete from harness_goals where topic_id = ${topicId}`)
    await tx.execute(sql`delete from topic_compactions where topic_id = ${topicId}`)
    const dialogues = await tx.execute(
      sql`select id from harness_dialogue where topic_id = ${topicId}`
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
    // The dialogue rows and their usage rows cascade from the topic row. Schedules that target
    // this session also cascade, so their identity/deferred traces are cleaned before the delete.
    await cleanupSchedulesForDeletedTopic(tx, topicId)
    await tx.execute(sql`delete from harness_topic where id = ${topicId}`)
  }
  // A still-deferred topic may still have deferred messages/usage rows of its own: drop both.
  await deleteDeferredMessagesForTopic(tx, syncId)
  await cleanupUsageTracesForTopic(tx, liveTopicId, syncId)
  await deleteEntityMapping(tx, DATASET, syncId)
  await tx.execute(sql`
    delete from data_deferred_entity where dataset = ${DATASET} and sync_id = ${syncId}
  `)
}

/**
 * Retries every deferred topic whose workspace now exists.
 *
 * Called by the workspace-create write core inside its transaction (a newly created workspace makes
 * previously deferred topics of that directory materialise immediately) and at the end of a
 * snapshot replacement. Each materialised topic also replays its deferred messages.
 */
export async function replayDeferredAssistantTopics(tx: PgliteTransaction): Promise<void> {
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: TopicPayload
    try {
      payload = parseTopicPayload(entity.payload)
    } catch {
      // A corrupt deferred payload can never materialise; drop it instead of retrying forever.
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await tx.execute(sql`
        delete from data_deferred_entity where dataset = ${DATASET} and sync_id = ${entity.syncId}
      `)
      continue
    }
    await materializeTopic(tx, entity.syncId, payload, entity.payload)
  }
}

async function clearDeferredPayloadIfAny(
  tx: PgliteTransaction,
  syncId: string
): Promise<void> {
  await tx.execute(sql`
    delete from data_deferred_entity where dataset = ${DATASET} and sync_id = ${syncId}
  `)
}

export class TopicsApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) throw new Error(`TopicsApplier received ${change.dataset}`)
    if (change.op === 'delete') {
      await deleteTopic(tx, change.entityId)
      return
    }
    const payload = parseTopicPayload(change.payload)
    await materializeTopic(tx, change.entityId, payload, change.payload)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`TopicsApplier received ${dataset}`)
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
      await deleteTopic(tx, row.sync_id)
    }
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
    // The snapshot may list a topic before the workspace exists; retry deferred topics now that
    // the snapshot transaction has created everything it can.
    await replayDeferredAssistantTopics(tx)
  }
}
