/**
 * PGlite-backed `DatasetExporter` for the backup feature.
 *
 * The exporter reads the domain tables of every requested dataset and returns the canonical entity
 * payloads a backup stores. Two properties matter:
 *
 * 1. **Byte-identical payloads.** The payload strings are produced with the same canonical
 *    builders the change recorder uses (see `payloads.ts`), so `backup -> restore` round-trips to
 *    the exact bytes the sync layer would have sent. Every current dataset uses canonical JSON
 *    except `notes.images`, whose canonical form is the data URL itself (the md5 identity is
 *    derived from it).
 * 2. **Portable identities.** A backup entity is keyed by `data_entity_map.sync_id`, never by the
 *    historical local serial key. Rows written before the data platform was enabled have no
 *    mapping yet, so the exporter creates one through the recorder's `syncIdFor()` inside the
 *    export transaction: a backup must never reference an entity that cannot be synced.
 *
 * ## Supported datasets
 *
 * `notes.documents`, `notes.todos`, `notes.todo-dependencies`, `notes.libraries`,
 * `notes.library-entries`, `notes.images`, `assistant.topics`, `assistant.messages`, `assistant.usage`,
 * `assistant.schedules` and `assistant.schedule-runs` have an exporter (the datasets whose appliers
 * and canonical payloads exist). `settings.app` is supported only when a settings store reader is wired: it is a single
 * entity read from `settings.json`, not a database table, so the exporter cannot produce it without
 * the store port. Requesting any other dataset throws `unsupported-dataset` instead of silently
 * writing an empty dataset into a backup. The IPC service narrows the *default* backup selection
 * with `supports()`; an explicit request for an unsupported dataset is the caller's error and
 * surfaces as `invalid-argument`.
 *
 * For `notes.libraries` the folder rows are embedded in the library payload (see
 * `appliers/libraries.ts`), and their portable ids are created through the same `syncIdFor()`
 * identity map the sync recorder uses (`local_id` prefixed with `folder:`). For `notes.images`
 * the identity is content-addressed: the local key is the md5 of the data URL and the portable
 * id is its deterministic UUIDv5, so no random id is generated for an image.
 *
 * `notes.document-links` exports one entity per `directory_documents` row: its payload references
 * the document's and directory's portable ids, and its entity id is the deterministic UUIDv5 of that
 * pair. The exporter resolves both identities through `syncIdFor()` (creating a missing mapping for
 * a link written before the platform was enabled) and repairs the link's own mapping, so a restore
 * writes the same portable set members the sync layer would have sent.
 *
 * `assistant.topics` exports one entity per `harness_topic` row; its payload identifies the owning
 * workspace by the path-derived `workspaceKey` instead of the local serial key (see
 * `appliers/topics.ts`). `assistant.messages` exports one entity per `harness_dialogue` row; the
 * entity id is the deterministic UUIDv5 of the canonical payload (content-addressed, see
 * `appliers/messages.ts`), so the exporter derives the identity the sync recorder writes and repairs
 * the mapping for a message written before the platform was enabled.
 *
 * `assistant.usage` exports one entity per `harness_dialogue_usage` row. The payload references the
 * topic's and the assistant reply's portable ids (never the local `workspace_id` / `provider_id`
 * serials) and the entity id is the deterministic UUIDv5 of that pair (see `appliers/usage.ts`), so
 * the exporter derives exactly the identity the recorder writes and repairs the mapping for a usage
 * row written before the platform was enabled.
 *
 * ## Cursor
 *
 * `data_sync_state.cursor` for `stateId` (production: `DATA_PLATFORM_SYNC_STATE_ID`) is recorded in
 * the snapshot; a profile that has never synced has no row and reports 0. The exporter only reads
 * here — creating the sync-state row is the sync engine's job.
 *
 * The module is Electron-free: the composition root injects `getOrm` (production) or a plain
 * drizzle handle (tests).
 */
