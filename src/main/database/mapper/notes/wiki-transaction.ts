/**
 * Transactional write core for the `notes.wikis` mapper (knowledge bases **and** their directories).
 *
 * One synchronised wiki spans the `wiki` row (metadata + cover) and its `wiki_directories` tree. The
 * canonical `notes.wikis` payload embeds the complete directory tree (see `appliers/wiki.ts`), so a
 * directory create/rename/move/delete is recorded as another upsert of the **owning wiki** with the
 * resulting tree, and a wiki delete records one tombstone (the directories are embedded). Domain
 * rows and the outbox row are committed in one transaction, so a crash can never persist one without
 * the other.
 *
 * Kept separate from `wiki.ts` so it can be exercised by the plain Node test runner against an
 * in-memory PGlite database (this module imports no Electron / app-global ORM). The tables are written
 * through SQL for the same reason the dataset appliers do it: the notes schema modules use
 * extensionless imports, which the plain Node runner cannot resolve. Column names and defaults must
 * stay in sync with `src/main/database/schema/notes/{wiki,document}.ts`.
 *
 * ## Identity
 *
 * The wiki row keeps its historical serial key; its portable `sync_id` lives in `data_entity_map`
 * exactly like documents/todos (`local_id = String(wikiId)`). Directories have no `sync_id` column, so
 * they share the same dataset mapping space with the `dir:` prefix (`wikiDirectoryLocalId`) and get a
 * portable id through `recorder.syncIdFor()` before the payload is built — the payload builder sorts
 * siblings by those portable ids, so every mapped directory must exist first.
 *
 * ## Edition gate and notification
 *
 * `wiki.ts` supplies the process-wide change recorder and the edition-gated `record` option: a
 * pristine build (no sync engine) writes only the domain rows, so `data_change` does not accumulate
 * rows nobody will ever consume. A write that recorded an outbox row notifies the edition-neutral
 * local-change hook **after** the transaction commits, so the connected sync loop can schedule a
 * debounced push. A pristine build registers no listener, so the notify is a no-op.
 *
 * The recorded value mirrors the `notes.wikis` payload contract parsed by `WikisApplier`
 * (`data-platform/adapters/local/appliers/wiki.ts`): `{ title, summary, coverImageId, directories[] }`,
 * built with the shared builders in `data-platform/adapters/local/payloads.ts` so it is byte-identical
 * to a backup export.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { Orm } from '../../orm'
import type {
  ChangeRecorder,
  RecorderTransaction
} from '../../../data-platform/app/change-recorder.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import { wikiDirectoryLocalId } from '../../../data-platform/adapters/local/appliers/wiki.ts'
import {
  wikiDirectoryPayloads,
  wikiPayloadFromRow,
  type WikiDirectorySourceRow
} from '../../../data-platform/adapters/local/payloads.ts'
import { deleteImageInTransaction, saveImageInTransaction } from './image-transaction.ts'
import { cleanGraphRefs } from './document-transaction.ts'

const DATASET = 'notes.wikis' as const

/**
 * Dataset of the documents that the cascade may delete. Their tombstones are recorded in the same
 * transaction: without them a peer that already holds the document can re-create it as an orphan
 * through last-write-wins, because the document row disappearing locally was never announced.
 */
const DOCUMENT_DATASET = 'notes.documents' as const

/** Edition gate shared by every write core: `record: false` is what a pristine build passes. */
export interface WikiWriteOptions {
  record?: boolean
}

/** One directory created together with a new wiki (the create transaction commits the whole tree). */
export interface NewWikiDirectoryInput {
  name: string
  /** Sibling position; defaults to the `wiki_directories.sort_order` default of 0. */
  sortOrder?: number
  /**
   * Index of the parent in the same array. The parent must appear **earlier** in the array so the
   * tree can be inserted top-down; omitted or `null` makes the directory a root.
   */
  parentIndex?: number | null
}

