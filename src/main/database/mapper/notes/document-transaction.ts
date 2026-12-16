/**
 * Transactional write core for the `notes.documents` mapper.
 *
 * One synchronised document spans two local tables: the `documents` row (metadata) and its 1:1
 * `documents_content` row (the Markdown body plus the optional cover image reference). Both, the
 * optional `images` row and the outbox row are committed in one transaction.
 *
 * Kept separate from `document.ts` so it can be exercised by the plain Node test runner against an
 * in-memory PGlite database (this module imports no Electron / app-global ORM). The tables are
 * written through SQL for the same reason the dataset appliers do it: the notes schema modules use
 * extensionless imports, which the plain Node runner cannot resolve. Column names and defaults must
 * stay in sync with `src/main/database/schema/notes/document.ts`.
 *
 * `document.ts` supplies the process-wide change recorder and the edition-gated `record` option: a
 * pristine build (no sync engine) writes only the domain rows, so `data_change` does not accumulate
 * rows nobody will ever consume.
 *
 * When a write recorded an outbox row it notifies the edition-neutral local-change hook
 * (`data-platform/local-change.ts`) **after** the transaction commits, so the connected sync loop
 * can schedule a debounced push. A pristine build registers no listener, so the notify is a no-op.
 *
 * The recorded value mirrors the `notes.documents` payload contract parsed by `DocumentsApplier`
 * (`data-platform/adapters/local/appliers/documents.ts`): `{ title, summary, tags: string[], content }`.
 * `documents.tags` is TEXT holding a JSON array (or a legacy raw string); the payload always carries
 * an array. The table has no `properties` column, so that optional envelope field is omitted.
 *
 * A cover image is an `images` row of its own and is not part of the `notes.documents` payload, so it
 * is written through `image-transaction.ts`: the image row and its `notes.images` upsert join this
 * same transaction (see that module for the content-addressed identity rules).
 */
import { sql, type SQL } from 'drizzle-orm'
import logger from 'electron-log'
import type { Orm } from '../../orm'
import type { ChangeRecorder } from '../../../data-platform/app/change-recorder.ts'
import type { DocumentPayload } from '../../../data-platform/adapters/local/appliers/documents.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import { saveImageInTransaction } from './image-transaction.ts'
import {
  ensureEntryAtRootTx,
  placeEntryTx,
  recordEntryDeleteForItemTx
} from './library-placement-tx.ts'

const DATASET = 'notes.documents' as const

/** Canonical payload without the forward-compatible `properties` bag (not persisted yet). */
type DocumentChangeValue = Omit<DocumentPayload, 'properties'>

/** Narrow handle needed by the graph-reference cleanup (ORM and transaction both satisfy it). */
type ExecuteHandle = Pick<Orm, 'execute'>

export interface AddDocInput {
  title: string
  summary: string | null
  tags: string | null
  image?: string | null
  content?: string | null
}

export interface UpdateDocInput {
  title?: string
  summary?: string | null
  tags?: string | null
  image?: string | null
  content?: string | null
}

/**
 * Result of `updateDocTx`: `no-fields` and `missing` both mean "nothing was written" (the mapper
 * keeps its historical `false` return and warning log for both).
 */
export type DocUpdateOutcome = 'updated' | 'no-fields' | 'missing'

interface DocumentRow {
  title: string
  summary: string | null
  tags: string | null
}

/**
 * Converts the stored `documents.tags` text to the canonical array.
 *
 * The notes UI writes a JSON array string; the tool layer may pass a raw "a, b" string through the
 * same column. A raw string is split on commas so the outbox payload still matches the applier
 * contract (`tags: string[]`); JSON arrays are used as-is.
 */
export function tagsFromColumn(tags: string | null): string[] {
  if (tags === null || tags.trim() === '') return []
  try {
    const parsed: unknown = JSON.parse(tags)
    if (Array.isArray(parsed) && parsed.every((tag) => typeof tag === 'string')) {
      return parsed as string[]
    }
  } catch {
    // Not JSON: fall through to the legacy raw-string handling below.
  }
  const parts = tags
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '')
  return parts.length > 0 ? parts : [tags]
}

function documentPayloadFromRow(row: DocumentRow, content: string | null): DocumentChangeValue {
  return {
    title: row.title,
    summary: row.summary,
    tags: tagsFromColumn(row.tags),
    // The applier requires a string body; a local "no content" row maps to an empty document.
    content: content ?? ''
  }
}

/**
 * Removes a document id from graph_entities / graph_relations source_note_ids (JSON array strings).
 * Keeps the raw SQL: jsonb_array_elements + jsonb_agg cannot be expressed with the query builder.
 */
function stripSourceNoteId(table: 'graph_entities' | 'graph_relations', docId: number): SQL {
  return sql`
    UPDATE ${sql.identifier(table)}
    SET source_note_ids = COALESCE((
      SELECT jsonb_agg(elem)::text
      FROM jsonb_array_elements(source_note_ids::jsonb) AS elem
      WHERE (elem)::int != CAST(${docId} AS int)
    ), '[]')
    WHERE EXISTS (
      SELECT 1 FROM jsonb_array_elements(source_note_ids::jsonb) a
      WHERE (a)::int = CAST(${docId} AS int)
    )
  `
}

