/**
 * PGlite-backed `DatasetImporter` for the backup restore path.
 *
 * The backup store verifies every chunk (hash + AEAD) before returning payloads, so this module
 * only has to apply already-authenticated data. The application goes through the **existing
 * dataset appliers** — the same code the sync engine uses — which keeps one mapping between the
 * portable `sync_id` and the domain rows for sync and restore alike.
 *
 * ## Upsert-only (default) vs replace
 *
 * Retrieving a backup is destructive by nature, but only when the caller says so:
 *
 * - `{ replace: false }` (default) upserts every entity present in the backup and never deletes
 *   anything. It is the safe "recover missing rows / roll back content" mode.
 * - `{ replace: true }` additionally deletes every mapped entity of each dataset **contained in the
 *   backup** that the backup no longer contains. Datasets absent from the backup are left untouched:
 *   a partial backup (one created with an explicit dataset selection) must never wipe the others.
 *   Unlike a sync snapshot, a restore is allowed to delete entities with pending local changes: the
 *   user explicitly asked to return the dataset to the backed-up state.
 *
 * ## What a restore deliberately does not do
 *
 * - It never reads or writes `data_change`: a restore is local recovery, not new sync work. Pending
 *   outbox rows written before the restore survive it (they describe edits the account may not have
 *   seen yet); reconciling them with a restored state is the sync engine's job.
 * - It never advances `data_sync_state.cursor`: the cursor describes what this device has received
 *   from the account, and a local restore does not change that. The backup's own cursor is only a
 *   note about when the snapshot was taken.
 *
 * ## Idempotency and partial-loss recovery
 *
 * Every write is a dataset-applier upsert, and an entity whose current canonical payload is already
 * byte-identical to the backup payload is skipped. Restoring the same backup twice therefore leaves
 * the domain tables byte-for-byte unchanged (including the timestamp bookkeeping columns the
 * appliers touch for real updates), creates no duplicates and reuses the existing `sync_id`s.
 *
 * Library placements are restored after documents and todos (`importPriority`): a placement carries
 * foreign keys into both tables. The links applier also tolerates a missing reference, so an unusual
 * backup order still converges, but the ordering makes the common case a single materialising pass.
 *
 * When a mapping still exists but its domain row is gone (a partially lost database), the stale
 * mapping is dropped first so the upsert recreates the row under the same portable id instead of
 * silently updating nothing.
 *
 * The module is Electron-free: the composition root injects `getOrm` (production) or a plain
 * drizzle handle (tests) plus the applier registry.
 */
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'
import type { RestoredDataset, RestoredEntity } from '../../backup/index.ts'
import type { Orm } from '../../../database/orm.ts'
import { data_entity_map } from '../../../database/schema/data-platform.ts'
import { todo_items } from '../../../database/schema/notes/todo.ts'
import { canonicalJson, hashPayload, BACKUP_RESTORE_HLC } from '../../domain/change.ts'
import { getSettingsAppStore } from '../../app/settings-sync.ts'
import type { RemoteChange } from '../../ports/cloud.ts'
import { parseDocumentPayload } from './appliers/documents.ts'
import { parseLibraryPayload } from './appliers/libraries.ts'
import {
  libraryEntrySyncId,
  type LibraryEntryKind
} from './appliers/library-entry-identity.ts'
import { parseLibraryEntryPayload } from './appliers/library-entries.ts'
import { parseImagePayload } from './appliers/images.ts'
import { messageSyncId, parseMessagePayload } from './appliers/messages.ts'
import { parseSchedulePayload } from './appliers/schedules.ts'
import { parseScheduleRunPayload, scheduleRunSyncId } from './appliers/schedule-runs.ts'
import { parseSettingsAppPayload, SETTINGS_APP_ENTITY_ID } from './appliers/settings.ts'
import { parseTodoDependencyPayload, todoDependencySyncId } from './appliers/todo-dependencies.ts'
import { parseTodoPayload } from './appliers/todos.ts'
import { parseTopicPayload, workspaceKeyForPath } from './appliers/topics.ts'
import { parseUsagePayload, usageSyncId } from './appliers/usage.ts'
import { DatasetAdapterError } from './errors.ts'
import {
  documentPayloadFromRow,
  libraryEntryPayloadFromRow,
  libraryFolderPayloads,
  libraryPayloadFromRow,
  messagePayloadFromRow,
  schedulePayloadFromRow,
  scheduleRunPayloadFromRow,
  settingsAppPayloadFromSettings,
  todoDependencyPayload,
  todoPayloadFromRow,
  topicPayloadFromRow,
  usagePayloadFromRow,
  type LibraryFolderSourceRow,
  type MessagePayloadRow,
  type ScheduleRowPayloadSource,
  type ScheduleRunRowPayloadSource,
  type TopicPayloadRow,
  type UsageRowPayloadSource
} from './payloads.ts'
import { LIBRARY_FOLDER_LOCAL_ID_PREFIX } from './appliers/library-identity.ts'
import {
  buildPluginsStatePayload,
  listPluginsStateRows,
  parsePluginsStatePayload,
  PLUGINS_STATE_DATASET,
  pluginsStatePayloadText,
  pluginsStateSyncId
} from './appliers/plugins-state.ts'
import { isSupportedBackupDataset } from './supported-datasets.ts'
import type { DatasetApplier, PgliteTransaction } from './sync-store.ts'

