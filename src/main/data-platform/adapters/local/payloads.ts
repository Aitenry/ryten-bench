/**
 * Canonical payload builders shared by the backup exporter and importer.
 *
 * A backup must store exactly the bytes the change recorder appends to `data_change` and the
 * dataset appliers parse back: otherwise a backup would not be a faithful snapshot of what sync
 * would have sent, and a restore would silently produce different rows than the live write path.
 * The builders are therefore taken from the transactional write core
 * (`database/mapper/notes/{document,todo}-transaction.ts`) instead of being re-invented here:
 *
 * - documents: `{ title, summary, tags: string[], content }` — `documents.tags` is TEXT, so the
 *   stored JSON array (or legacy raw string) is converted with the mapper's `tagsFromColumn`, and a
 *   NULL body becomes `''` because the applier requires a string;
 * - todos: `{ title, content, summary, tags: string[], imageId, dueDate, priority, status, createdAt,
 *   updatedAt, startedAt, completedAt }` — built by the mapper's `todoPayloadFromRow`, so nullable
 *   `priority`/`status` become 0 exactly like a recorded local edit;
 * - libraries: `{ name, summary, order, folders: [{ id, parentId, name, summary, tags,
 *   coverImageId, order }] }` — the folder tree is embedded, with folder ids mapped under
 *   `notes.libraries` via a `folder:` local-id prefix and sibling order `(order, portable id)`;
 * - library-entries: `{ kind, itemId, libraryId, folderId, order }` — one per document/todo
 *   placement; entity id is the deterministic UUIDv5 of `(kind, itemId)` (see
 *   `appliers/library-entry-identity.ts`);
 * - images: the data URL itself (the content-addressed md5 is the entity id, see
 *   `appliers/images.ts`);
 * - settings: canonical JSON of the whitelisted portable values only, built from the electron-store
 *   snapshot (see `appliers/settings.ts`); the entity id is the deterministic UUIDv5 of the dataset
 *   name, so the exporter and the sync recorder agree on it;
 * - assistant topics: `{ workspaceKey, title, model, selectedTools, memoryScope, createdAt,
 *   updatedAt, pinnedAt, archivedAt, planMode, teamMode }` — the workspace is identified by the
 *   path-derived key, never by the local `workspace_id` (see `appliers/topics.ts`);
 * - assistant messages: `{ topicId, role, content, blocks, createdAt }` — the topic id is portable
 *   and the entity id is the deterministic UUIDv5 of this payload (see `appliers/messages.ts`);
 * - todo dependencies: `{ taskId, dependsOnTaskId }` — the two ids are the portable identities of
 *   the referenced todos and the entity id is the deterministic UUIDv5 of the pair (see
 *   `appliers/todo-dependencies.ts`);
 * - assistant schedules: `{ workspaceKey, topicId, targetMode, targetWorkspaceKey,
 *   targetMemoryScope, agentConfig, model, title, prompt, whenKind, whenJson, enabled, nextRunAt,
 *   lastRunAt, lastStatus, createdAt, updatedAt }` — workspace identities are path-derived keys,
 *   the session is the portable `assistant.topics` id, and the persisted `timestamptz` text is kept
 *   verbatim (see `appliers/schedules.ts`);
 * - assistant schedule runs: `{ scheduleId, startedAt, status, detail }` — the schedule id is
 *   portable, `startedAt` is normalised to ISO-8601 UTC (the entity id is derived from it), and the
 *   entity id is the deterministic UUIDv5 of the schedule id and start time (see
 *   `appliers/schedule-runs.ts`);
 * - assistant usage: `{ topicId, dialogueId, provider, model, inputTokens, outputTokens,
 *   totalTokens, calls, usageMetadata, createdAt }` — the two ids are the portable topic id and the
 *   content-addressed id of the assistant reply, the local `workspace_id`/`provider_id` serial keys
 *   are never on the wire, and the entity id is the deterministic UUIDv5 of the topic/reply pair
 *   (see `appliers/usage.ts`).
 */