/** Entities/relations whose source_note_ids became empty have no source documents left; delete them outright */
const DELETE_EMPTY_GRAPH_ROWS: SQL[] = [
  sql`DELETE FROM graph_entities WHERE source_note_ids = '[]' OR source_note_ids IS NULL OR source_note_ids = ''`,
  sql`DELETE FROM graph_relations WHERE source_note_ids = '[]' OR source_note_ids IS NULL OR source_note_ids = ''`
]

/** Clean up graph references for a batch of documents inside a transaction (shared by single and time-range deletion) */
export async function cleanGraphRefs(tx: ExecuteHandle, docIds: number[]): Promise<void> {
  for (const docId of docIds) {
    await tx.execute(stripSourceNoteId('graph_entities', docId))
    await tx.execute(stripSourceNoteId('graph_relations', docId))
  }
  for (const stmt of DELETE_EMPTY_GRAPH_ROWS) {
    await tx.execute(stmt)
  }
}

/**
 * Inserts a document, its body and its outbox row in one transaction.
 *
 * `options.record` defaults to `true`; the mapper passes the process-wide `recordingEnabled` so a
 * pristine build skips the outbox append while the domain rows still commit.
 */
export async function addDocTx(
  db: Orm,
  recorder: ChangeRecorder,
  doc: AddDocInput,
  options: {
    record?: boolean
    /** Unified-library placement for items created inside a library folder. */
    placement?: { libraryId: number; folderId: number | null }
  } = {}
): Promise<number> {
  let recorded = false
  const docId = await db.transaction(async (tx) => {
    const { title, summary, tags, image, content } = doc
    const imageId = await saveImageInTransaction(tx, recorder, image ?? null, options)

    const inserted = await tx.execute(sql`
      insert into documents (title, summary, tags)
      values (${title}, ${summary || null}, ${tags || null})
      returning id
    `)
    const docId = (inserted.rows as Array<{ id: number }>)[0]?.id
    if (docId === undefined) throw new Error('addDoc: insert did not return an id')

    const contentValue = content || null
    await tx.execute(sql`
      insert into documents_content (doc_id, image_id, content)
      values (${docId}, ${imageId}, ${contentValue})
    `)

    if (options.placement) {
      await placeEntryTx(
        tx,
        {
          libraryId: options.placement.libraryId,
          folderId: options.placement.folderId,
          kind: 'document',
          itemId: docId
        },
        recorder,
        options.record !== false
      )
    } else {
      // Content created through legacy channels or AI tools stays visible in the unified library.
      await ensureEntryAtRootTx(tx, 'document', docId, recorder, options.record !== false)
    }

    if (options.record !== false) {
      await recorder.recordUpsert(tx, {
        dataset: DATASET,
        localId: String(docId),
        value: {
          title,
          summary: summary || null,
          tags: tagsFromColumn(tags || null),
          content: contentValue ?? ''
        },
        baseCursor: 0
      })
      recorded = true
    }
    return docId
  })
  // Notify only after the commit: a rolled-back write must not request a push.
  if (recorded) notifyLocalChange()
  return docId
}

/**
 * Updates a document and/or its body, then records the resulting row in the same transaction.
 * Returns `no-fields` when the caller supplied no updatable field and `missing` when no row
 * matched, so the mapper can keep its exact `boolean` return and logging.
 * `options.record` defaults to `true`; the mapper passes the edition-gated `recordingEnabled`.
 */
