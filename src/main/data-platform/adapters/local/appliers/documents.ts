/**
 * `notes.documents` applier.
 *
 * One remote entity spans two local tables: the `documents` row (the LWW metadata) and its 1:1
 * `documents_content` row (the large Markdown body). The historical serial key stays local; the
 * portable identity lives in `data_entity_map`, exactly like `notes.todos`. Replays are idempotent
 * because the content row is upserted on its unique `doc_id`, and a snapshot only removes mapped
 * documents that the snapshot no longer contains and that have no unsent local change.
 *
 * The document tables are written through SQL instead of the drizzle table objects because
 * `notes/document.ts` imports its sibling schema modules without file extensions, which the plain
 * Node test runner (`node --no-warnings`) cannot resolve. The column names and defaults below match
 * `src/main/database/schema/notes/document.ts`:
 * - `documents.title` is NOT NULL, so a payload without a non-empty title is rejected.
 * - `documents.tags` is TEXT while the canonical payload carries `string[]`; the applier stores
 *   the JSON array string (or NULL for an empty list), matching what the notes UI writes.
 * - `documents_content.doc_id` is NOT NULL and UNIQUE, so the content row is created together with
 *   the document and updated through `ON CONFLICT (doc_id)`.
 * - The schema has no `properties` column today, so the optional payload bag is validated for
 *   forward compatibility and not persisted until a migration adds storage for it.
 */
import { sql } from 'drizzle-orm'
import { data_entity_map } from '../../../../database/schema/data-platform.ts'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'
import { replayDeferredDocumentLinks } from './document-links.ts'

export interface DocumentPayload {
  title: string
  summary: string | null
  tags: string[]
  content: string
  /**
   * Optional forward-compatible metadata bag. The current `documents` schema has no column for it,
   * so it is validated on receipt and otherwise ignored; storing it later needs only a schema
   * change, not a payload version bump.
   */
  properties: Record<string, unknown> | null
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new Error(`notes.documents payload: ${field} must be a string`)
  }
  return value
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`notes.documents payload: ${field} must be an array of strings`)
  }
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new Error(`notes.documents payload: ${field} must be an array of strings`)
    }
  }
  return value as string[]
}

function optionalProperties(value: unknown): Record<string, unknown> | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('notes.documents payload: properties must be an object or null')
  }
  return value as Record<string, unknown>
}

/** Validates the canonical payload; malformed remote data is rejected, never half-written. */
export function parseDocumentPayload(payload: string): DocumentPayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('notes.documents payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('notes.documents payload must be an object')
  }
  const record = raw as Record<string, unknown>
  if (typeof record.title !== 'string' || record.title.trim() === '') {
    throw new Error('notes.documents payload: title is required and must be a non-empty string')
  }
  if (typeof record.content !== 'string') {
    throw new Error('notes.documents payload: content must be a string')
  }
  return {
    title: record.title,
    summary: optionalString(record.summary, 'summary'),
    tags: stringArray(record.tags, 'tags'),
    content: record.content,
    properties: optionalProperties(record.properties)
  }
}

const DATASET = 'notes.documents' as const

export class DocumentsApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) throw new Error(`DocumentsApplier received ${change.dataset}`)
    const localId = await this.findLocalId(tx, change.entityId)
    if (change.op === 'delete') {
      if (localId !== null) await this.deleteDocument(tx, localId)
      return
    }
    const payload = parseDocumentPayload(change.payload)
    // `documents.tags` is TEXT: an empty tag list is stored as NULL, like the notes UI writes it.
    const tags = payload.tags.length > 0 ? JSON.stringify(payload.tags) : null
    if (localId !== null) {
      await tx.execute(sql`
        update documents
        set title = ${payload.title}, summary = ${payload.summary}, tags = ${tags},
            updated_at = now()
        where id = ${localId}
      `)
      await this.upsertContent(tx, localId, payload.content)
      // A `notes.document-links` change may have arrived before this document; retry the deferred
      // links now that the document exists, in the same transaction that created it.
      await replayDeferredDocumentLinks(tx)
      return
    }
    const inserted = await tx.execute(sql`
      insert into documents (title, summary, tags)
      values (${payload.title}, ${payload.summary}, ${tags})
      returning id
    `)
    const row = (inserted.rows as Array<{ id: number }>)[0]
    if (!row) throw new Error('notes.documents insert did not return an id')
    await this.upsertContent(tx, row.id, payload.content)
    await tx
      .insert(data_entity_map)
      .values({ dataset: DATASET, local_id: String(row.id), sync_id: change.entityId })
      .onConflictDoNothing()
    await replayDeferredDocumentLinks(tx)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`DocumentsApplier received ${dataset}`)
    const present = new Set(entities.map((entity) => entity.entityId))
    // Never delete an entity that still has an unsent local change: the snapshot predates it.
    const pending = await tx.execute(sql`
      select entity_id from data_change
      where dataset = ${DATASET} and state in ('pending', 'inflight')
    `)
    for (const row of pending.rows as Array<{ entity_id: string }>) {
      present.add(row.entity_id)
    }
    const mapped = await tx
      .select({ syncId: data_entity_map.sync_id, localId: data_entity_map.local_id })
      .from(data_entity_map)
      .where(sql`${data_entity_map.dataset} = ${DATASET}`)
    for (const row of mapped) {
      if (present.has(row.syncId)) continue
      await this.deleteDocument(tx, Number(row.localId))
    }
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
  }

  private async upsertContent(
    tx: PgliteTransaction,
    docId: number,
    content: string
  ): Promise<void> {
    await tx.execute(sql`
      insert into documents_content (doc_id, content)
      values (${docId}, ${content})
      on conflict (doc_id) do update
      set content = excluded.content, updated_at = now()
    `)
  }

  /** Removes the body, the document row and its identity mapping (tombstone and snapshot path). */
  private async deleteDocument(tx: PgliteTransaction, localId: number): Promise<void> {
    await tx.execute(sql`delete from documents_content where doc_id = ${localId}`)
    await tx.execute(sql`delete from documents where id = ${localId}`)
    await tx
      .delete(data_entity_map)
      .where(
        sql`${data_entity_map.dataset} = ${DATASET} and ${data_entity_map.local_id} = ${String(localId)}`
      )
  }

  private async findLocalId(tx: PgliteTransaction, syncId: string): Promise<number | null> {
    const rows = await tx
      .select({ localId: data_entity_map.local_id })
      .from(data_entity_map)
      .where(
        sql`${data_entity_map.dataset} = ${DATASET} and ${data_entity_map.sync_id} = ${syncId}`
      )
      .limit(1)
    const row = rows[0]
    return row ? Number(row.localId) : null
  }
}