/** Options of one import run; `replace` defaults to `false` (upsert-only). */
export interface BackupImportOptions {
  readonly replace?: boolean
}

/** Per-dataset outcome of a restore. */
export interface BackupImportDatasetResult {
  /** Registry dataset id as stored in the backup (kept as a string; it may outlive the registry). */
  readonly id: string
  /** Entity payloads present in the backup (upserted, or already current and skipped). */
  readonly entities: number
  /** Mapped entities deleted because `replace` was set and the backup does not contain them. */
  readonly deleted: number
}

export interface BackupImportResult {
  readonly datasets: readonly BackupImportDatasetResult[]
  readonly totalEntities: number
  readonly totalDeleted: number
}

export interface PgliteBackupImporterOptions {
  /** Resolves the live drizzle handle; production passes `getOrm`. */
  readonly getDb: () => Promise<Orm>
  /** Applier registry that maps a dataset id onto its domain tables. */
  readonly appliers: DatasetApplier
  /**
   * Optional post-restore effect hook, run once after every dataset was applied and its transaction
   * committed. `plugins.state` uses it to deliver restored plugin snapshots to the plugins (the
   * restore itself is DB-only, exactly like a remote apply).
   */
  readonly afterImport?: () => void | Promise<void>
}

/** Entity after validation; `canonical` is what the current row is compared to. */
interface PreparedEntity {
  readonly entityId: string
  readonly payload: string
  readonly canonical: string
}

interface PreparedDataset {
  readonly id: DatasetId
  readonly entities: readonly PreparedEntity[]
}

interface DocumentCurrentRow {
  sync_id: string
  title: string
  summary: string | null
  tags: string | null
  content: string | null
}

interface LibraryCurrentRow {
  sync_id: string
  local_id: number
  name: string
  summary: string | null
  sort_order: number | null
}

interface LibraryFolderCurrentRow extends LibraryFolderSourceRow {
  sync_id: string | null
}

interface LibraryEntryCurrentRow {
  sync_id: string
  kind: LibraryEntryKind
  item_sync_id: string | null
  library_sync_id: string
  folder_id: number | null
  folder_sync_id: string | null
  sort_order: number | null
}

/** Current `harness_topic` row of one mapped topic, plus its owning workspace path. */
interface TopicCurrentRow extends TopicPayloadRow {
  sync_id: string
  id: number
  workspace_path: string
}

/** Current `harness_dialogue` row of one mapped message, plus its owning topic's portable id. */
interface MessageCurrentRow extends MessagePayloadRow {
  sync_id: string
  id: number
  topic_sync_id: string
}

/** One mapped `task_dependencies` edge plus the portable ids of the two todos it references. */
interface TodoDependencyCurrentRow {
  sync_id: string
  task_id: string
  depends_on_task_id: string
}

/** Current `scheduled_tasks` row of one mapped schedule, plus the portable ids it references. */
interface ScheduleCurrentRow extends ScheduleRowPayloadSource {
  sync_id: string
  id: string
  topic_id: string | null
  workspace_path: string | null
  target_workspace_path: string | null
}

/** Current `scheduled_task_runs` row of one mapped run, plus its schedule's portable id. */
interface ScheduleRunCurrentRow extends ScheduleRunRowPayloadSource {
  sync_id: string
  schedule_sync_id: string
}