export async function updateDocTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  updates: UpdateDocInput,
  options: { record?: boolean } = {}
): Promise<DocUpdateOutcome> {
  let recorded = false
  const outcome = await db.transaction(async (tx) => {
    const documentSets: SQL[] = []
    if (updates.title !== undefined) documentSets.push(sql`title = ${updates.title}`)
    if (updates.summary !== undefined) documentSets.push(sql`summary = ${updates.summary}`)
    if (updates.tags !== undefined) documentSets.push(sql`tags = ${updates.tags}`)

    const contentSets: SQL[] = []
    // The cover image is saved (and recorded) at most once per update: the "content row missing"
    // branch below reuses this id instead of inserting/recording the same image a second time.
    let nextImageId: string | null | undefined
    const resolveImageId = async (): Promise<string | null> => {
      if (nextImageId === undefined) {
        nextImageId = await saveImageInTransaction(tx, recorder, updates.image ?? null, options)
      }
      return nextImageId
    }
    if (updates.image !== undefined) {
      contentSets.push(sql`image_id = ${await resolveImageId()}`)
    }
    if (updates.content !== undefined) contentSets.push(sql`content = ${updates.content}`)

    if (documentSets.length === 0 && contentSets.length === 0) return 'no-fields'

    // Consistent with the original implementation: any field update refreshes documents.updated_at
    documentSets.push(sql`updated_at = now()`)

    let hasChanges = false

    const documentUpdated = await tx.execute(sql`
      update documents
      set ${sql.join(documentSets, sql`, `)}
      where id = ${id}
      returning id
    `)
    hasChanges = hasChanges || documentUpdated.rows.length > 0

    if (contentSets.length > 0) {
      // Check if content row exists
      const existing = await tx.execute(sql`
        select id from documents_content where doc_id = ${id} limit 1
      `)

      if (existing.rows.length > 0) {
        contentSets.push(sql`updated_at = now()`)
        const contentUpdated = await tx.execute(sql`
          update documents_content
          set ${sql.join(contentSets, sql`, `)}
          where doc_id = ${id}
          returning id
        `)
        hasChanges = hasChanges || contentUpdated.rows.length > 0
      } else {
        const imageId = await resolveImageId()
        const content = updates.content || null
        await tx.execute(sql`
          insert into documents_content (doc_id, image_id, content)
          values (${id}, ${imageId}, ${content})
        `)
        hasChanges = true
      }
    }

    if (!hasChanges) return 'missing'

    const documentRows = await tx.execute(sql`
      select title, summary, tags from documents where id = ${id} limit 1
    `)
    const documentRow = (documentRows.rows as unknown as DocumentRow[])[0]
    // Either the UPDATE matched the row or the content INSERT's foreign key proved it exists.
    if (!documentRow) {
      throw new Error(`updateDoc: document ${id} disappeared inside its transaction`)
    }
    const contentResult = await tx.execute(sql`
      select content from documents_content where doc_id = ${id} limit 1
    `)
    const content = (contentResult.rows as Array<{ content: string | null }>)[0]?.content ?? null

    if (options.record !== false) {
      await recorder.recordUpsert(tx, {
        dataset: DATASET,
        localId: String(id),
        value: documentPayloadFromRow(documentRow, content),
        baseCursor: 0
      })
      recorded = true
    }
    return 'updated'
  })
  if (recorded) notifyLocalChange()
  return outcome
}

/** Cleanup hook run after a committed document delete (removes the document from the retrieval index). */
export type DocumentIndexCleanup = (docId: number) => Promise<void>

/**
 * Default retrieval-index cleanup for a deleted document.
 *
 * Resolved lazily because the search indexer imports Electron-backed services (provider/embedding
 * config, the app-global database singleton) which the plain-Node write-core tests do not load. It is
 * best-effort: the row is already committed and an index failure must not fail the delete.
 */
async function removeDeletedDocumentFromIndex(docId: number): Promise<void> {
  const { removeDocumentFromIndex } = await import('../../../search/indexer')
  await removeDocumentFromIndex(docId)
}

/**
 * Deletes a document, its body and its graph references in one transaction, recording the outbox
 * tombstone in that same transaction. Returns the number of document rows removed.
 * `options.record` defaults to `true`; the mapper passes the edition-gated `recordingEnabled`.
 *
 * `options.removeFromIndex` overrides the best-effort retrieval-index cleanup (tests inject it to
 * avoid loading the Electron-bound indexer); defaults to the real `removeDocumentFromIndex`.
 */
/** Deletes one document inside an existing transaction (shared by deleteDocTx and library/folder deletes). */
export async function deleteDocInTx(
  tx: ExecuteHandle,
  recorder: ChangeRecorder,
  id: number,
  options: { record?: boolean } = {}
): Promise<number> {
  const record = options.record !== false
  // Placement tombstone must be recorded while the document row still exists for id mapping.
  await recordEntryDeleteForItemTx(tx, recorder, 'document', id, record)
  await tx.execute(sql`delete from documents_content where doc_id = ${id}`)
  const deleted = await tx.execute(sql`delete from documents where id = ${id} returning id`)
  const changes = deleted.rows.length
  await cleanGraphRefs(tx, [id])
  if (changes > 0 && record) {
    await recorder.recordDelete(tx as never, {
      dataset: DATASET,
      localId: String(id),
      baseCursor: 0
    })
  }
  return changes
}

export async function deleteDocTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  options: { record?: boolean; removeFromIndex?: DocumentIndexCleanup } = {}
): Promise<number> {
  let recorded = false
  const changes = await db.transaction(async (tx) =>
    deleteDocInTx(tx, recorder, id, {
      record: options.record
    })
  )
  if (changes > 0 && options.record !== false) recorded = true
  if (recorded) notifyLocalChange()
  // NOTES-S4: await the index/cache cleanup before returning. It used to be fire-and-forget in the
  // mapper after the commit, so a quit (or a rejected promise) right after the delete could leave
  // the semantic index returning the removed document id until the next reconcile.
  if (changes > 0) {
    const cleanup = options.removeFromIndex ?? removeDeletedDocumentFromIndex
    try {
      await cleanup(id)
    } catch (error) {
      logger.warn(
        '[document-transaction] Failed to remove the deleted document from the index:',
        error
      )
    }
  }
  return changes
}

/** Best-effort retrieval-index cleanup for a document deleted inside another transaction. */
export async function cleanupDeletedDocumentIndex(docId: number): Promise<void> {
  await removeDeletedDocumentFromIndex(docId)
}
