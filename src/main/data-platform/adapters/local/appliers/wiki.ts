/**
 * `notes.wikis` applier: one remote entity is a wiki **with its whole directory tree embedded**.
 *
 * ## Why the directories are embedded
 *
 * `wiki_directories` are not independent synced entities: every directory belongs to exactly one
 * wiki, a wiki delete cascades all of its directories, and the notes UI always edits a directory as
 * part of one wiki (rename/move/reorder). Modelling directories as a separate dataset would need a
 * new registry id, its own entity map, its own tombstone stream and a cross-dataset reconciliation
 * rule ("a directory whose wiki is gone"), all to reproduce a cascade the database already
 * enforces. Embedding keeps one LWW value per wiki and one tombstone per wiki, and makes the
 * payload self-contained: `parentId` can always be resolved inside the same payload.
 *
 * The tradeoff: a concurrent directory edit is resolved at **wiki granularity** — the LWW winner's
 * directory list replaces the loser's, so a directory created concurrently on another device (but
 * not present in the winning payload) is removed. The schema cannot represent a directory moved to
 * another wiki, so that case does not arise from the UI.
 *
 * ## Identity
 *
 * The wiki row keeps its historical serial key; the portable `sync_id` lives in `data_entity_map`
 * exactly like documents/todos. Directories have no `sync_id` column, so they are mapped in the
 * same table too, with a `dir:` prefix on `local_id` to distinguish them from wiki rows:
 *
 * ```
 * data_entity_map(dataset = 'notes.wikis', local_id = '42',       sync_id = <wiki uuid>)
 * data_entity_map(dataset = 'notes.wikis', local_id = 'dir:7',    sync_id = <directory uuid>)
 * ```
 *
 * The prefix is why every query that treats the dataset as "a set of wikis" must exclude
 * `dir:` rows (see {@link WIKI_DIRECTORY_LOCAL_ID_PREFIX} and the `replace` filter).
 *
 * ## Idempotent apply
 *
 * An upsert reconciles the persisted directory rows with the payload instead of deleting and
 * re-inserting them: kept rows keep their local serial id (and therefore the `directory_documents`
 * links that reference them), missing rows are inserted, and rows absent from the payload are
 * removed together with their identity mapping. Replaying the same change therefore leaves the
 * domain rows untouched.
 */
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import { isUuid } from '../../../domain/change.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'
import { replayDeferredDocumentLinks } from './document-links.ts'
import { WIKI_DIRECTORY_LOCAL_ID_PREFIX, wikiDirectoryLocalId } from './wiki-identity.ts'
import { pruneSnapshotRows } from './snapshot.ts'
import { data_entity_map } from '../../../../database/schema/data-platform.ts'
import { cleanGraphRefs } from '../../../../database/mapper/notes/document-transaction.ts'

const DATASET = 'notes.wikis' as const

/**
 * Directory identities live in their own module so the `notes.document-links` applier can resolve a
 * directory's portable id without importing this applier (which imports the document-link applier
 * back to replay deferred links). Re-exported here because this is where callers expect them.
 */
export { WIKI_DIRECTORY_LOCAL_ID_PREFIX, wikiDirectoryLocalId }

/** One directory of the canonical tree; `id`/`parentId` are portable directory ids. */
export interface WikiDirectoryPayload {
  /** Portable directory identity (the `data_entity_map.sync_id` of the directory row). */
  id: string
  /** Portable parent id, or `null` for a root directory. */
  parentId: string | null
  name: string
  /** Sibling position; persisted as `wiki_directories.sort_order`. */
  order: number
}

/** Canonical `notes.wikis` value: the wiki metadata plus its complete directory tree. */
export interface WikiPayload {
  title: string
  summary: string | null
  /** `images.id` (md5) of the cover, or `null`. */
  coverImageId: string | null
  directories: WikiDirectoryPayload[]
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new Error(`notes.wikis payload: ${field} must be a string`)
  return value
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`notes.wikis payload: ${field} is required and must be a non-empty string`)
  }
  return value
}

