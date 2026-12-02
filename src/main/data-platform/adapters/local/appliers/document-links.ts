/**
 * `notes.document-links` applier: the set of documents attached to knowledge-base directories.
 *
 * ## Identity
 *
 * A link is a **set member**, not an owned row: it has no natural identity in `directory_documents`
 * beyond the `(doc_id, directory_id)` unique pair, and adding the same document to the same
 * directory twice is one membership. The portable entity id is therefore the **deterministic UUIDv5
 * of the document's and the directory's portable ids**:
 *
 * ```
 * entity_id = uuidv5(namespace, "<document sync_id>:<directory sync_id>")
 * data_entity_map(dataset = 'notes.document-links', local_id = String(directory_documents.id),
 *                 sync_id  = entity_id)
 * ```
 *
 * Why derived instead of a generated `sync_id`: two devices that independently attach the same
 * document to the same directory must agree that this is the same set member. A random id would let
 * both devices create a "new" link, and a set-union merge could never tell they are duplicates. The
 * derivation also makes the tombstone self-describing — a delete change carries the entity id and
 * the pair is recomputable from it. The document and directory ids used by the derivation are the
 * `data_entity_map` identities of `notes.documents` and `notes.wikis`, never local serial keys.
 *
 * ## Payload
 *
 * ```
 * { "documentId": <notes.documents sync_id>, "directoryId": <notes.wikis directory sync_id>,
 *   "order": <integer, 0 by default> }
 * ```
 *
 * `order` is the per-directory display position (`directory_documents.sort_order`). It is a property
 * of the membership, so it travels with the member; for the `set-union` policy membership itself is
 * unioned and removals are explicit tombstones.
 *
 * ## Missing referenced entities (deferral)
 *
 * A link can be pulled before the document or the wiki/directory it references exists on this
 * device (datasets are pulled independently and pages are only dense globally). `directory_documents`
 * has foreign keys into both tables, so an eager insert would fail the whole pull transaction.
 * The applier therefore:
 *
 * 1. resolves both portable ids through `data_entity_map` **joined against the live rows** (a stale
 *    mapping whose row was deleted is not enough);
 * 2. when both exist, upserts the row on its `(doc_id, directory_id)` unique constraint (idempotent)
 *    and rewrites the mapping to the real local link row;
 * 3. when either is missing, stores a **pending** mapping row
 *    `local_id = 'pending:<documentId>:<directoryId>:<order>'` and writes nothing to
 *    `directory_documents`.
 *
 * The pending marker keeps the link's payload without a schema change (there is no "deferred" table)
 * and lets the referenced datasets trigger a replay: `DocumentsApplier` and `WikisApplier` call
 * {@link replayDeferredDocumentLinks} after they create their rows, which materialises every pending
 * link whose references now exist. A link whose references never arrive stays pending; the next
 * `notes.document-links` snapshot replaces/removes it, and the tombstones/backup paths treat a
 * pending mapping exactly like any other mapping (delete removes only the marker).
 *
 * Tradeoff: the deferral is best-effort w.r.t. the reference's arrival order. An incremental pull
 * that carries the link before its references relies on the reference appliers' replay hook (or, for
 * a full rebuild, on the snapshot). If the hook never runs (the references are already present on
 * another device but their changes are outside the current sync scope), the link stays pending until
 * the link dataset is rebuilt from a snapshot — it is never silently lost.
 *
 * ## Idempotency and snapshots
 *
 * `apply` is idempotent: a replayed upsert resolves to the same local row through the unique
 * constraint, and a replayed tombstone is a no-op once the row and its mapping are gone. `replace`
 * removes only mapped links that the snapshot no longer contains, keeps any link with a pending
 * local change (the snapshot predates it), and retries deferred links at the end so a snapshot that
 * lists the link before its references still converges.
 */
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import { isUuid } from '../../../domain/change.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'
import { WIKI_DIRECTORY_LOCAL_ID_PREFIX } from './wiki-identity.ts'

const DATASET = 'notes.document-links' as const

/**
 * Namespace of the deterministic `notes.document-links` entity ids. Changing it re-keys every link
 * entity, so it is a wire-contract constant and must never be edited.
 */
const DOCUMENT_LINK_SYNC_ID_NAMESPACE = '5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b8c'

/** Prefix of a `data_entity_map.local_id` that marks a link deferred until its references exist. */
export const PENDING_DOCUMENT_LINK_LOCAL_ID_PREFIX = 'pending:'

/** Canonical `notes.document-links` payload. */
export interface DocumentLinkPayload {
  /** Portable `notes.documents` identity of the linked document. */
  documentId: string
  /** Portable `notes.wikis` directory identity of the containing directory. */
  directoryId: string
  /** Display position inside the directory (`directory_documents.sort_order`). */
  order: number
}

/**
 * Deterministic UUIDv5 of the `(documentId, directoryId)` pair.
 *
 * The separator makes the key injective over the pair (UUIDs never contain `:`). The order is
 * meaningful: a link is directed ("this document is in this directory").
 */