/** Current `harness_dialogue_usage` row plus the portable ids of the two parents it references. */
interface UsageCurrentRow extends UsageRowPayloadSource {
  sync_id: string
  topic_sync_id: string
  dialogue_sync_id: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Restore order within one import call: referenced datasets before the datasets that reference them.
 *
 * Images, topics and libraries go first (`documents_content.image_id` / `todo_items.image_id` /
 * `library_folders.image_id` foreign keys, a message's topic FK, and placement references), then
 * documents/todos/messages/schedules, then library placements and assistant usage, and finally
 * todo dependencies and schedule runs.
 * Datasets written through their appliers tolerate a missing reference by deferring it, but ordering
 * makes the restore materialise the referencing rows in its own transaction instead of relying on a
 * replay hook.
 */
function importPriority(dataset: DatasetId): number {
  switch (dataset) {
    case 'notes.images':
    case 'assistant.topics':
      return 0
    case 'notes.libraries':
    case 'plugins.state':
      return 1
    case 'notes.documents':
    case 'notes.todos':
    case 'assistant.messages':
    case 'assistant.schedules':
      return 2
    case 'notes.library-entries':
    case 'assistant.usage':
      return 3
    case 'notes.todo-dependencies':
    case 'assistant.schedule-runs':
      return 4
    default:
      return 1
  }
}

export class PgliteBackupImporter {
  private readonly getDb: () => Promise<Orm>
  private readonly appliers: DatasetApplier
  private readonly afterImport: (() => void | Promise<void>) | undefined

  constructor(options: PgliteBackupImporterOptions) {
    if (!options || typeof options !== 'object') {
      throw new Error('PgliteBackupImporter requires an options object')
    }
    if (typeof options.getDb !== 'function') {
      throw new Error('PgliteBackupImporter requires a getDb function')
    }
    if (!options.appliers || typeof options.appliers.apply !== 'function') {
      throw new Error('PgliteBackupImporter requires a dataset applier')
    }
    this.getDb = options.getDb
    this.appliers = options.appliers
    this.afterImport = options.afterImport
  }

  async importDatasets(
    datasets: readonly RestoredDataset[],
    options: BackupImportOptions = {}
  ): Promise<BackupImportResult> {
    const replace = options.replace ?? false
    if (typeof replace !== 'boolean') {
      throw new DatasetAdapterError('invalid-argument', 'replace must be a boolean')
    }
    // Validate every payload before touching the database: a malformed payload must fail the whole
    // restore without leaving earlier datasets half-applied.
    const prepared = datasets.map((dataset) => this.prepareDataset(dataset))
    const db = await this.getDb()
    const results: BackupImportDatasetResult[] = []
    // One transaction per dataset: the notes domains are independent, and a large restore does not
    // need one giant transaction. Every dataset is internally all-or-nothing.
    //
    // Images go first: `documents_content.image_id`, `todo_items.image_id` and
    // `library_folders.image_id` are foreign keys into `images`, so a backup restored in its stored
    // order (which may list libraries before images) would otherwise fail.
    // otherwise drop a cover/document image reference because the referenced row does not exist
    // yet. The result order inside the reply is irrelevant to callers (they key by dataset id).
    const ordered = [...prepared].sort(
      (left, right) => importPriority(left.id) - importPriority(right.id)
    )
    for (const dataset of ordered) {
      results.push(await this.importDataset(db, dataset, replace))
    }
    let totalEntities = 0
    let totalDeleted = 0
    for (const result of results) {
      totalEntities += result.entities
      totalDeleted += result.deleted
    }
    // Post-restore effects run after every dataset transaction committed: a plugin snapshot is
    // delivered to its plugin here (`plugins.state`), never inside the restore transaction.
    if (this.afterImport !== undefined) {
      try {
        await this.afterImport()
      } catch {
        // A failed delivery must not fail the restore: the store of record already holds the data and
        // the effect runner retries on the next trigger.
      }
    }
    return { datasets: results, totalEntities, totalDeleted }
  }

  private prepareDataset(dataset: RestoredDataset): PreparedDataset {
    if (!isSupportedBackupDataset(dataset.id)) {
      throw new DatasetAdapterError(
        'unsupported-dataset',
        `No dataset importer is registered for "${dataset.id}"; this build cannot restore it`
      )
    }
    const id = dataset.id as DatasetId
    return { id, entities: dataset.entities.map((entity) => this.prepareEntity(id, entity)) }
  }

  private prepareEntity(dataset: DatasetId, entity: RestoredEntity): PreparedEntity {
    if (typeof entity.payload !== 'string') {
      throw new DatasetAdapterError(
        'invalid-payload',
        `${dataset} entity "${entity.entityId}" has a binary payload; this dataset stores text`
      )
    }
    const payload = entity.payload
    try {
      switch (dataset) {
        case 'notes.documents': {
          const parsed = parseDocumentPayload(payload)
          return {
            entityId: entity.entityId,
            payload,
            canonical: canonicalJson({
              title: parsed.title,
              summary: parsed.summary,
              tags: parsed.tags,
              content: parsed.content
            })
          }
        }
        case 'notes.todos':
          return {
            entityId: entity.entityId,
            payload,
            canonical: canonicalJson(parseTodoPayload(payload))
          }
        case 'notes.todo-dependencies': {
          // The entity id is derived from the two referenced portable ids; a payload that does not
          // hash to it would restore a set member under the wrong identity.
          const parsed = parseTodoDependencyPayload(payload)
          if (todoDependencySyncId(parsed.taskId, parsed.dependsOnTaskId) !== entity.entityId) {
            throw new DatasetAdapterError(
              'invalid-payload',
              `${dataset} entity "${entity.entityId}" does not match its referenced pair`
            )
          }
          return { entityId: entity.entityId, payload, canonical: canonicalJson(parsed) }
        }
        case 'assistant.schedules':
          // The normalized parse is the canonical shape (nullable fields defaulted), so comparing it
          // with the re-exported payload is byte-safe.
          return {
            entityId: entity.entityId,
            payload,
            canonical: canonicalJson(parseSchedulePayload(payload))
          }
        case 'assistant.schedule-runs': {
          const parsed = parseScheduleRunPayload(payload)
          // Content-addressed id: a payload that does not hash to it would restore the run under the
          // wrong identity.
          if (scheduleRunSyncId(parsed.scheduleId, parsed.startedAt) !== entity.entityId) {
            throw new DatasetAdapterError(
              'invalid-payload',
              `${dataset} entity "${entity.entityId}" does not match its payload`
            )
          }
          return { entityId: entity.entityId, payload, canonical: canonicalJson(parsed) }
        }
        case 'notes.libraries':
          return {
            entityId: entity.entityId,
            payload,
            canonical: canonicalJson(parseLibraryPayload(payload))
          }
        case 'notes.library-entries': {
          const parsed = parseLibraryEntryPayload(payload)
          if (libraryEntrySyncId(parsed.kind, parsed.itemId) !== entity.entityId) {
            throw new DatasetAdapterError(
              'invalid-payload',
              `${dataset} entity "${entity.entityId}" does not match its item identity`
            )
          }
          return { entityId: entity.entityId, payload, canonical: canonicalJson(parsed) }
        }
        case 'notes.images':
          // The data URL is its own canonical form; parsing also proves the md5 matches the id.
          parseImagePayload(entity.entityId, payload)
          return { entityId: entity.entityId, payload, canonical: payload }
        case 'assistant.topics':
          // The normalized parse is the canonical shape (optional fields defaulted), so comparing it
          // with the re-exported payload is byte-safe.
          return {
            entityId: entity.entityId,
            payload,
            canonical: canonicalJson(parseTopicPayload(payload))
          }
        case 'assistant.messages': {
          const parsed = parseMessagePayload(payload)
          // The entity id is derived from the payload; a payload that does not hash to it would
          // restore the message under the wrong content-addressed identity.
          if (messageSyncId(parsed) !== entity.entityId) {
            throw new DatasetAdapterError(
              'invalid-payload',
              `${dataset} entity "${entity.entityId}" does not match its payload`
            )
          }
          return { entityId: entity.entityId, payload, canonical: canonicalJson(parsed) }
        }
        case 'assistant.usage': {
          const parsed = parseUsagePayload(payload)
          // The entity id is derived from the two portable parent ids; a payload that does not hash
          // to it would restore the usage row under the wrong identity (and could duplicate tokens).
          if (usageSyncId(parsed.topicId, parsed.dialogueId) !== entity.entityId) {
            throw new DatasetAdapterError(
              'invalid-payload',
              `${dataset} entity "${entity.entityId}" does not match its payload`
            )
          }
          return { entityId: entity.entityId, payload, canonical: canonicalJson(parsed) }
        }
        case 'settings.app': {
          // The allow-list parser drops non-whitelisted keys; its normalized projection is the
          // canonical form the exporter wrote, so the "already current" comparison is byte-safe.
          const parsed = parseSettingsAppPayload(payload)
          return { entityId: entity.entityId, payload, canonical: canonicalJson(parsed) }
        }
        case 'plugins.state': {
          const parsed = parsePluginsStatePayload(payload)
          // The entity id is the deterministic UUIDv5 of the plugin id; a payload that does not
          // match would restore a plugin's state under another plugin's identity.
          if (pluginsStateSyncId(parsed.pluginId) !== entity.entityId) {
            throw new DatasetAdapterError(
              'invalid-payload',
              `${dataset} entity "${entity.entityId}" does not match its plugin id`
            )
          }
          return {
            entityId: entity.entityId,
            payload,
            canonical: pluginsStatePayloadText(parsed)
          }
        }
        default:
          throw new DatasetAdapterError(
            'unsupported-dataset',
            `No canonical payload parser is registered for "${dataset}"`
          )
      }
    } catch (error) {
      if (error instanceof DatasetAdapterError) throw error
      throw new DatasetAdapterError(
        'invalid-payload',
        `${dataset} entity "${entity.entityId}" was rejected: ${errorMessage(error)}`
      )
    }
  }

  private async importDataset(
    db: Orm,
    dataset: PreparedDataset,
    replace: boolean
  ): Promise<BackupImportDatasetResult> {
    return db.transaction(async (tx): Promise<BackupImportDatasetResult> => {
      const present = new Set(dataset.entities.map((entity) => entity.entityId))
      const mapped = await this.readMappings(tx, dataset.id)
      let deleted = 0
      if (replace) {
        for (const [syncId, localId] of mapped) {
          if (present.has(syncId)) continue
          // Settings are never deleted by a restore: a snapshot without the settings entity means
          // "that backup had no portable settings", not "erase the user's preferences". Plugin state
          // is the same: a backup without a plugin's entity does not mean its local data should go.
          if (dataset.id === 'settings.app' || dataset.id === PLUGINS_STATE_DATASET) continue
          // Route the delete through the applier so the dataset owns what a removed entity means
          // (documents also delete their body row, libraries their folders, images only when no
          // foreign key still references them, ...).
          await this.appliers.apply(
            tx,
            this.remoteChange(dataset.id, syncId, 'delete', '{}', deleted)
          )
          if (dataset.id === 'notes.images' && (await this.imageStillReferenced(tx, localId))) {
            // The applier kept a still-referenced image (and its mapping); a restore must not claim
            // it deleted data the UI still uses.
            continue
          }
          deleted += 1
        }
      }
      const current = await this.readCurrentPayloads(tx, dataset.id)
      let seq = deleted
      for (const entity of dataset.entities) {
        if (mapped.has(entity.entityId)) {
          const currentPayload = current.get(entity.entityId)
          if (currentPayload === entity.canonical) {
            // Already in the backed-up state: a second restore of the same backup writes nothing.
            continue
          }
          if (currentPayload === undefined) {
            // A mapping whose domain row is gone (partial data loss). The applier's upsert would
            // only update a row that no longer exists, so drop the stale mapping first; the upsert
            // below then recreates the row under the same portable id.
            await this.appliers.apply(
              tx,
              this.remoteChange(dataset.id, entity.entityId, 'delete', '{}', seq)
            )
            seq += 1
          }
        }
        await this.appliers.apply(
          tx,
          this.remoteChange(dataset.id, entity.entityId, 'upsert', entity.payload, seq)
        )
        seq += 1
      }
      return { id: dataset.id, entities: dataset.entities.length, deleted }
    })
  }

  /** Maps every portable id of `dataset` to the local key it currently owns. */
  private async readMappings(
    tx: PgliteTransaction,
    dataset: DatasetId
  ): Promise<Map<string, string>> {
    // Folder mappings share the `notes.libraries` dataset id but are not library entities: only the
    // bare serial local ids name libraries, so a snapshot restore must never delete a folder as if
    // it were a library (its owning library's payload already reconciles the tree).
    const libraryRowsOnly = dataset === 'notes.libraries' ? sql` and local_id ~ '^[0-9]+$'` : sql``
    const result = await tx.execute(sql`
      select sync_id, local_id from data_entity_map where dataset = ${dataset}${libraryRowsOnly}
    `)
    const mapped = new Map<string, string>()
    for (const row of result.rows as unknown as Array<{ sync_id: string; local_id: string }>) {
      mapped.set(row.sync_id, row.local_id)
    }
    return mapped
  }

  /** Current canonical payload of every mapped entity of `dataset`. */
  private readCurrentPayloads(
    tx: PgliteTransaction,
    dataset: DatasetId
  ): Promise<Map<string, string>> {
    switch (dataset) {
      case 'notes.documents':
        return this.readCurrentDocuments(tx)
      case 'notes.library-entries':
        return this.readCurrentLibraryEntries(tx)
      case 'notes.todos':
        return this.readCurrentTodos(tx)
      case 'notes.todo-dependencies':
        return this.readCurrentTodoDependencies(tx)
      case 'assistant.schedules':
        return this.readCurrentSchedules(tx)
      case 'assistant.schedule-runs':
        return this.readCurrentScheduleRuns(tx)
      case 'notes.libraries':
        return this.readCurrentLibraries(tx)
      case 'notes.images':
        return this.readCurrentImages(tx)
      case 'assistant.topics':
        return this.readCurrentTopics(tx)
      case 'assistant.messages':
        return this.readCurrentMessages(tx)
      case 'assistant.usage':
        return this.readCurrentUsage(tx)
      case 'settings.app':
        return this.readCurrentSettings()
      case 'plugins.state':
        return this.readCurrentPluginsState(tx)
      default:
        throw new DatasetAdapterError(
          'unsupported-dataset',
          `No current-payload reader is registered for "${dataset}"`
        )
    }
  }

  /** True while a kept image is still referenced, so the restore does not report it as deleted. */
  private async imageStillReferenced(tx: PgliteTransaction, imageId: string): Promise<boolean> {
    const rows = await tx.execute(sql`select 1 from images where id = ${imageId} limit 1`)
    return rows.rows.length > 0
  }

  /**
   * Current canonical settings payload read from the live settings store (port wired by
   * `ipc/settings.ts`). Without the port the map is empty, so a restore applies the payload
   * instead of silently skipping it.
   */
  private readCurrentSettings(): Promise<Map<string, string>> {
    const store = getSettingsAppStore()
    if (store === null) return Promise.resolve(new Map())
    const payload = settingsAppPayloadFromSettings(() => store.readAll())
    return Promise.resolve(new Map([[SETTINGS_APP_ENTITY_ID, payload]]))
  }

  /**
   * Current canonical payload of every plugin's stored state, keyed by its portable entity id.
   *
   * The store of record is the dataset table itself, so the current value is rebuilt from the row
   * exactly like the exporter does; a second restore of the same backup therefore finds an identical
   * canonical payload and writes nothing.
   */
  private async readCurrentPluginsState(tx: PgliteTransaction): Promise<Map<string, string>> {
    const rows = await listPluginsStateRows(tx)
    const current = new Map<string, string>()
    for (const row of rows) {
      current.set(
        pluginsStateSyncId(row.pluginId),
        pluginsStatePayloadText(
          buildPluginsStatePayload(
            row.pluginId,
            row.rev,
            JSON.parse(row.data) as unknown,
            row.updatedAt
          )
        )
      )
    }
    return current
  }

  /**
   * Current canonical payload of every mapped topic, keyed by its portable id.
   *
   * A still-deferred topic (its `local_id` is the deferral marker) has no current payload: the
   * importer treats it as a stale mapping and re-applies the backup entity, which either
   * materialises it or defers again.
   */
  private async readCurrentTopics(tx: PgliteTransaction): Promise<Map<string, string>> {
    const result = await tx.execute(sql`
      select m.sync_id as sync_id, t.id, t.title, t.model, t.selected_tools, t.memory_scope,
             t.created_at, t.updated_at, t.pinned_at, t.archived_at, t.plan_mode, t.team_mode,
             w.path as workspace_path
      from data_entity_map m
      join harness_topic t on t.id::text = m.local_id
      join workspace w on w.id = t.workspace_id
      where m.dataset = 'assistant.topics' and m.local_id ~ '^[0-9]+$'
    `)
    const current = new Map<string, string>()
    for (const row of result.rows as unknown as TopicCurrentRow[]) {
      current.set(
        row.sync_id,
        canonicalJson(topicPayloadFromRow(row, workspaceKeyForPath(row.workspace_path)))
      )
    }
    return current
  }

  /**
   * Current canonical payload of every mapped message, keyed by its content-addressed id.
   *
   * The payload references the topic's portable id, so the query joins the topic mapping. Deferred
   * messages (a `pending:` local id) have no current payload and are re-applied by the importer.
   */
  private async readCurrentMessages(tx: PgliteTransaction): Promise<Map<string, string>> {
    const result = await tx.execute(sql`
      select m.sync_id as sync_id, d.id, d.role, d.content, d.blocks, d.created_at,
             tm.sync_id as topic_sync_id
      from data_entity_map m
      join harness_dialogue d on d.id::text = m.local_id
      join data_entity_map tm
        on tm.dataset = 'assistant.topics' and tm.local_id = d.topic_id::text
      where m.dataset = 'assistant.messages' and m.local_id ~ '^[0-9]+$'
    `)
    const current = new Map<string, string>()
    for (const row of result.rows as unknown as MessageCurrentRow[]) {
      current.set(row.sync_id, canonicalJson(messagePayloadFromRow(row, row.topic_sync_id)))
    }
    return current
  }

  /**
   * Current canonical payload of every mapped usage row.
   *
   * The payload references the topic's and the assistant reply's portable ids, so the query joins
   * both mappings instead of storing a copy. A still-deferred usage row (a `pending:` local id) has
   * no current payload and is re-applied by the importer.
   */
  private async readCurrentUsage(tx: PgliteTransaction): Promise<Map<string, string>> {
    const result = await tx.execute(sql`
      select m.sync_id as sync_id, u.provider, u.model, u.input_tokens, u.output_tokens,
             u.total_tokens, u.calls, u.usage_metadata, u.created_at,
             tm.sync_id as topic_sync_id, dm.sync_id as dialogue_sync_id
      from data_entity_map m
      join harness_dialogue_usage u on u.id::text = m.local_id
      join data_entity_map tm
        on tm.dataset = 'assistant.topics' and tm.local_id = u.topic_id::text
      join data_entity_map dm
        on dm.dataset = 'assistant.messages' and dm.local_id = u.dialogue_id::text
      where m.dataset = 'assistant.usage' and m.local_id ~ '^[0-9]+$'
    `)
    const current = new Map<string, string>()
    for (const row of result.rows as unknown as UsageCurrentRow[]) {
      current.set(
        row.sync_id,
        canonicalJson(
          usagePayloadFromRow(row, {
            topicId: row.topic_sync_id,
            dialogueId: row.dialogue_sync_id
          })
        )
      )
    }
    return current
  }

  /**
   * Current canonical payload of every mapped image: the stored data URL, keyed by the portable
   * content-addressed id. Reading the data URL directly is enough because the payload *is* the data
   * URL and the md5 identity is derived from it.
   */
  private async readCurrentImages(tx: PgliteTransaction): Promise<Map<string, string>> {
    const result = await tx.execute(sql`
      select m.sync_id as sync_id, i.data as data
      from data_entity_map m
      join images i on i.id = m.local_id
      where m.dataset = 'notes.images'
    `)
    const current = new Map<string, string>()
    for (const row of result.rows as unknown as Array<{ sync_id: string; data: string }>) {
      current.set(row.sync_id, row.data)
    }
    return current
  }

  /** Current canonical payload of every mapped library, including its embedded folder tree. */
  private async readCurrentLibraries(tx: PgliteTransaction): Promise<Map<string, string>> {
    const libraryResult = await tx.execute(sql`
      select m.sync_id as sync_id, l.id as local_id, l.name, l.summary, l.sort_order
      from data_entity_map m
      join libraries l on l.id = cast(m.local_id as integer)
      where m.dataset = 'notes.libraries' and m.local_id ~ '^[0-9]+$'
    `)
    const folderResult = await tx.execute(sql`
      select f.id, f.library_id, f.parent_id, f.name, f.summary, f.tags, f.image_id, f.sort_order,
             m.sync_id as sync_id
      from library_folders f
      left join data_entity_map m
        on m.dataset = 'notes.libraries'
       and m.local_id = ${LIBRARY_FOLDER_LOCAL_ID_PREFIX} || f.id::text
    `)
    const foldersByLibrary = new Map<number, LibraryFolderCurrentRow[]>()
    for (const row of folderResult.rows as unknown as Array<LibraryFolderCurrentRow & { library_id: number }>) {
      const bucket = foldersByLibrary.get(row.library_id) ?? []
      bucket.push(row)
      foldersByLibrary.set(row.library_id, bucket)
    }
    const current = new Map<string, string>()
    for (const row of libraryResult.rows as unknown as LibraryCurrentRow[]) {
      const folders = foldersByLibrary.get(row.local_id) ?? []
      if (folders.some((folder) => !folder.sync_id)) continue
      const syncIdByLocalId = new Map(folders.map((folder) => [folder.id, folder.sync_id as string]))
      const payloadFolders = libraryFolderPayloads(
        folders,
        (localId) => syncIdByLocalId.get(localId) as string
      )
      current.set(
        row.sync_id,
        canonicalJson(
          libraryPayloadFromRow(
            { name: row.name, summary: row.summary, sort_order: row.sort_order },
            payloadFolders
          )
        )
      )
    }
    return current
  }

  /** Current canonical payload of every mapped document (text columns only, so no driver mapping). */
  private async readCurrentDocuments(tx: PgliteTransaction): Promise<Map<string, string>> {
    const result = await tx.execute(sql`
      select m.sync_id as sync_id, d.title, d.summary, d.tags, c.content
      from data_entity_map m
      join documents d on d.id = cast(m.local_id as integer)
      left join documents_content c on c.doc_id = d.id
      where m.dataset = 'notes.documents' and m.local_id ~ '^[0-9]+$'
    `)
    const current = new Map<string, string>()
    for (const row of result.rows as unknown as DocumentCurrentRow[]) {
      current.set(row.sync_id, canonicalJson(documentPayloadFromRow(row, row.content)))
    }
    return current
  }

  /** Current canonical payload of every mapped placement entry. */
  private async readCurrentLibraryEntries(tx: PgliteTransaction): Promise<Map<string, string>> {
    const result = await tx.execute(sql`
      select m.sync_id as sync_id,
             case when e.document_id is not null then 'doc' else 'todo' end as kind,
             case when e.document_id is not null then dm.sync_id else tm.sync_id end as item_sync_id,
             lm.sync_id as library_sync_id,
             e.folder_id,
             fm.sync_id as folder_sync_id,
             e.sort_order
      from data_entity_map m
      join library_entries e on e.id::text = m.local_id
      join data_entity_map lm
        on lm.dataset = 'notes.libraries' and lm.local_id = e.library_id::text
      left join data_entity_map dm
        on dm.dataset = 'notes.documents' and dm.local_id = e.document_id::text
      left join data_entity_map tm
        on tm.dataset = 'notes.todos' and tm.local_id = e.todo_id::text
      left join data_entity_map fm
        on fm.dataset = 'notes.libraries'
       and fm.local_id = ${LIBRARY_FOLDER_LOCAL_ID_PREFIX} || e.folder_id::text
      where m.dataset = 'notes.library-entries' and m.local_id ~ '^[0-9]+$'
    `)
    const current = new Map<string, string>()
    for (const row of result.rows as unknown as LibraryEntryCurrentRow[]) {
      if (!row.item_sync_id) continue
      if (row.folder_id !== null && row.folder_sync_id === null) continue
      current.set(
        row.sync_id,
        canonicalJson(
          libraryEntryPayloadFromRow({
            kind: row.kind,
            itemId: row.item_sync_id,
            libraryId: row.library_sync_id,
            folderId: row.folder_sync_id,
            order: row.sort_order ?? 0
          })
        )
      )
    }
    return current
  }

  /** Current canonical payload of every mapped todo, read through the column-type-mapped builder. */
  private async readCurrentTodos(tx: PgliteTransaction): Promise<Map<string, string>> {
    const rows = await tx
      .select({ syncId: data_entity_map.sync_id, todo: todo_items })
      .from(data_entity_map)
      .innerJoin(todo_items, sql`${todo_items.id} = cast(${data_entity_map.local_id} as integer)`)
      .where(
        sql`${data_entity_map.dataset} = 'notes.todos' and ${data_entity_map.local_id} ~ '^[0-9]+$'`
      )
    const current = new Map<string, string>()
    for (const row of rows) {
      current.set(row.syncId, canonicalJson(todoPayloadFromRow(row.todo)))
    }
    return current
  }

  /**
   * Current canonical payload of every mapped todo-dependency edge.
   *
   * The payload is derived from the portable ids of the two referenced todos, so the query joins the
   * todo mappings instead of storing a copy. A mapped edge whose todo mapping is gone (or a
   * still-deferred edge, whose `local_id` is a `pending:` marker) has no current payload: the
   * importer treats it as a stale mapping and re-applies the backup entity.
   */
  private async readCurrentTodoDependencies(tx: PgliteTransaction): Promise<Map<string, string>> {
    const result = await tx.execute(sql`
      select m.sync_id as sync_id, tm.sync_id as task_id,
             dm.sync_id as depends_on_task_id
      from data_entity_map m
      join task_dependencies d on d.id::text = m.local_id
      join data_entity_map tm
        on tm.dataset = 'notes.todos' and tm.local_id = d.task_id::text
      join data_entity_map dm
        on dm.dataset = 'notes.todos' and dm.local_id = d.depends_on_task_id::text
      where m.dataset = 'notes.todo-dependencies'
    `)
    const current = new Map<string, string>()
    for (const row of result.rows as unknown as TodoDependencyCurrentRow[]) {
      current.set(
        row.sync_id,
        canonicalJson(todoDependencyPayload(row.task_id, row.depends_on_task_id))
      )
    }
    return current
  }

  /**
   * Current canonical payload of every mapped schedule.
   *
   * The portable references (workspace keys, target session) are resolved through the workspace
   * paths and the topic mapping, exactly like the exporter does. A still-deferred schedule (a
   * `pending:` local id) has no current payload and is re-applied by the importer.
   */
  private async readCurrentSchedules(tx: PgliteTransaction): Promise<Map<string, string>> {
    const result = await tx.execute(sql`
      select m.sync_id as sync_id, s.id, s.title, s.prompt, s.enabled, s.when_kind, s.when_json,
             s.next_run_at, s.last_run_at, s.last_status, s.created_at, s.updated_at,
             s.target_mode, s.target_memory_scope, s.agent_config, s.model,
             w.path as workspace_path, tw.path as target_workspace_path,
             tm.sync_id as topic_id
      from data_entity_map m
      join scheduled_tasks s on s.id = m.local_id
      left join workspace w on w.id = s.workspace_id
      left join workspace tw on tw.id = s.target_workspace_id
      left join data_entity_map tm
        on tm.dataset = 'assistant.topics' and tm.local_id = s.topic_id::text
      where m.dataset = 'assistant.schedules'
    `)
    const current = new Map<string, string>()
    for (const row of result.rows as unknown as ScheduleCurrentRow[]) {
      try {
        current.set(
          row.sync_id,
          canonicalJson(
            schedulePayloadFromRow(row, {
              workspaceKey:
                row.workspace_path === null ? null : workspaceKeyForPath(row.workspace_path),
              targetWorkspaceKey:
                row.target_workspace_path === null
                  ? null
                  : workspaceKeyForPath(row.target_workspace_path),
              topicId: row.topic_id
            })
          )
        )
      } catch {
        // A legacy row whose columns are invalid has no canonical current value; omitting it makes
        // the importer treat the mapping as stale and re-apply the backup entity (or delete it in
        // replace mode) instead of failing the whole restore.
        continue
      }
    }
    return current
  }

  /**
   * Current canonical payload of every mapped schedule run.
   *
   * The payload references the schedule's portable id, so the query joins the schedule mapping. A
   * still-deferred run (a `pending:` local id) has no current payload and is re-applied.
   */
  private async readCurrentScheduleRuns(tx: PgliteTransaction): Promise<Map<string, string>> {
    const result = await tx.execute(sql`
      select m.sync_id as sync_id, r.status, r.ran_at, r.detail,
             sm.sync_id as schedule_sync_id
      from data_entity_map m
      join scheduled_task_runs r on r.id::text = m.local_id
      join data_entity_map sm
        on sm.dataset = 'assistant.schedules' and sm.local_id = r.task_id
      where m.dataset = 'assistant.schedule-runs'
    `)
    const current = new Map<string, string>()
    for (const row of result.rows as unknown as ScheduleRunCurrentRow[]) {
      current.set(row.sync_id, canonicalJson(scheduleRunPayloadFromRow(row, row.schedule_sync_id)))
    }
    return current
  }

  /**
   * Builds the synthetic remote change the applier consumes.
   *
   * `seq`, `hlc` and `payloadHash` are required by the wire type but not interpreted by an applier;
   * defaults are safe because the applier only reads dataset/entityId/op/payload.
   */
  private remoteChange(
    dataset: DatasetId,
    entityId: string,
    op: 'upsert' | 'delete',
    payload: string,
    seq: number
  ): RemoteChange {
    return {
      seq,
      dataset,
      entityId,
      op,
      hlc: BACKUP_RESTORE_HLC,
      payload,
      payloadHash: hashPayload(payload)
    }
  }
}

/** Builds the real importer for `getDb` (production: `createPgliteBackupImporter({ getDb: getOrm, appliers })`). */
export function createPgliteBackupImporter(
  options: PgliteBackupImporterOptions
): PgliteBackupImporter {
  return new PgliteBackupImporter(options)
}