import { asc, eq, sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'
import type { Orm } from '../../../database/orm.ts'
import { data_sync_state } from '../../../database/schema/data-platform.ts'
import { todo_items } from '../../../database/schema/notes/todo.ts'
import { ChangeRecorder } from '../../app/change-recorder.ts'
import type {
  BackupDatasetPayload,
  BackupEntityPayload,
  BackupSnapshot,
  DatasetExporter
} from '../../ipc/service.ts'
import { canonicalJson } from '../../domain/change.ts'
import { createHlcClock } from '../../domain/hlc.ts'
import { getSettingsAppStore } from '../../app/settings-sync.ts'
import { resolveMessagePortableIdentity } from '../../../database/mapper/harness/assistant-record.ts'
import { DatasetAdapterError } from './errors.ts'
import { isSupportedBackupDataset } from './supported-datasets.ts'
import {
  documentPayloadFromRow,
  imagePayloadFromRow,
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
  type LibraryFolderSourceRow,
  type ScheduleRowPayloadSource,
  type ScheduleRunRowPayloadSource,
  type TopicPayloadRow,
  type UsageRowPayloadSource
} from './payloads.ts'
import { ensureEntityMapping } from './appliers/deferred.ts'
import {
  libraryEntrySyncId,
  type LibraryEntryKind
} from './appliers/library-entry-identity.ts'
import { libraryFolderLocalId } from './appliers/library-identity.ts'
import { imageIdFromDataUrl, imageSyncIdFromImageId, parseImagePayload } from './appliers/images.ts'
import { messageSyncId } from './appliers/messages.ts'
import { scheduleRunSyncId } from './appliers/schedule-runs.ts'
import { SETTINGS_APP_ENTITY_ID, SETTINGS_APP_LOCAL_ID } from './appliers/settings.ts'
import {
  buildPluginsStatePayload,
  listPluginsStateRows,
  PLUGINS_STATE_DATASET,
  pluginsStatePayloadText,
  pluginsStateSyncId
} from './appliers/plugins-state.ts'
import { todoDependencySyncId } from './appliers/todo-dependencies.ts'
import { workspaceKeyForPath } from './appliers/topics.ts'
import { usagePayloadFromRow, usageSyncId } from './appliers/usage.ts'
import type { PgliteTransaction } from './sync-store.ts'

/**
 * `data_sync_state.id` the exporter reads the cursor from by default.
 *
 * It mirrors `DATA_PLATFORM_SYNC_STATE_ID` from the IPC service; the composition root passes the
 * constant explicitly so the two can never drift.
 */
export const DEFAULT_DATASET_EXPORT_STATE_ID = 'default'

export interface PgliteDatasetExporterOptions {
  /** Resolves the live drizzle handle; production passes `getOrm`. */
  readonly getDb: () => Promise<Orm>
  /**
   * Recorder used only for `syncIdFor()`; its HLC clock is never ticked. Defaults to a dedicated
   * recorder (the process-wide one is equivalent for identity mapping).
   */
  readonly recorder?: ChangeRecorder
  /** Sync-state row whose cursor is recorded; defaults to `default`. */
  readonly stateId?: string
  /**
   * Snapshot of `settings.json` for the `settings.app` dataset. Production leaves this unset and the
   * store port wired by `ipc/settings.ts` is used; tests inject a fake. Without either, `settings.app`
   * is not offered in the default backup selection (`supports()` is false) so a default backup still
   * succeeds in a composition that has no settings store.
   */
  readonly readSettings?: () => Record<string, unknown>
}

/** `documents` row joined with its body; every selected column is TEXT, so no type mapping needed. */
interface DocumentExportRow {
  id: number
  title: string
  summary: string | null
  tags: string | null
  content: string | null
}

/** `libraries` metadata row; all selected columns are TEXT/nullable TEXT. */
interface LibraryExportRow {
  id: number
  name: string
  summary: string | null
  sort_order: number | null
}

/** `library_folders` row plus the library it belongs to; ids stay local until mapped. */
interface LibraryFolderExportRow extends LibraryFolderSourceRow {
  library_id: number
}

/** `images` row; the payload is the data URL and the id must be its md5. */
interface ImageExportRow {
  id: string
  data: string
}

/** One `library_entries` row; one of document_id/todo_id is set by the schema check. */
interface LibraryEntryExportRow {
  id: number
  library_id: number
  folder_id: number | null
  document_id: number | null
  todo_id: number | null
  sort_order: number | null
}

/** `harness_topic` row plus the owning workspace path (the portable workspace key derives from it). */
interface TopicExportRow extends TopicPayloadRow {
  id: number
  workspace_path: string
}

/** `harness_dialogue` row plus the local topic id whose portable id the payload references. */
interface MessageExportRow {
  id: number
  topic_id: number
  role: 'user' | 'assistant'
  content: string
  blocks: string | null
  created_at: string | null
}

/** One `task_dependencies` edge; both ids stay local until mapped to `notes.todos` sync ids. */
interface TodoDependencyExportRow {
  id: number
  task_id: number
  depends_on_task_id: number
}

/** `scheduled_tasks` row plus the two local workspace paths the portable keys derive from. */
interface ScheduleExportRow extends ScheduleRowPayloadSource {
  id: string
  topic_id: number | null
  workspace_path: string | null
  target_workspace_path: string | null
}

/** `scheduled_task_runs` row plus the local schedule id whose portable id the payload references. */
interface ScheduleRunExportRow extends ScheduleRunRowPayloadSource {
  id: number
  task_id: string
}

/** `harness_dialogue_usage` row; the portable parents are resolved from its local reply id. */
interface UsageExportRow extends UsageRowPayloadSource {
  id: number
}

export class PgliteDatasetExporter implements DatasetExporter {
  private readonly getDb: () => Promise<Orm>
  private readonly recorder: ChangeRecorder
  private readonly stateId: string
  private readonly readSettings: (() => Record<string, unknown>) | undefined

  constructor(options: PgliteDatasetExporterOptions) {
    if (!options || typeof options !== 'object') {
      throw new Error('PgliteDatasetExporter requires an options object')
    }
    if (typeof options.getDb !== 'function') {
      throw new Error('PgliteDatasetExporter requires a getDb function')
    }
    if (options.readSettings !== undefined && typeof options.readSettings !== 'function') {
      throw new Error('PgliteDatasetExporter readSettings must be a function')
    }
    this.getDb = options.getDb
    this.recorder =
      options.recorder ??
      new ChangeRecorder({ clock: createHlcClock({ deviceId: 'backup-export' }) })
    this.stateId = options.stateId ?? DEFAULT_DATASET_EXPORT_STATE_ID
    this.readSettings = options.readSettings
  }

  /** Datasets this exporter can produce (used by the service to narrow the default selection). */
  supports(dataset: DatasetId): boolean {
    if (!isSupportedBackupDataset(dataset)) return false
    // Settings live outside the database: without a store port this composition cannot read them, so
    // a default backup must not fail on a dataset it cannot produce.
    if (dataset === 'settings.app') return this.settingsReader() !== null
    return true
  }

  async exportDatasets(datasets: readonly DatasetId[]): Promise<BackupSnapshot> {
    const requested: DatasetId[] = []
    for (const dataset of datasets) {
      if (!requested.includes(dataset)) requested.push(dataset)
    }
    const unsupported = requested.filter((dataset) => !this.supports(dataset))
    if (unsupported.length > 0) {
      throw new DatasetAdapterError(
        'unsupported-dataset',
        `No backup exporter is registered for dataset(s): ${unsupported.join(', ')}`
      )
    }
    const db = await this.getDb()
    // One transaction for the whole snapshot: every row a backup references gets its mapping
    // committed, or a failed export leaves no half-created identities behind.
    return db.transaction(async (tx): Promise<BackupSnapshot> => {
      const cursor = await this.readCursor(tx)
      const payloads: BackupDatasetPayload[] = []
      for (const dataset of requested) {
        payloads.push({ id: dataset, entities: await this.exportDataset(tx, dataset) })
      }
      return { cursor, datasets: payloads }
    })
  }

  private async readCursor(tx: PgliteTransaction): Promise<number> {
    const rows = await tx
      .select({ cursor: data_sync_state.cursor })
      .from(data_sync_state)
      .where(eq(data_sync_state.id, this.stateId))
      .limit(1)
    const cursor = rows[0]?.cursor
    return typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0
  }

  /** Dispatches to the dataset's canonical exporter; every supported dataset has exactly one. */
  private async exportDataset(
    tx: PgliteTransaction,
    dataset: DatasetId
  ): Promise<BackupEntityPayload[]> {
    switch (dataset) {
      case 'notes.documents':
        return this.exportDocuments(tx)
      case 'notes.library-entries':
        return this.exportLibraryEntries(tx)
      case 'notes.todos':
        return this.exportTodos(tx)
      case 'notes.todo-dependencies':
        return this.exportTodoDependencies(tx)
      case 'assistant.schedules':
        return this.exportSchedules(tx)
      case 'assistant.schedule-runs':
        return this.exportScheduleRuns(tx)
      case 'notes.libraries':
        return this.exportLibraries(tx)
      case 'notes.images':
        return this.exportImages(tx)
      case 'assistant.topics':
        return this.exportTopics(tx)
      case 'assistant.messages':
        return this.exportMessages(tx)
      case 'assistant.usage':
        return this.exportUsage(tx)
      case 'settings.app':
        return this.exportSettingsApp(tx)
      case 'plugins.state':
        return this.exportPluginsState(tx)
      default:
        throw new DatasetAdapterError(
          'unsupported-dataset',
          `No backup exporter is registered for dataset ${dataset}`
        )
    }
  }

  /**
   * Reads every document with its body in one query. A document whose content row is missing still
   * exports (with an empty body) instead of disappearing from the backup.
   */
  private async exportDocuments(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const result = await tx.execute(sql`
      select d.id, d.title, d.summary, d.tags, c.content
      from documents d
      left join documents_content c on c.doc_id = d.id
      order by d.id
    `)
    const entities: BackupEntityPayload[] = []
    for (const row of result.rows as unknown as DocumentExportRow[]) {
      const { syncId } = await this.recorder.syncIdFor(tx, 'notes.documents', String(row.id))
      entities.push({
        entityId: syncId,
        payload: canonicalJson(documentPayloadFromRow(row, row.content))
      })
    }
    return entities
  }

  private async exportTodos(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    // The query builder (rather than raw SQL) keeps `timestamp({ mode: 'string' })` columns as the
    // exact text the recorder writes into the canonical payload.
    const rows = await tx.select().from(todo_items).orderBy(asc(todo_items.id))
    const entities: BackupEntityPayload[] = []
    for (const row of rows) {
      const { syncId } = await this.recorder.syncIdFor(tx, 'notes.todos', String(row.id))
      entities.push({ entityId: syncId, payload: canonicalJson(todoPayloadFromRow(row)) })
    }
    return entities
  }

  /**
   * Exports one entity per `task_dependencies` edge (the `notes.todo-dependencies` set).
   *
   * The payload references the two todos' `notes.todos` sync ids; the entity id is the deterministic
   * UUIDv5 of that pair, so the exporter derives the same member id the sync recorder writes. The
   * mapping is repaired here so a restore and a later local write reuse the same portable id.
   */
  private async exportTodoDependencies(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const result = await tx.execute(sql`
      select id, task_id, depends_on_task_id from task_dependencies order by id
    `)
    const entities: BackupEntityPayload[] = []
    for (const row of result.rows as unknown as TodoDependencyExportRow[]) {
      const { syncId: taskId } = await this.recorder.syncIdFor(
        tx,
        'notes.todos',
        String(row.task_id)
      )
      const { syncId: dependsOnTaskId } = await this.recorder.syncIdFor(
        tx,
        'notes.todos',
        String(row.depends_on_task_id)
      )
      const entityId = todoDependencySyncId(taskId, dependsOnTaskId)
      await ensureEntityMapping(tx, 'notes.todo-dependencies', String(row.id), entityId)
      entities.push({
        entityId,
        payload: canonicalJson(todoDependencyPayload(taskId, dependsOnTaskId))
      })
    }
    return entities
  }

  /**
   * Exports one entity per `scheduled_tasks` row.
   *
   * The payload mirrors the user-visible columns. `workspaceKey` / `targetWorkspaceKey` are derived
   * from the owning workspace paths (never the local serials) and `topicId` is the portable
   * `assistant.topics` id of the fixed session, so the payload is device-independent. The persisted
   * `timestamptz` text is passed through verbatim, so the exported bytes equal the recorded ones.
   */
  private async exportSchedules(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const result = await tx.execute(sql`
      select s.id, s.topic_id, s.title, s.prompt, s.enabled, s.when_kind, s.when_json,
             s.next_run_at, s.last_run_at, s.last_status, s.created_at, s.updated_at,
             s.target_mode, s.target_memory_scope, s.agent_config, s.model,
             w.path as workspace_path, tw.path as target_workspace_path
      from scheduled_tasks s
      left join workspace w on w.id = s.workspace_id
      left join workspace tw on tw.id = s.target_workspace_id
      order by s.id
    `)
    const entities: BackupEntityPayload[] = []
    for (const row of result.rows as unknown as ScheduleExportRow[]) {
      const { syncId } = await this.recorder.syncIdFor(tx, 'assistant.schedules', row.id)
      const topicId =
        row.topic_id === null
          ? null
          : (await this.recorder.syncIdFor(tx, 'assistant.topics', String(row.topic_id))).syncId
      let payload: ReturnType<typeof schedulePayloadFromRow>
      try {
        payload = schedulePayloadFromRow(row, {
          workspaceKey:
            row.workspace_path === null ? null : workspaceKeyForPath(row.workspace_path),
          targetWorkspaceKey:
            row.target_workspace_path === null
              ? null
              : workspaceKeyForPath(row.target_workspace_path),
          topicId
        })
      } catch {
        // The schedule mapper skips a legacy row whose rule/columns are invalid (it cannot be shown
        // by the UI either). A default backup must not fail because of such a row: it is skipped
        // here instead, and a restore treats its existing mapping as stale.
        continue
      }
      entities.push({ entityId: syncId, payload: canonicalJson(payload) })
    }
    return entities
  }

  /**
   * Exports one entity per `scheduled_task_runs` row.
   *
   * The entity id is the deterministic UUIDv5 of the owning schedule's portable id and the run's
   * canonical `ran_at` text, so the exporter derives the same identity the sync recorder writes; the
   * mapping is repaired for a row written before the platform was enabled.
   */
  private async exportScheduleRuns(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const result = await tx.execute(sql`
      select id, task_id, status, ran_at, detail from scheduled_task_runs order by id
    `)
    const entities: BackupEntityPayload[] = []
    for (const row of result.rows as unknown as ScheduleRunExportRow[]) {
      const { syncId: scheduleSyncId } = await this.recorder.syncIdFor(
        tx,
        'assistant.schedules',
        row.task_id
      )
      const payload = scheduleRunPayloadFromRow(row, scheduleSyncId)
      const entityId = scheduleRunSyncId(scheduleSyncId, payload.startedAt)
      await ensureEntityMapping(tx, 'assistant.schedule-runs', String(row.id), entityId)
      entities.push({ entityId, payload: canonicalJson(payload) })
    }
    return entities
  }

  /** Exports every library with its complete folder tree embedded. */
  private async exportLibraries(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const libraryResult = await tx.execute(sql`
      select id, name, summary, sort_order from libraries order by id
    `)
    const folderResult = await tx.execute(sql`
      select id, library_id, parent_id, name, summary, tags, image_id, sort_order
      from library_folders order by id
    `)
    const foldersByLibrary = new Map<number, LibraryFolderExportRow[]>()
    for (const row of folderResult.rows as unknown as LibraryFolderExportRow[]) {
      const bucket = foldersByLibrary.get(row.library_id) ?? []
      bucket.push(row)
      foldersByLibrary.set(row.library_id, bucket)
    }
    const folderSyncIds = new Map<number, string>()
    for (const row of folderResult.rows as unknown as LibraryFolderExportRow[]) {
      const { syncId } = await this.recorder.syncIdFor(
        tx,
        'notes.libraries',
        libraryFolderLocalId(row.id)
      )
      folderSyncIds.set(row.id, syncId)
    }
    const entities: BackupEntityPayload[] = []
    for (const row of libraryResult.rows as unknown as LibraryExportRow[]) {
      const { syncId } = await this.recorder.syncIdFor(tx, 'notes.libraries', String(row.id))
      try {
        const folders = libraryFolderPayloads(
          foldersByLibrary.get(row.id) ?? [],
          (localId) => folderSyncIds.get(localId) as string
        )
        entities.push({
          entityId: syncId,
          payload: canonicalJson(libraryPayloadFromRow(row, folders))
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new DatasetAdapterError(
          'invalid-payload',
          `Cannot export library ${row.id} to dataset notes.libraries: ${message}`
        )
      }
    }
    return entities
  }

  /**
   * Exports one entity per `library_entries` row using the deterministic placement entity id
   * derived from `(kind, item sync id)`.
   */
  private async exportLibraryEntries(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const result = await tx.execute(sql`
      select id, library_id, folder_id, document_id, todo_id, sort_order
      from library_entries order by id
    `)
    const entities: BackupEntityPayload[] = []
    for (const row of result.rows as unknown as LibraryEntryExportRow[]) {
      const kind: LibraryEntryKind = row.document_id !== null ? 'doc' : 'todo'
      const itemLocalId = row.document_id ?? row.todo_id
      if (itemLocalId === null) continue
      const { syncId: itemSyncId } = await this.recorder.syncIdFor(
        tx,
        kind === 'doc' ? 'notes.documents' : 'notes.todos',
        String(itemLocalId)
      )
      const { syncId: librarySyncId } = await this.recorder.syncIdFor(
        tx,
        'notes.libraries',
        String(row.library_id)
      )
      let folderSyncId: string | null = null
      if (row.folder_id !== null) {
        const mapping = await this.recorder.syncIdFor(
          tx,
          'notes.libraries',
          libraryFolderLocalId(row.folder_id)
        )
        folderSyncId = mapping.syncId
      }
      const entityId = libraryEntrySyncId(kind, itemSyncId)
      await ensureEntityMapping(tx, 'notes.library-entries', String(row.id), entityId)
      entities.push({
        entityId,
        payload: canonicalJson(
          libraryEntryPayloadFromRow({
            kind,
            itemId: itemSyncId,
            libraryId: librarySyncId,
            folderId: folderSyncId,
            order: row.sort_order ?? 0
          })
        )
      })
    }
    return entities
  }

  /**
   * Exports every image. The md5 primary key must match the data URL (the table contract), and the
   * payload passes the same size/integrity validation the applier applies so a backup can always be
   * restored. The content-addressed mapping is written here because no random sync id is generated
   * for an image (see `appliers/images.ts`).
   */
  private async exportImages(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const result = await tx.execute(sql`select id, data from images order by id`)
    const entities: BackupEntityPayload[] = []
    for (const row of result.rows as unknown as ImageExportRow[]) {
      const imageId = imageIdFromDataUrl(row.data)
      if (imageId !== row.id) {
        throw new DatasetAdapterError(
          'invalid-payload',
          `Cannot export image ${row.id}: its data URL hashes to ${imageId}`
        )
      }
      const syncId = imageSyncIdFromImageId(imageId)
      try {
        parseImagePayload(syncId, row.data)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new DatasetAdapterError(
          'invalid-payload',
          `Cannot export image ${row.id} to dataset notes.images: ${message}`
        )
      }
      await tx.execute(sql`
        insert into data_entity_map (dataset, local_id, sync_id)
        values (${'notes.images'}, ${imageId}, ${syncId})
        on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
      `)
      entities.push({ entityId: syncId, payload: imagePayloadFromRow(row) })
    }
    return entities
  }

  /**
   * Exports every conversation topic.
   *
   * The portable identity is the topic's `data_entity_map.sync_id`; the payload identifies its
   * workspace by the path-derived `workspaceKey`, never by the local serial key (see
   * `appliers/topics.ts`). Missing mappings (a topic written before the platform was enabled) are
   * created through `syncIdFor()` inside the export transaction so a restore can reuse them.
   */
  private async exportTopics(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const result = await tx.execute(sql`
      select t.id, t.title, t.model, t.selected_tools, t.memory_scope, t.created_at, t.updated_at,
             t.pinned_at, t.archived_at, t.plan_mode, t.team_mode, w.path as workspace_path
      from harness_topic t
      join workspace w on w.id = t.workspace_id
      order by t.id
    `)
    const entities: BackupEntityPayload[] = []
    for (const row of result.rows as unknown as TopicExportRow[]) {
      const { syncId } = await this.recorder.syncIdFor(tx, 'assistant.topics', String(row.id))
      entities.push({
        entityId: syncId,
        payload: canonicalJson(topicPayloadFromRow(row, workspaceKeyForPath(row.workspace_path)))
      })
    }
    return entities
  }

  /**
   * Exports every conversation message.
   *
   * The entity id is the deterministic content-addressed UUIDv5 of the canonical payload (which
   * includes the topic's portable id), so the exporter derives the same identity the sync recorder
   * writes; the mapping is repaired here so a restore and a later local write reuse it. Messages are
   * read in `id` order (the caller sorts by entity id for comparisons); the payload's `createdAt`
   * preserves the display order.
   */
  private async exportMessages(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const result = await tx.execute(sql`
      select id, topic_id, role, content, blocks, created_at
      from harness_dialogue
      order by id
    `)
    const entities: BackupEntityPayload[] = []
    for (const row of result.rows as unknown as MessageExportRow[]) {
      const { syncId: topicSyncId } = await this.recorder.syncIdFor(
        tx,
        'assistant.topics',
        String(row.topic_id)
      )
      const payload = messagePayloadFromRow(row, topicSyncId)
      const entityId = messageSyncId(payload)
      await ensureEntityMapping(tx, 'assistant.messages', String(row.id), entityId)
      entities.push({ entityId, payload: canonicalJson(payload) })
    }
    return entities
  }

  /**
   * Exports every dialogue usage row.
   *
   * The entity id is the deterministic UUIDv5 of the topic's portable id and the assistant reply's
   * portable id, so the exporter derives the same identity the sync recorder writes; the mapping is
   * repaired here so a restore and a later local write reuse it. The reply identity is resolved
   * through the shared assistant recorder helper, which also repairs a missing `assistant.messages`
   * mapping for a reply written before the data platform was enabled.
   */
  private async exportUsage(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const result = await tx.execute(sql`
      select id, dialogue_id, provider, model, input_tokens, output_tokens, total_tokens, calls,
             usage_metadata, created_at
      from harness_dialogue_usage
      order by id
    `)
    const entities: BackupEntityPayload[] = []
    for (const row of result.rows as unknown as UsageExportRow[]) {
      const identity = await resolveMessagePortableIdentity(tx, this.recorder, row.dialogue_id)
      if (identity === null) {
        // The reply row a usage row references is gone (a foreign key normally prevents this):
        // export nothing rather than an entity that cannot be applied.
        continue
      }
      const payload = usagePayloadFromRow(row, {
        topicId: identity.topicSyncId,
        dialogueId: identity.messageSyncId
      })
      const entityId = usageSyncId(identity.topicSyncId, identity.messageSyncId)
      await ensureEntityMapping(tx, 'assistant.usage', String(row.id), entityId)
      entities.push({ entityId, payload: canonicalJson(payload) })
    }
    return entities
  }

  /**
   * The settings snapshot reader: an explicitly injected one (tests) or the store port wired by
   * `ipc/settings.ts`. `null` when neither exists, which makes `supports('settings.app')` false.
   */
  private settingsReader(): (() => Record<string, unknown>) | null {
    if (this.readSettings !== undefined) return this.readSettings
    const store = getSettingsAppStore()
    return store === null ? null : () => store.readAll()
  }

  /**
   * Exports the single `settings.app` entity from the settings store.
   *
   * The store is read through a callback (settings live in `settings.json`, not in the database the
   * export transaction reads) before/independently of the transaction. The deterministic mapping is
   * written inside the export transaction exactly like the image identity, so a restore can reuse the
   * same portable id.
   */
  private async exportSettingsApp(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const readSettings = this.settingsReader()
    if (readSettings === null) {
      throw new DatasetAdapterError(
        'unsupported-dataset',
        'No settings store is wired; the settings.app dataset cannot be exported'
      )
    }
    const payload = settingsAppPayloadFromSettings(readSettings)
    await tx.execute(sql`
      insert into data_entity_map (dataset, local_id, sync_id)
      values (${'settings.app'}, ${SETTINGS_APP_LOCAL_ID}, ${SETTINGS_APP_ENTITY_ID})
      on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
    `)
    return [{ entityId: SETTINGS_APP_ENTITY_ID, payload }]
  }
  /**
   * Exports one entity per plugin from the local store of record.
   *
   * The payload is rebuilt from the stored row (canonical wrapper including `pluginId`/`rev`/`data`/
   * `updatedAt`), so a backup stores exactly the bytes the sync recorder appended and a restore can be
   * compared byte-for-byte. The entity id is the deterministic UUIDv5 of the plugin id; the identity
   * mapping is repaired here so a later local write and a restore reuse the same portable id.
   */
  private async exportPluginsState(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const rows = await listPluginsStateRows(tx)
    const entities: BackupEntityPayload[] = []
    for (const row of rows) {
      const entityId = pluginsStateSyncId(row.pluginId)
      await tx.execute(sql`
        insert into data_entity_map (dataset, local_id, sync_id)
        values (${PLUGINS_STATE_DATASET}, ${row.pluginId}, ${entityId})
        on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
      `)
      entities.push({
        entityId,
        payload: pluginsStatePayloadText(
          buildPluginsStatePayload(
            row.pluginId,
            row.rev,
            JSON.parse(row.data) as unknown,
            row.updatedAt
          )
        )
      })
    }
    return entities
  }
}

/** Builds the real exporter for `getDb` (production: `createPgliteDatasetExporter(getOrm)`). */
export function createPgliteDatasetExporter(
  getDb: () => Promise<Orm>,
  options: Omit<PgliteDatasetExporterOptions, 'getDb'> = {}
): DatasetExporter {
  return new PgliteDatasetExporter({ ...options, getDb })
}