export function documentLinkSyncId(documentSyncId: string, directorySyncId: string): string {
  const namespace = Buffer.from(DOCUMENT_LINK_SYNC_ID_NAMESPACE.replace(/-/g, ''), 'hex')
  const digest = createHash('sha1')
    .update(namespace)
    .update(`${documentSyncId}:${directorySyncId}`, 'utf8')
    .digest()
  const bytes = Buffer.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x50 // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC 4122 variant
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** `data_entity_map.local_id` of a link that is waiting for its document/directory to arrive. */
export function pendingDocumentLinkLocalId(payload: DocumentLinkPayload): string {
  return `${PENDING_DOCUMENT_LINK_LOCAL_ID_PREFIX}${payload.documentId}:${payload.directoryId}:${payload.order}`
}

/** Parses a pending marker; malformed markers (an old/corrupt mapping) yield `null`. */
function parsePendingDocumentLinkLocalId(localId: string): DocumentLinkPayload | null {
  if (!localId.startsWith(PENDING_DOCUMENT_LINK_LOCAL_ID_PREFIX)) return null
  const rest = localId.slice(PENDING_DOCUMENT_LINK_LOCAL_ID_PREFIX.length)
  const [documentId, directoryId, orderText] = rest.split(':')
  if (typeof documentId !== 'string' || !isUuid(documentId)) return null
  if (typeof directoryId !== 'string' || !isUuid(directoryId)) return null
  if (orderText === undefined) return null
  const order = Number(orderText)
  if (!Number.isInteger(order)) return null
  return { documentId, directoryId, order }
}

/**
 * Validates the canonical payload; malformed remote data is rejected, never half-written. `order`
 * is optional on the wire and defaults to 0, so a forward-compatible writer that omits it remains
 * compatible with this applier.
 */
export function parseDocumentLinkPayload(payload: string): DocumentLinkPayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('notes.document-links payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('notes.document-links payload must be an object')
  }
  const record = raw as Record<string, unknown>
  const documentId = record.documentId
  if (typeof documentId !== 'string' || !isUuid(documentId)) {
    throw new Error('notes.document-links payload: documentId must be a UUID')
  }
  const directoryId = record.directoryId
  if (typeof directoryId !== 'string' || !isUuid(directoryId)) {
    throw new Error('notes.document-links payload: directoryId must be a UUID')
  }
  const order = record.order ?? 0
  if (typeof order !== 'number' || !Number.isInteger(order)) {
    throw new Error('notes.document-links payload: order must be an integer')
  }
  return { documentId, directoryId, order }
}

/**
 * Writes the mapping of a link's portable id to its local key.
 *
 * Used by the write core and the backup exporter as well: the recorder's `syncIdFor()` would
 * generate a random id for an unmapped local key, so the deterministic mapping must exist before
 * recording (exactly like the content-addressed `notes.images` identity). Re-pointing an existing
 * mapping (a deferred marker becoming a real row) is a repair, not a new identity.
 */
export async function ensureDocumentLinkMapping(
  tx: PgliteTransaction,
  localId: string,
  syncId: string
): Promise<void> {
  const rows = await tx.execute(sql`
    select local_id from data_entity_map
    where dataset = ${DATASET} and sync_id = ${syncId}
    limit 1
  `)
  const current = (rows.rows as Array<{ local_id: string }>)[0]?.local_id
  if (current === localId) return
  // A deferred marker or a recreated local row points at this portable id under another local key.
  await tx.execute(sql`
    delete from data_entity_map
    where dataset = ${DATASET} and sync_id = ${syncId} and local_id <> ${localId}
  `)
  await tx.execute(sql`
    insert into data_entity_map (dataset, local_id, sync_id)
    values (${DATASET}, ${localId}, ${syncId})
    on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
  `)
}

async function findDocumentLinkLocalId(
  tx: PgliteTransaction,
  syncId: string
): Promise<string | null> {
  const rows = await tx.execute(sql`
    select local_id from data_entity_map
    where dataset = ${DATASET} and sync_id = ${syncId}
    limit 1
  `)
  return (rows.rows as Array<{ local_id: string }>)[0]?.local_id ?? null
}

async function removeDocumentLinkMapping(tx: PgliteTransaction, syncId: string): Promise<void> {
  await tx.execute(sql`
    delete from data_entity_map where dataset = ${DATASET} and sync_id = ${syncId}
  `)
}

/**
 * Resolves a portable document id to the local `documents.id` that currently exists. Joining the
 * domain table rejects a stale mapping whose row was deleted (the FK insert would fail otherwise).
 */
async function resolveDocumentLocalId(
  tx: PgliteTransaction,
  documentSyncId: string
): Promise<number | null> {
  const rows = await tx.execute(sql`
    select m.local_id
    from data_entity_map m
    join documents d on d.id::text = m.local_id
    where m.dataset = 'notes.documents' and m.sync_id = ${documentSyncId}
    limit 1
  `)
  const row = (rows.rows as Array<{ local_id: string }>)[0]
  return row ? Number(row.local_id) : null
}

