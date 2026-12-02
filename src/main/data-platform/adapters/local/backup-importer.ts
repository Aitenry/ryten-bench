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
import { canonicalJson, hashPayload } from '../../domain/change.ts'
import type { RemoteChange } from '../../ports/cloud.ts'
import { parseDocumentPayload } from './appliers/documents.ts'
import { parseTodoPayload } from './appliers/todos.ts'
import { DatasetAdapterError } from './errors.ts'
import { documentPayloadFromRow, todoPayloadFromRow } from './payloads.ts'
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
}

/** Documents/todos entity after validation; `canonical` is what the current row is compared to. */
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class PgliteBackupImporter {
  private readonly getDb: () => Promise<Orm>
  private readonly appliers: DatasetApplier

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
    // One transaction per dataset: documents and todos are independent domains, and a large restore
    // does not need one giant transaction. Every dataset is internally all-or-nothing.
    for (const dataset of prepared) {
      results.push(await this.importDataset(db, dataset, replace))
    }
    let totalEntities = 0
    let totalDeleted = 0
    for (const result of results) {
      totalEntities += result.entities
      totalDeleted += result.deleted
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
        `${dataset} entity "${entity.entityId}" has a binary payload; this dataset stores JSON`
      )
    }
    const payload = entity.payload
    try {
      if (dataset === 'notes.documents') {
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
      const parsed = parseTodoPayload(payload)
      return { entityId: entity.entityId, payload, canonical: canonicalJson(parsed) }
    } catch (error) {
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
        for (const syncId of mapped.keys()) {
          if (present.has(syncId)) continue
          // Route the delete through the applier so the dataset owns what a removed entity means
          // (documents also delete their body row, todos their mapping, ...).
          await this.appliers.apply(
            tx,
            this.remoteChange(dataset.id, syncId, 'delete', '{}', deleted)
          )
          deleted += 1
        }
      }
      const current =
        dataset.id === 'notes.documents'
          ? await this.readCurrentDocuments(tx)
          : await this.readCurrentTodos(tx)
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
    const result = await tx.execute(sql`
      select sync_id, local_id from data_entity_map where dataset = ${dataset}
    `)
    const mapped = new Map<string, string>()
    for (const row of result.rows as unknown as Array<{ sync_id: string; local_id: string }>) {
      mapped.set(row.sync_id, row.local_id)
    }
    return mapped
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
      hlc: '0:0:backup-restore',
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