import { tagsFromColumn } from '../../../database/mapper/notes/document-transaction.ts'
import { todoPayloadFromRow } from '../../../database/mapper/notes/todo-transaction.ts'
import type { DocumentPayload } from './appliers/documents.ts'
import type { HarnessRole, MessagePayload } from './appliers/messages.ts'
import { pickPortableSettings, portableSettingsPayload } from './appliers/settings.ts'
import type { TodoDependencyPayload } from './appliers/todo-dependencies.ts'
import type { TopicPayload } from './appliers/topics.ts'
import type { LibraryFolderPayload, LibraryPayload } from './appliers/libraries.ts'
import type { LibraryEntryPayload } from './appliers/library-entries.ts'

/** Canonical `notes.documents` value; `properties` is omitted because the table has no column. */
export type DocumentChangeValue = Omit<DocumentPayload, 'properties'>

/** The `documents` columns that participate in the canonical payload. */
export interface DocumentPayloadRow {
  title: string
  summary: string | null
  tags: string | null
}

/** Builds the canonical `notes.documents` payload from the persisted metadata row and its body. */
export function documentPayloadFromRow(
  row: DocumentPayloadRow,
  content: string | null
): DocumentChangeValue {
  return {
    title: row.title,
    summary: row.summary,
    tags: tagsFromColumn(row.tags),
    // The applier requires a string body; a local "no content" row maps to an empty document.
    content: content ?? ''
  }
}

export { todoPayloadFromRow }

/** The `libraries` columns that participate in the canonical payload. */
export interface LibraryPayloadRow {
  name: string
  summary: string | null
  sort_order: number | null
}

/** The `library_folders` columns that participate in the canonical tree. */
export interface LibraryFolderSourceRow {
  id: number
  parent_id: number | null
  name: string
  summary: string | null
  tags: string | null
  image_id: string | null
  sort_order: number | null
}

/**
 * Builds the canonical embedded folder list of one library. `syncIdForLocalId` returns the portable
 * id of a folder row (created/read by the caller) and participates in sorting, so the result is
 * independent of local serial ids. A parent outside the supplied set is treated as root; cycles are
 * rejected.
 */
export function libraryFolderPayloads(
  rows: readonly LibraryFolderSourceRow[],
  syncIdForLocalId: (localId: number) => string
): LibraryFolderPayload[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const ordered = [...rows].sort((left, right) => {
    const order = (left.sort_order ?? 0) - (right.sort_order ?? 0)
    if (order !== 0) return order
    return syncIdForLocalId(left.id).localeCompare(syncIdForLocalId(right.id))
  })
  const payloads: LibraryFolderPayload[] = ordered.map((row) => {
    const parentId =
      row.parent_id !== null && byId.has(row.parent_id) ? syncIdForLocalId(row.parent_id) : null
    return {
      id: syncIdForLocalId(row.id),
      parentId,
      name: row.name,
      summary: row.summary,
      tags: tagsFromColumn(row.tags),
      coverImageId: row.image_id,
      order: row.sort_order ?? 0
    }
  })
  // Validate that the flat list is representable as a tree (no cycles).
  const parentById = new Map(rows.map((row) => [row.id, row.parent_id]))
  for (const row of rows) {
    const visited = new Set<number>()
    let current: number | null = row.id
    while (current !== null && byId.has(current)) {
      if (visited.has(current)) {
        throw new Error(`notes.libraries: folder ${row.id} forms a cycle`)
      }
      visited.add(current)
      current = parentById.get(current) ?? null
    }
  }
  return payloads
}

/** Builds the canonical `notes.libraries` payload from the persisted row and its folder tree. */
export function libraryPayloadFromRow(
  row: LibraryPayloadRow,
  folders: readonly LibraryFolderPayload[]
): LibraryPayload {
  return {
    name: row.name,
    summary: row.summary,
    order: row.sort_order ?? 0,
    folders: [...folders]
  }
}

/** Builds the canonical `notes.library-entries` payload from resolved portable ids. */
export function libraryEntryPayloadFromRow(entry: LibraryEntryPayload): LibraryEntryPayload {
  return { ...entry }
}

/** The `images` columns that participate in the canonical payload. */
export interface ImagePayloadRow {
  data: string
} /** Builds the canonical `notes.images` payload: the data URL itself. */
export function imagePayloadFromRow(row: ImagePayloadRow): string {
  return row.data
}