export interface AddWikiInput {
  title: string
  summary: string | null
  tags: string | null
  image?: string | null
  /** Optional initial directory tree; the `wiki` mapper passes none (directories are added later). */
  directories?: readonly NewWikiDirectoryInput[]
}

export interface UpdateWikiInput {
  title?: string
  summary?: string | null
  tags?: string | null
  image?: string | null
}

export interface AddDirectoryInput {
  wiki_id: number
  parent_id?: number | null
  name: string
  sort_order?: number | null
  level?: number | null
}

export interface UpdateDirectoryInput {
  name?: string
  parent_id?: number | null
  sort_order?: number | null
  level?: number | null
}

/**
 * Result of a wiki/directory update: `no-fields` and `missing` both mean "nothing was written" (the
 * mapper keeps its historical `false` return and warning log for the no-field case).
 */
export type WikiUpdateOutcome = 'updated' | 'no-fields' | 'missing'

/** `wiki` columns that participate in the canonical payload. */
interface WikiPayloadRow {
  title: string
  summary: string | null
  image_id: string | null
}

/** `wiki_directories` row; the directory tree is embedded in the wiki payload. */
type WikiDirectoryRow = WikiDirectorySourceRow

/**
 * Resolves (creating on first write) the portable ids of every directory of `wikiId` and records
 * the canonical `notes.wikis` upsert for the current row state in the caller's transaction.
 *
 * The mapping rows must exist before the payload is built because the shared builder sorts siblings
 * by portable id, so this is the single place directory identities are materialised.
 */
async function recordWikiInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  wikiId: number
): Promise<void> {
  const wikiResult = await tx.execute(sql`
    select title, summary, image_id from wiki where id = ${wikiId} limit 1
  `)
  const wikiRow = (wikiResult.rows as unknown as WikiPayloadRow[])[0]
  if (!wikiRow) {
    throw new Error(`recordWiki: wiki ${wikiId} disappeared inside its transaction`)
  }
  const directoryResult = await tx.execute(sql`
    select id, parent_id, name, sort_order
    from wiki_directories
    where wiki_id = ${wikiId}
    order by id
  `)
  const directoryRows = directoryResult.rows as unknown as WikiDirectoryRow[]
  const directorySyncIds = new Map<number, string>()
  for (const directoryRow of directoryRows) {
    const { syncId } = await recorder.syncIdFor(tx, DATASET, wikiDirectoryLocalId(directoryRow.id))
    directorySyncIds.set(directoryRow.id, syncId)
  }
  const directories = wikiDirectoryPayloads(directoryRows, (localId) => {
    const syncId = directorySyncIds.get(localId)
    if (syncId === undefined) throw new Error(`recordWiki: directory ${localId} has no portable id`)
    return syncId
  })
  await recorder.recordUpsert(tx, {
    dataset: DATASET,
    localId: String(wikiId),
    value: wikiPayloadFromRow(wikiRow, directories),
    baseCursor: 0
  })
}

/** Deletes the `dir:` identity mappings of directories that no longer exist. */
async function deleteDirectoryMappings(
  tx: RecorderTransaction,
  directoryIds: readonly number[]
): Promise<void> {
  if (directoryIds.length === 0) return
  const localIds = sql.join(
    directoryIds.map((directoryId) => sql`${wikiDirectoryLocalId(directoryId)}`),
    sql`, `
  )
  await tx.execute(sql`
    delete from data_entity_map where dataset = ${DATASET} and local_id in (${localIds})
  `)
}

/**
 * Inserts a wiki, its optional initial directory tree and its outbox row in one transaction.
 *
 * `options.record` defaults to `true`; the mapper passes the process-wide `recordingEnabled` so a
 * pristine build skips the outbox append while the domain rows still commit.
 */
