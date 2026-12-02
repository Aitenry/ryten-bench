/**
 * Transactional write core for `notes.document-links`.
 *
 * A link is one `directory_documents` row; adding/removing one is a write to that table **and** an
 * outbox change committed in the same transaction, so a crash can never persist one without the
 * other. Kept separate from the mapper (`document-links.ts`) so it can be exercised by the plain Node
 * test runner against an in-memory PGlite database (this module imports no Electron / app-global ORM).
 * The tables are written through SQL for the same reason as the other write cores: the notes schema
 * modules use extensionless imports, which the plain Node runner cannot resolve.
 *
 * ## Identity
 *
 * `directory_documents` has no natural key beyond `(doc_id, directory_id)`, so a link is a **set
 * member**: its portable entity id is the deterministic UUIDv5 of the document's and the directory's
 * portable ids (`documentLinkSyncId`), not a random id. The mapping row is written before the
 * recorder resolves it, so `syncIdFor()` reuses that deterministic id instead of generating one;
 * this mirrors the content-addressed `notes.images` identity. Two devices that add the same document
 * to the same directory therefore record the same entity id and dedupe through a set-union merge.
 *
 * ## Recording
 *
 * `options.record` defaults to `true`; the mapper passes the process-wide `recordingEnabled`, so a
 * pristine build writes only the domain row and creates no identity mappings/outbox rows. A write
 * that recorded an outbox row notifies the edition-neutral local-change hook **after** the
 * transaction commits, so the connected sync loop can schedule a debounced push; a pristine build
 * registers no listener, so the notify is a no-op.
 *
 * ## Move semantics
 *
 * There is no move primitive: a move is a `remove` (tombstone for the old directory membership)
 * followed by an `add` (upsert for the new one), which is exactly what the tools layer already does.
 * Each call records one change for its own link.
 */
import { sql } from 'drizzle-orm'
import type { Orm } from '../../orm'
import type {
  ChangeRecorder,
  RecorderTransaction
} from '../../../data-platform/app/change-recorder.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import {
  documentLinkSyncId,
  ensureDocumentLinkMapping
} from '../../../data-platform/adapters/local/appliers/document-links.ts'
import { wikiDirectoryLocalId } from '../../../data-platform/adapters/local/appliers/wiki-identity.ts'
import { documentLinkPayload } from '../../../data-platform/adapters/local/payloads.ts'

const DATASET = 'notes.document-links' as const

/** Edition gate shared by every write core: `record: false` is what a pristine build passes. */
export interface DocumentLinkWriteOptions {
  record?: boolean
}

/**
 * Resolves the portable ids of the two references of a link.
 *
 * The document id is the `notes.documents` mapping of the document row; the directory id is the
 * `notes.wikis` `dir:` mapping of the directory row. `syncIdFor()` creates a random id for a
 * reference that has never been synced, exactly like the document/wiki write cores do, so a link
 * recorded before the platform was enabled still gets a stable identity.
 */
async function linkSyncIds(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  documentId: number,
  directoryId: number
): Promise<{ documentSyncId: string; directorySyncId: string; entityId: string }> {
  const { syncId: documentSyncId } = await recorder.syncIdFor(
    tx,
    'notes.documents',
    String(documentId)
  )
  const { syncId: directorySyncId } = await recorder.syncIdFor(
    tx,
    'notes.wikis',
    wikiDirectoryLocalId(directoryId)
  )
  return {
    documentSyncId,
    directorySyncId,
    entityId: documentLinkSyncId(documentSyncId, directorySyncId)
  }
}

/**
 * Attaches a document to a directory (idempotent: a repeated call repositions the same row) and
 * records the canonical `notes.document-links` upsert in the same transaction.
 *
 * Returns the local `directory_documents.id`.
 */
export async function addDocToDirectoryTx(
  db: Orm,
  recorder: ChangeRecorder,
  directoryId: number,
  documentId: number,
  sortOrder: number = 0,
  options: DocumentLinkWriteOptions = {}
): Promise<number> {
  const order = sortOrder ?? 0
  let recorded = false
  const linkId = await db.transaction(async (tx) => {
    const inserted = await tx.execute(sql`
      insert into directory_documents (directory_id, doc_id, sort_order)
      values (${directoryId}, ${documentId}, ${order})
      on conflict (doc_id, directory_id) do update set sort_order = excluded.sort_order
      returning id
    `)
    const row = (inserted.rows as Array<{ id: number }>)[0]
    if (!row) throw new Error('addDocToDirectory: insert did not return an id')

    if (options.record !== false) {
      const { documentSyncId, directorySyncId, entityId } = await linkSyncIds(
        tx,
        recorder,
        documentId,
        directoryId
      )
      // The deterministic identity must exist before the recorder resolves the local key.
      await ensureDocumentLinkMapping(tx, String(row.id), entityId)
      await recorder.recordUpsert(tx, {
        dataset: DATASET,
        localId: String(row.id),
        value: documentLinkPayload(documentSyncId, directorySyncId, order),
        baseCursor: 0
      })
      recorded = true
    }
    return row.id
  })
  // Notify only after the commit: a rolled-back write must not request a push.
  if (recorded) notifyLocalChange()
  return linkId
}

/**
 * Detaches a document from a directory and records the tombstone in the same transaction.
 *
 * Returns `false` when the link did not exist: a missing membership records nothing (there is no
 * state change to sync). The identity mapping is written before the tombstone so the recorder can
 * resolve the deterministic entity id from the local row key; the delete path does not need the
 * domain row any more.
 */
export async function removeDocFromDirectoryTx(
  db: Orm,
  recorder: ChangeRecorder,
  directoryId: number,
  documentId: number,
  options: DocumentLinkWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const removed = await db.transaction(async (tx) => {
    const deleted = await tx.execute(sql`
      delete from directory_documents
      where directory_id = ${directoryId} and doc_id = ${documentId}
      returning id
    `)
    const row = (deleted.rows as Array<{ id: number }>)[0]
    if (!row) return false

    if (options.record !== false) {
      const { entityId } = await linkSyncIds(tx, recorder, documentId, directoryId)
      await ensureDocumentLinkMapping(tx, String(row.id), entityId)
      await recorder.recordDelete(tx, {
        dataset: DATASET,
        localId: String(row.id),
        baseCursor: 0
      })
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return removed
}
