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
 * `notes.documents`, `notes.todos`, `notes.wikis` and `notes.images` have an exporter (the datasets
 * whose appliers and canonical payloads exist). Requesting any other dataset throws
 * `unsupported-dataset` instead of silently writing an empty dataset into a backup. The IPC service
 * narrows the *default* backup selection with `supports()`; an explicit request for an unsupported
 * dataset is the caller's error and surfaces as `invalid-argument`.
 *
 * For `notes.wikis` the directory rows are embedded in the wiki payload (see `appliers/wiki.ts`),
 * and their portable ids are created through the same `syncIdFor()` identity map the sync recorder
 * uses (`local_id` prefixed with `dir:`). For `notes.images` the identity is content-addressed: the
 * local key is the md5 of the data URL and the portable id is its deterministic UUIDv5, so no
 * random id is generated for an image.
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
import { DatasetAdapterError } from './errors.ts'
import { isSupportedBackupDataset } from './supported-datasets.ts'
import {
  documentPayloadFromRow,
  imagePayloadFromRow,
  todoPayloadFromRow,
  wikiDirectoryPayloads,
  wikiPayloadFromRow,
  type WikiDirectorySourceRow
} from './payloads.ts'
import { imageIdFromDataUrl, imageSyncIdFromImageId, parseImagePayload } from './appliers/images.ts'
import { wikiDirectoryLocalId } from './appliers/wiki.ts'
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
}

/** `documents` row joined with its body; every selected column is TEXT, so no type mapping needed. */
interface DocumentExportRow {
  id: number
  title: string
  summary: string | null
  tags: string | null
  content: string | null
}

/** `wiki` metadata row; all selected columns are TEXT/nullable TEXT. */
interface WikiExportRow {
  id: number
  title: string
  summary: string | null
  image_id: string | null
}

/** `wiki_directories` row plus the wiki it belongs to; ids stay local until mapped. */
interface WikiDirectoryExportRow extends WikiDirectorySourceRow {
  wiki_id: number
}

/** `images` row; the payload is the data URL and the id must be its md5. */
interface ImageExportRow {
  id: string
  data: string
}

export class PgliteDatasetExporter implements DatasetExporter {
  private readonly getDb: () => Promise<Orm>
  private readonly recorder: ChangeRecorder
  private readonly stateId: string

  constructor(options: PgliteDatasetExporterOptions) {
    if (!options || typeof options !== 'object') {
      throw new Error('PgliteDatasetExporter requires an options object')
    }
    if (typeof options.getDb !== 'function') {
      throw new Error('PgliteDatasetExporter requires a getDb function')
    }
    this.getDb = options.getDb
    this.recorder =
      options.recorder ??
      new ChangeRecorder({ clock: createHlcClock({ deviceId: 'backup-export' }) })
    this.stateId = options.stateId ?? DEFAULT_DATASET_EXPORT_STATE_ID
  }

  /** Datasets this exporter can produce (used by the service to narrow the default selection). */
  supports(dataset: DatasetId): boolean {
    return isSupportedBackupDataset(dataset)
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
      case 'notes.todos':
        return this.exportTodos(tx)
      case 'notes.wikis':
        return this.exportWikis(tx)
      case 'notes.images':
        return this.exportImages(tx)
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
   * Exports every wiki with its complete directory tree embedded.
   *
   * The directory portable ids are created through the recorder's identity map, using the same
   * `dir:` local-id prefix the applier resolves (`appliers/wiki.ts`). They are created before the
   * payload is built so the tree builder can sort siblings by their portable id (a stable order
   * independent of local serial keys).
   */
  private async exportWikis(tx: PgliteTransaction): Promise<BackupEntityPayload[]> {
    const wikiResult = await tx.execute(sql`
      select id, title, summary, image_id from wiki order by id
    `)
    const directoryResult = await tx.execute(sql`
      select id, wiki_id, parent_id, name, sort_order from wiki_directories order by id
    `)
    const directoriesByWiki = new Map<number, WikiDirectoryExportRow[]>()
    for (const row of directoryResult.rows as unknown as WikiDirectoryExportRow[]) {
      const bucket = directoriesByWiki.get(row.wiki_id) ?? []
      bucket.push(row)
      directoriesByWiki.set(row.wiki_id, bucket)
    }
    const directorySyncIds = new Map<number, string>()
    for (const row of directoryResult.rows as unknown as WikiDirectoryExportRow[]) {
      const { syncId } = await this.recorder.syncIdFor(
        tx,
        'notes.wikis',
        wikiDirectoryLocalId(row.id)
      )
      directorySyncIds.set(row.id, syncId)
    }
    const entities: BackupEntityPayload[] = []
    for (const row of wikiResult.rows as unknown as WikiExportRow[]) {
      const { syncId } = await this.recorder.syncIdFor(tx, 'notes.wikis', String(row.id))
      try {
        const directories = wikiDirectoryPayloads(
          directoriesByWiki.get(row.id) ?? [],
          (localId) => directorySyncIds.get(localId) as string
        )
        entities.push({
          entityId: syncId,
          payload: canonicalJson(wikiPayloadFromRow(row, directories))
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new DatasetAdapterError(
          'invalid-payload',
          `Cannot export wiki ${row.id} to dataset notes.wikis: ${message}`
        )
      }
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
}

/** Builds the real exporter for `getDb` (production: `createPgliteDatasetExporter(getOrm)`). */
export function createPgliteDatasetExporter(
  getDb: () => Promise<Orm>,
  options: Omit<PgliteDatasetExporterOptions, 'getDb'> = {}
): DatasetExporter {
  return new PgliteDatasetExporter({ ...options, getDb })
}