export async function addWikiTx(
  db: Orm,
  recorder: ChangeRecorder,
  wikiInput: AddWikiInput,
  options: WikiWriteOptions = {}
): Promise<number> {
  let recorded = false
  const wikiId = await db.transaction(async (tx) => {
    const { title, summary, tags, image, directories = [] } = wikiInput
    // A cover is an image row of its own: save (and record) it in this transaction so the wiki's
    // `coverImageId` foreign key can never point at a missing row.
    const imageId = await saveImageInTransaction(tx, recorder, image ?? null, options)

    const inserted = await tx.execute(sql`
      insert into wiki (title, summary, tags, image_id)
      values (${title}, ${summary || null}, ${tags || null}, ${imageId})
      returning id
    `)
    const id = (inserted.rows as Array<{ id: number }>)[0]?.id
    if (id === undefined) throw new Error('addWiki: insert did not return an id')

    // Top-down insert so each child can reference the local serial id of its parent.
    const localIds: number[] = []
    const levels: number[] = []
    for (const [index, directory] of directories.entries()) {
      const parentIndex = directory.parentIndex ?? null
      let parentLocalId: number | null = null
      let level = 0
      if (parentIndex !== null) {
        if (!Number.isInteger(parentIndex) || parentIndex < 0 || parentIndex >= index) {
          throw new Error(
            `addWiki: directory ${index} has an invalid parent index ${parentIndex}; ` +
              'the parent must be an earlier entry of the same directory list'
          )
        }
        parentLocalId = localIds[parentIndex]
        level = levels[parentIndex] + 1
      }
      const directoryInserted = await tx.execute(sql`
        insert into wiki_directories (wiki_id, parent_id, name, sort_order, level)
        values (${id}, ${parentLocalId}, ${directory.name}, ${directory.sortOrder ?? 0}, ${level})
        returning id
      `)
      const directoryId = (directoryInserted.rows as Array<{ id: number }>)[0]?.id
      if (directoryId === undefined) {
        throw new Error('addWiki: directory insert did not return an id')
      }
      localIds.push(directoryId)
      levels.push(level)
    }

    if (options.record !== false) {
      await recordWikiInTransaction(tx, recorder, id)
      recorded = true
    }
    return id
  })
  // Notify only after the commit: a rolled-back write must not request a push.
  if (recorded) notifyLocalChange()
  return wikiId
}

/**
 * Updates a wiki and records the resulting row in the same transaction.
 * Returns `no-fields` when the caller supplied no updatable field and `missing` when no row matched,
 * so the mapper can keep its exact `boolean` return and logging.
 */
export async function updateWikiTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  updates: UpdateWikiInput,
  options: WikiWriteOptions = {}
): Promise<WikiUpdateOutcome> {
  let recorded = false
  const outcome = await db.transaction(async (tx) => {
    const sets: SQL[] = []
    if (updates.title !== undefined) sets.push(sql`title = ${updates.title}`)
    if (updates.summary !== undefined) sets.push(sql`summary = ${updates.summary}`)
    if (updates.tags !== undefined) sets.push(sql`tags = ${updates.tags}`)
    if (updates.image !== undefined) {
      const imageId = await saveImageInTransaction(tx, recorder, updates.image ?? null, options)
      sets.push(sql`image_id = ${imageId}`)
    }

    if (sets.length === 0) return 'no-fields'

    sets.push(sql`updated_at = now()`)
    const result = await tx.execute(sql`
      update wiki set ${sql.join(sets, sql`, `)} where id = ${id} returning id
    `)
    if (result.rows.length === 0) return 'missing'

    if (options.record !== false) {
      await recordWikiInTransaction(tx, recorder, id)
      recorded = true
    }
    return 'updated'
  })
  if (recorded) notifyLocalChange()
  return outcome
}

/**
 * Deletes a wiki, its cover image when free, and records the outbox tombstones in one transaction.
 * The directories are embedded in the wiki entity, so their rows are removed by the cascade and only
 * their `dir:` identity mappings are cleaned explicitly; the wiki mapping itself survives so the
 * tombstone can still be replayed/pushed (same rule as documents/todos).
 *
 * Documents whose last directory link disappears with the wiki are deleted too (NOTES-01) and each
 * one records its own `notes.documents` tombstone in the same transaction (N5): the cascade is a
 * local consequence of the wiki tombstone, but a peer that already holds the document would
 * otherwise re-create it as an orphan via last-write-wins because that device never saw its delete.
 * The graph-reference cleanup runs for the same documents, mirroring `deleteDocTx`.
 */