/**
 * Builds the canonical `settings.app` payload from a settings snapshot.
 *
 * It is the same projection the local-write recorder appends and the applier parses, so a backup
 * stored these bytes re-exports byte-identically after a restore. The reader is a callback because
 * settings live in `settings.json`, not in the database the exporter transaction reads.
 */
export function settingsAppPayloadFromSettings(
  readSettings: () => Record<string, unknown>
): string {
  return portableSettingsPayload(readSettings())
}

/** Re-exported so the exporter/importer can share the single whitelist projection. */
export { pickPortableSettings }

/** The `harness_topic` columns that participate in the canonical `assistant.topics` payload. */
export interface TopicPayloadRow {
  title: string
  model: string | null
  selected_tools: string | null
  memory_scope: string | null
  created_at: string | null
  updated_at: string | null
  pinned_at: string | null
  archived_at: string | null
  plan_mode: boolean | null
  team_mode: boolean | null
}

/**
 * Builds the canonical `assistant.topics` payload from the persisted row.
 *
 * `workspaceKey` is derived from the owning workspace's path (see `appliers/topics.ts`): the local
 * `workspace_id` serial key is never part of the wire payload. The persisted timestamp text is
 * passed through verbatim, so a re-export after a restore produces the same bytes.
 */
export function topicPayloadFromRow(row: TopicPayloadRow, workspaceKey: string): TopicPayload {
  return {
    workspaceKey,
    title: row.title,
    model: row.model,
    selectedTools: row.selected_tools,
    memoryScope: row.memory_scope,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    pinnedAt: row.pinned_at,
    archivedAt: row.archived_at,
    // The schema defaults the two toggles to false; a legacy NULL row means "off".
    planMode: row.plan_mode ?? false,
    teamMode: row.team_mode ?? false
  }
}

/** The `harness_dialogue` columns that participate in the canonical `assistant.messages` payload. */
export interface MessagePayloadRow {
  role: HarnessRole
  content: string
  blocks: string | null
  created_at: string | null
}

/**
 * Builds the canonical `assistant.messages` payload from the persisted message row.
 *
 * `topicSyncId` is the portable `assistant.topics` id of the owning topic (never the local serial
 * key), so the message entity id derived from this payload is device-independent. `createdAt` is
 * required by the applier contract (it keys the deterministic id and the message order), so a row
 * without one is reported instead of producing an unusable payload.
 */
export function messagePayloadFromRow(row: MessagePayloadRow, topicSyncId: string): MessagePayload {
  if (typeof row.created_at !== 'string' || row.created_at === '') {
    throw new Error('assistant.messages: a message row has no created_at timestamp')
  }
  return {
    topicId: topicSyncId,
    role: row.role,
    content: row.content,
    blocks: row.blocks,
    createdAt: row.created_at
  }
}

/**
 * Builds the canonical `notes.todo-dependencies` payload for one `task_dependencies` row.
 *
 * The ids are the portable identities of the two todos (`notes.todos` sync ids), never local serial
 * keys, so the payload is device-independent and its entity id is the deterministic UUIDv5 of the
 * pair (see `appliers/todo-dependencies.ts`). Both the write core (local outbox row) and the backup
 * exporter use this builder, so the recorded bytes and the exported bytes are identical.
 */
export function todoDependencyPayload(
  taskId: string,
  dependsOnTaskId: string
): TodoDependencyPayload {
  return { taskId, dependsOnTaskId }
}

// The schedule builders live next to their appliers (the row shapes and the identity contract are
// shared with the applier); re-exporting them here keeps the "canonical payload builders" module the
// single import site for the exporter/importer and the write cores.
export {
  schedulePayloadFromRow,
  type SchedulePayload,
  type SchedulePayloadRefs,
  type ScheduleRowPayloadSource
} from './appliers/schedules.ts'
export {
  scheduleRunPayloadFromRow,
  type ScheduleRunPayload,
  type ScheduleRunRowPayloadSource
} from './appliers/schedule-runs.ts'
export {
  usagePayloadFromRow,
  usageSyncId,
  type UsagePayload,
  type UsagePayloadRefs,
  type UsageRowPayloadSource
} from './appliers/usage.ts'