function parseDirectories(value: unknown): WikiDirectoryPayload[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error('notes.wikis payload: directories must be an array')
  const directories: WikiDirectoryPayload[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('notes.wikis payload: every directory must be an object')
    }
    const record = raw as Record<string, unknown>
    const id = record.id
    if (typeof id !== 'string' || !isUuid(id)) {
      throw new Error('notes.wikis payload: directory id must be a UUID')
    }
    if (seen.has(id)) throw new Error(`notes.wikis payload: duplicate directory id ${id}`)
    seen.add(id)
    const parentId = record.parentId
    if (parentId !== undefined && parentId !== null && typeof parentId !== 'string') {
      throw new Error('notes.wikis payload: directory parentId must be a UUID or null')
    }
    if (typeof parentId === 'string' && !isUuid(parentId)) {
      throw new Error('notes.wikis payload: directory parentId must be a UUID or null')
    }
    const order = record.order
    if (order !== undefined && (typeof order !== 'number' || !Number.isInteger(order))) {
      throw new Error('notes.wikis payload: directory order must be an integer')
    }
    directories.push({
      id,
      parentId: parentId ?? null,
      name: requiredString(record.name, 'directory name'),
      order: (order as number | undefined) ?? 0
    })
  }
  // Every parent and the whole tree must stay inside this payload, otherwise the applier could not
  // resolve it into local foreign keys. Walking up from each node also rejects cycles.
  for (const directory of directories) {
    if (directory.parentId === null) continue
    if (!seen.has(directory.parentId)) {
      throw new Error(
        `notes.wikis payload: directory ${directory.id} references unknown parent ${directory.parentId}`
      )
    }
    const visited = new Set<string>([directory.id])
    let parentId: string | null = directory.parentId
    while (parentId !== null) {
      if (visited.has(parentId)) {
        throw new Error(`notes.wikis payload: directory cycle detected at ${parentId}`)
      }
      visited.add(parentId)
      parentId = directories.find((candidate) => candidate.id === parentId)?.parentId ?? null
    }
  }
  return directories
}

/** Validates the canonical payload; malformed remote data is rejected, never half-written. */
export function parseWikiPayload(payload: string): WikiPayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('notes.wikis payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('notes.wikis payload must be an object')
  }
  const record = raw as Record<string, unknown>
  const coverImageId = optionalString(record.coverImageId, 'coverImageId')
  return {
    title: requiredString(record.title, 'title'),
    summary: optionalString(record.summary, 'summary'),
    coverImageId,
    directories: parseDirectories(record.directories)
  }
}

interface LocalDirectoryRow {
  local_id: number
  parent_id: number | null
  name: string
  sort_order: number | null
  sync_id: string | null
}