export async function deleteWikiTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  options: WikiWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const deleted = await db.transaction(async (tx) => {
    // 1. Documents reachable through this wiki's directory links.
    const documentResult = await tx.execute(sql`
      select distinct dd.doc_id
      from directory_documents dd
      inner join wiki_directories wd on wd.id = dd.directory_id
      where wd.wiki_id = ${id}
    `)
    const documentIds = (documentResult.rows as Array<{ doc_id: number }>).map((row) => row.doc_id)

    // 2. The wiki row itself also proves existence and carries the optional cover image.
    const wikiResult = await tx.execute(sql`
      select image_id from wiki where id = ${id} limit 1
    `)
    const wikiRow = (wikiResult.rows as Array<{ image_id: string | null }>)[0]
    const coverImageId = wikiRow?.image_id ?? null

    // 3. Directory ids before the cascade, for the identity-mapping cleanup.
    const directoryResult = await tx.execute(sql`
      select id from wiki_directories where wiki_id = ${id}
    `)
    const directoryIds = (directoryResult.rows as Array<{ id: number }>).map((row) => row.id)

    // 4. Record the tombstone while the wiki still exists (an upsert needs a row to build a payload;
    //    a delete only needs the identity mapping).
    if (wikiRow !== undefined && options.record !== false) {
      await recorder.recordDelete(tx, { dataset: DATASET, localId: String(id), baseCursor: 0 })
      recorded = true
    }

    // 5. Remove the wiki row; foreign keys cascade wiki_directories and directory_documents.
    await tx.execute(sql`delete from wiki where id = ${id}`)

    // 6. Delete documents whose last directory link disappeared with this wiki; documents still
    //    referenced by another wiki's directory survive. This must run *after* the wiki delete:
    //    before it, the "no directory references it" predicate still saw this wiki's own links, so
    //    no document was ever deleted and the rows were orphaned (NOTES-01).
    if (documentIds.length > 0) {
      const docIds = sql.join(
        documentIds.map((documentId) => sql`${documentId}`),
        sql`, `
      )
      const deletedDocuments = await tx.execute(sql`
        delete from documents
        where id in (${docIds})
          and not exists (
            select 1 from directory_documents dd where dd.doc_id = documents.id
          )
        returning id
      `)
      const removedDocumentIds = (deletedDocuments.rows as Array<{ id: number }>).map(
        (row) => row.id
      )
      // A removed document must not leave graph references behind (same rule as deleteDocTx).
      await cleanGraphRefs(tx, removedDocumentIds)
      // ...and its deletion must be announced to the peer devices in the same transaction, or a
      // later `notes.documents` upsert from a peer would re-create the document as an orphan (N5).
      // The identity mapping survives (same rule as deleteDocTx), so replay/push can resolve it.
      if (removedDocumentIds.length > 0 && options.record !== false) {
        for (const documentId of removedDocumentIds) {
          await recorder.recordDelete(tx, {
            dataset: DOCUMENT_DATASET,
            localId: String(documentId),
            baseCursor: 0
          })
        }
        recorded = true
      }
    }

    // 7. The directory mappings no longer describe live rows (the directories were embedded).
    await deleteDirectoryMappings(tx, directoryIds)

    // 8. Cover cleanup: only an actually removed (unreferenced) image records a tombstone. The
    //    "referenced" outcome keeps the row for the still-displayed picture, like the applier.
    if (coverImageId !== null) {
      const outcome = await deleteImageInTransaction(tx, recorder, coverImageId, options)
      if (outcome === 'deleted' && options.record !== false) recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return deleted
}

/** Inserts a directory and records the owning wiki's updated payload in the same transaction. */
export async function addDirectoryTx(
  db: Orm,
  recorder: ChangeRecorder,
  directory: AddDirectoryInput,
  options: WikiWriteOptions = {}
): Promise<number> {
  let recorded = false
  const directoryId = await db.transaction(async (tx) => {
    const { wiki_id, parent_id, name, sort_order, level } = directory
    const inserted = await tx.execute(sql`
      insert into wiki_directories (wiki_id, parent_id, name, sort_order, level)
      values (${wiki_id}, ${parent_id || null}, ${name}, ${sort_order || 0}, ${level || 0})
      returning id
    `)
    const id = (inserted.rows as Array<{ id: number }>)[0]?.id
    if (id === undefined) throw new Error('addDirectory: insert did not return an id')

    if (options.record !== false) {
      await recordWikiInTransaction(tx, recorder, wiki_id)
      recorded = true
    }
    return id
  })
  if (recorded) notifyLocalChange()
  return directoryId
}

/**
 * Updates a directory and records the owning wiki's new tree in the same transaction.
 * Returns `no-fields` for a no-field update and `missing` when no row matched.
 */
export async function updateDirectoryTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  updates: UpdateDirectoryInput,
  options: WikiWriteOptions = {}
): Promise<WikiUpdateOutcome> {
  let recorded = false
  const outcome = await db.transaction(async (tx) => {
    // Read the owner first: the payload embeds the whole tree of the wiki this directory belongs to.
    const ownerResult = await tx.execute(sql`
      select wiki_id from wiki_directories where id = ${id} limit 1
    `)
    const wikiId = (ownerResult.rows as Array<{ wiki_id: number }>)[0]?.wiki_id

    const sets: SQL[] = []
    if (updates.name !== undefined) sets.push(sql`name = ${updates.name}`)
    if (updates.parent_id !== undefined) sets.push(sql`parent_id = ${updates.parent_id}`)
    if (updates.sort_order !== undefined) sets.push(sql`sort_order = ${updates.sort_order}`)
    if (updates.level !== undefined) sets.push(sql`level = ${updates.level}`)

    if (sets.length === 0) return 'no-fields'

    sets.push(sql`updated_at = now()`)
    const result = await tx.execute(sql`
      update wiki_directories set ${sql.join(sets, sql`, `)} where id = ${id} returning id
    `)
    if (result.rows.length === 0) return 'missing'

    if (options.record !== false && wikiId !== undefined) {
      await recordWikiInTransaction(tx, recorder, wikiId)
      recorded = true
    }
    return 'updated'
  })
  if (recorded) notifyLocalChange()
  return outcome
}

/**
 * Deletes a directory (and its subtree through the parent cascade), removes the stale directory
 * identity mappings and records the owning wiki's new tree in the same transaction.
 */
export async function deleteDirectoryTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  options: WikiWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const deleted = await db.transaction(async (tx) => {
    const ownerResult = await tx.execute(sql`
      select wiki_id from wiki_directories where id = ${id} limit 1
    `)
    const wikiId = (ownerResult.rows as Array<{ wiki_id: number }>)[0]?.wiki_id
    if (wikiId === undefined) return false

    // Collect the subtree before the delete: the parent_id foreign key cascades it away. `union`
    // (not `union all`) also makes the walk terminate on a corrupt parent cycle.
    const subtreeResult = await tx.execute(sql`
      with recursive subtree as (
        select id from wiki_directories where id = ${id}
        union
        select d.id from wiki_directories d inner join subtree s on d.parent_id = s.id
      )
      select id from subtree
    `)
    const removedDirectoryIds = (subtreeResult.rows as Array<{ id: number }>).map((row) => row.id)

    await tx.execute(sql`delete from wiki_directories where id = ${id}`)
    await deleteDirectoryMappings(tx, removedDirectoryIds)

    if (options.record !== false) {
      await recordWikiInTransaction(tx, recorder, wikiId)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return deleted
}