/** Resolves a portable directory id to the local `wiki_directories.id` that currently exists. */
async function resolveDirectoryLocalId(
  tx: PgliteTransaction,
  directorySyncId: string
): Promise<number | null> {
  const rows = await tx.execute(sql`
    select m.local_id
    from data_entity_map m
    join wiki_directories d on ${WIKI_DIRECTORY_LOCAL_ID_PREFIX} || d.id::text = m.local_id
    where m.dataset = 'notes.wikis' and m.sync_id = ${directorySyncId}
    limit 1
  `)
  const row = (rows.rows as Array<{ local_id: string }>)[0]
  if (!row) return null
  const directoryId = Number(row.local_id.slice(WIKI_DIRECTORY_LOCAL_ID_PREFIX.length))
  return Number.isSafeInteger(directoryId) ? directoryId : null
}

/**
 * Inserts (or repositions) the link row when both references resolve.
 *
 * Returns `false` without writing anything when either reference is missing, so the caller can
 * defer instead of aborting the pull with a foreign-key failure.
 */
async function materializeDocumentLink(
  tx: PgliteTransaction,
  entityId: string,
  payload: DocumentLinkPayload
): Promise<boolean> {
  const documentId = await resolveDocumentLocalId(tx, payload.documentId)
  if (documentId === null) return false
  const directoryId = await resolveDirectoryLocalId(tx, payload.directoryId)
  if (directoryId === null) return false
  // The unique `(doc_id, directory_id)` constraint is the idempotency key of a set member: a replay
  // (or a reorder) updates the one row instead of inserting a duplicate.
  const inserted = await tx.execute(sql`
    insert into directory_documents (directory_id, doc_id, sort_order)
    values (${directoryId}, ${documentId}, ${payload.order})
    on conflict (doc_id, directory_id) do update set sort_order = excluded.sort_order
    returning id
  `)
  const row = (inserted.rows as Array<{ id: number }>)[0]
  if (!row) throw new Error('notes.document-links insert did not return an id')
  await ensureDocumentLinkMapping(tx, String(row.id), entityId)
  return true
}

/** Removes the link row (when it was materialised) and its identity mapping. */
async function deleteDocumentLink(tx: PgliteTransaction, syncId: string): Promise<void> {
  const localId = await findDocumentLinkLocalId(tx, syncId)
  if (localId === null) return
  if (!localId.startsWith(PENDING_DOCUMENT_LINK_LOCAL_ID_PREFIX) && /^\d+$/.test(localId)) {
    await tx.execute(sql`delete from directory_documents where id = ${Number(localId)}`)
  }
  await removeDocumentLinkMapping(tx, syncId)
}

/**
 * Retries every deferred link whose document and directory have since been created locally.
 *
 * Called by the document and wiki appliers inside their own transaction, so the link becomes visible
 * in the same commit that made its references exist. Malformed pending markers (a corrupt mapping)
 * are dropped: they can never be materialised and would otherwise be retried forever.
 */
export async function replayDeferredDocumentLinks(tx: PgliteTransaction): Promise<void> {
  const result = await tx.execute(sql`
    select local_id, sync_id from data_entity_map
    where dataset = ${DATASET} and local_id like ${`${PENDING_DOCUMENT_LINK_LOCAL_ID_PREFIX}%`}
  `)
  for (const row of result.rows as Array<{ local_id: string; sync_id: string }>) {
    const payload = parsePendingDocumentLinkLocalId(row.local_id)
    if (
      payload === null ||
      documentLinkSyncId(payload.documentId, payload.directoryId) !== row.sync_id
    ) {
      await removeDocumentLinkMapping(tx, row.sync_id)
      continue
    }
    // Still missing a reference: leave the marker for the next replay (or snapshot).
    await materializeDocumentLink(tx, row.sync_id, payload)
  }
}

export class DocumentLinksApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET)
      throw new Error(`DocumentLinksApplier received ${change.dataset}`)
    if (change.op === 'delete') {
      await deleteDocumentLink(tx, change.entityId)
      return
    }
    const payload = parseDocumentLinkPayload(change.payload)
    // The entity id is derived from the payload: a payload that does not hash to its id is either
    // corrupt or a different member, and applying it would corrupt the set identity.
    if (documentLinkSyncId(payload.documentId, payload.directoryId) !== change.entityId) {
      throw new Error('notes.document-links payload does not match the entity id')
    }
    if (await materializeDocumentLink(tx, change.entityId, payload)) return
    // Missing referenced entity: remember the member without writing a row the FK would reject.
    await ensureDocumentLinkMapping(tx, pendingDocumentLinkLocalId(payload), change.entityId)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`DocumentLinksApplier received ${dataset}`)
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
      await deleteDocumentLink(tx, row.sync_id)
    }
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
    // The snapshot may list links before the documents/wikis they reference; those appliers also
    // replay, but retrying here makes the links dataset self-healing when applied last.
    await replayDeferredDocumentLinks(tx)
  }
}