export class WikisApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) throw new Error(`WikisApplier received ${change.dataset}`)
    const localId = await this.findWikiLocalId(tx, change.entityId)
    if (change.op === 'delete') {
      if (localId !== null) await this.deleteWiki(tx, localId)
      return
    }
    const payload = parseWikiPayload(change.payload)
    // `wiki.image_id` is a foreign key into `images`: never point it at a missing row. The image
    // dataset may arrive later (datasets are pulled independently), in which case the cover falls
    // back to NULL instead of failing the whole wiki transaction.
    const coverImageId =
      payload.coverImageId !== null && (await this.imageExists(tx, payload.coverImageId))
        ? payload.coverImageId
        : null
    let wikiId: number
    if (localId !== null) {
      const updated = await tx.execute(sql`
        update wiki
        set title = ${payload.title}, summary = ${payload.summary}, image_id = ${coverImageId},
            updated_at = now()
        where id = ${localId}
        returning id
      `)
      if (updated.rows.length > 0) {
        wikiId = localId
      } else {
        // The mapping outlived its domain row (partial local loss): drop the stale mapping and
        // recreate the wiki under the same portable id instead of silently updating nothing.
        await this.deleteWikiMapping(tx, localId)
        wikiId = await this.insertWiki(tx, payload, coverImageId, change.entityId)
      }
    } else {
      wikiId = await this.insertWiki(tx, payload, coverImageId, change.entityId)
    }
    await this.reconcileDirectories(tx, wikiId, payload.directories)
    // A document link may have been deferred because its directory did not exist on this device
    // yet (the link dataset can be pulled before the wiki); the directory mappings now exist, so
    // retry those links in this same transaction.
    await replayDeferredDocumentLinks(tx)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`WikisApplier received ${dataset}`)
    // Directory mappings share this dataset id but are not wiki entities; only the bare serial
    // local ids are wikis, so only those rows may be removed by a snapshot.
    await pruneSnapshotRows(
      tx,
      DATASET,
      entities,
      (innerTx, row) => this.deleteWiki(innerTx, Number(row.localId)),
      sql`${data_entity_map.local_id} ~ '^[0-9]+$'`
    )
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
  }

  private async insertWiki(
    tx: PgliteTransaction,
    payload: WikiPayload,
    coverImageId: string | null,
    syncId: string
  ): Promise<number> {
    const inserted = await tx.execute(sql`
      insert into wiki (title, summary, image_id)
      values (${payload.title}, ${payload.summary}, ${coverImageId})
      returning id
    `)
    const row = (inserted.rows as Array<{ id: number }>)[0]
    if (!row) throw new Error('notes.wikis insert did not return an id')
    await tx.execute(sql`
      insert into data_entity_map (dataset, local_id, sync_id)
      values (${DATASET}, ${String(row.id)}, ${syncId})
      on conflict (dataset, local_id) do nothing
    `)
    return row.id
  }

  private async imageExists(tx: PgliteTransaction, imageId: string): Promise<boolean> {
    const rows = await tx.execute(sql`select 1 from images where id = ${imageId} limit 1`)
    return rows.rows.length > 0
  }

  /**
   * Makes the persisted directory rows of `wikiId` match `directories`.
   *
   * Kept rows are detached from their parent first so deleting an obsolete parent can never cascade
   * a surviving child away; the final pass then assigns `parent_id`/`level` top-down.
   */
  private async reconcileDirectories(
    tx: PgliteTransaction,
    wikiId: number,
    directories: readonly WikiDirectoryPayload[]
  ): Promise<void> {
    const existingResult = await tx.execute(sql`
      select d.id as local_id, d.parent_id, d.name, d.sort_order, m.sync_id
      from wiki_directories d
      left join data_entity_map m
        on m.dataset = ${DATASET}
       and m.local_id = ${WIKI_DIRECTORY_LOCAL_ID_PREFIX} || d.id::text
      where d.wiki_id = ${wikiId}
    `)
    const existing = existingResult.rows as unknown as LocalDirectoryRow[]
    const desired = new Map(directories.map((directory) => [directory.id, directory]))
    const kept = new Map<string, number>()
    const removals: number[] = []
    for (const row of existing) {
      if (row.sync_id !== null && desired.has(row.sync_id)) kept.set(row.sync_id, row.local_id)
      else removals.push(row.local_id)
    }

    if (kept.size > 0) {
      const keptIds = sql.join(
        [...kept.values()].map((localId) => sql`${localId}`),
        sql`, `
      )
      await tx.execute(sql`update wiki_directories set parent_id = null where id in (${keptIds})`)
    }

    if (removals.length > 0) {
      const removalLocalIds = sql.join(
        removals.map((localId) => sql`${wikiDirectoryLocalId(localId)}`),
        sql`, `
      )
      await tx.execute(sql`
        delete from data_entity_map
        where dataset = ${DATASET} and local_id in (${removalLocalIds})
      `)
      const removalRowIds = sql.join(
        removals.map((localId) => sql`${localId}`),
        sql`, `
      )
      await tx.execute(sql`
        delete from wiki_directories where wiki_id = ${wikiId} and id in (${removalRowIds})
      `)
    }

    const localIdBySyncId = new Map(kept)
    for (const directory of directories) {
      if (localIdBySyncId.has(directory.id)) continue
      const inserted = await tx.execute(sql`
        insert into wiki_directories (wiki_id, parent_id, name, sort_order, level)
        values (${wikiId}, null, ${directory.name}, ${directory.order}, 0)
        returning id
      `)
      const row = (inserted.rows as Array<{ id: number }>)[0]
      if (!row) throw new Error('notes.wikis directory insert did not return an id')
      localIdBySyncId.set(directory.id, row.id)
      // The `on conflict do nothing` covers an id already mapped to a directory of another wiki
      // (impossible through the UI, but a malformed payload must not abort the whole sync batch);
      // the next export would assign that directory a fresh portable id.
      await tx.execute(sql`
        insert into data_entity_map (dataset, local_id, sync_id)
        values (${DATASET}, ${wikiDirectoryLocalId(row.id)}, ${directory.id})
        on conflict (dataset, local_id) do nothing
      `)
    }

    // Top-down: every parent id is guaranteed present by `parseWikiPayload`, so one BFS pass is
    // enough to resolve local parent keys and the `level` column.
    const children = new Map<string | null, WikiDirectoryPayload[]>()
    for (const directory of directories) {
      const bucket = children.get(directory.parentId) ?? []
      bucket.push(directory)
      children.set(directory.parentId, bucket)
    }
    const levels = new Map<string, number>()
    const queue: WikiDirectoryPayload[] = [...(children.get(null) ?? [])]
    while (queue.length > 0) {
      const directory = queue.shift() as WikiDirectoryPayload
      const localId = localIdBySyncId.get(directory.id)
      if (localId === undefined) throw new Error(`notes.wikis: directory ${directory.id} was lost`)
      const parentLocalId =
        directory.parentId === null ? null : (localIdBySyncId.get(directory.parentId) ?? null)
      const level = directory.parentId === null ? 0 : (levels.get(directory.parentId) ?? 0) + 1
      levels.set(directory.id, level)
      await tx.execute(sql`
        update wiki_directories
        set parent_id = ${parentLocalId}, name = ${directory.name}, sort_order = ${directory.order},
            level = ${level}, updated_at = now()
        where id = ${localId}
      `)
      for (const child of children.get(directory.id) ?? []) queue.push(child)
    }
  }

  /**
   * Removes the wiki and cascades its directories (and directory links); mappings go with them.
   *
   * Documents whose last directory link disappears with this wiki are deleted too, mirroring the
   * local `deleteWikiTx` semantics: a shared document survives while another wiki still references
   * it. Deleting only the wiki row used to leave the documents orphaned on synced devices
   * (NOTES-01). The local writer also strips graph source references and records document
   * tombstones for the cascade; the applier must strip the graph references too, otherwise replayed
   * peers keep stale `source_note_ids` until a rebuild (N5).
   */
  private async deleteWiki(tx: PgliteTransaction, localId: number): Promise<void> {
    const directoryRows = await tx.execute(sql`
      select id from wiki_directories where wiki_id = ${localId}
    `)
    const directoryLocalIds = (directoryRows.rows as Array<{ id: number }>).map((row) =>
      wikiDirectoryLocalId(row.id)
    )
    const documentRows = await tx.execute(sql`
      select distinct dd.doc_id
      from directory_documents dd
      inner join wiki_directories wd on wd.id = dd.directory_id
      where wd.wiki_id = ${localId}
    `)
    const documentIds = (documentRows.rows as Array<{ doc_id: number }>).map((row) => row.doc_id)
    if (directoryLocalIds.length > 0) {
      const mappedDirectoryIds = sql.join(
        directoryLocalIds.map((localId) => sql`${localId}`),
        sql`, `
      )
      await tx.execute(sql`
        delete from data_entity_map
        where dataset = ${DATASET} and local_id in (${mappedDirectoryIds})
      `)
    }
    await this.deleteWikiMapping(tx, localId)
    // The FKs cascade wiki_directories and directory_documents.
    await tx.execute(sql`delete from wiki where id = ${localId}`)
    // After the cascade removed this wiki's links, drop the documents no directory references any
    // more; documents shared with another wiki survive because its links still exist.
    if (documentIds.length > 0) {
      const docIds = sql.join(
        documentIds.map((documentId) => sql`${documentId}`),
        sql`, `
      )
      const removedDocuments = await tx.execute(sql`
        delete from documents
        where id in (${docIds})
          and not exists (
            select 1 from directory_documents dd where dd.doc_id = documents.id
          )
        returning id
      `)
      const removedDocumentIds = (removedDocuments.rows as Array<{ id: number }>).map(
        (row) => row.id
      )
      // Mirror the local writer: a removed document must not leave graph references behind (N5).
      // The writer records `notes.documents` tombstones for these documents once, when it performs
      // the cascade; the applier only replays a remote tombstone (echoing one here would be wrong).
      await cleanGraphRefs(tx, removedDocumentIds)
    }
  }

  private async deleteWikiMapping(tx: PgliteTransaction, localId: number): Promise<void> {
    await tx.execute(sql`
      delete from data_entity_map where dataset = ${DATASET} and local_id = ${String(localId)}
    `)
  }

  private async findWikiLocalId(tx: PgliteTransaction, syncId: string): Promise<number | null> {
    const rows = await tx.execute(sql`
      select local_id from data_entity_map
      where dataset = ${DATASET} and sync_id = ${syncId} and local_id ~ '^[0-9]+$'
      limit 1
    `)
    const row = (rows.rows as Array<{ local_id: string }>)[0]
    return row ? Number(row.local_id) : null
  }
}
