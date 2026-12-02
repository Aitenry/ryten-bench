/**
 * `notes.images` applier.
 *
 * ## Content-addressed identity
 *
 * `images.id` is the md5 of the data URL, so the content itself is the key: two devices that add
 * the same picture already agree on the identity without any negotiation. The canonical payload is
 * the data URL itself, and the receiving applier recomputes its md5 to prove that the payload and
 * the entity id describe the same content.
 *
 * The data platform's portable identity columns are `uuid` (`data_entity_map.sync_id`,
 * `data_change.entity_id`), which a 32-character hex md5 cannot fill. The sync identity is
 * therefore the deterministic UUIDv5 of the md5 (`imageSyncIdFromImageId`) — *not* a random sync id:
 * the same image yields the same uuid on every device, so the mapping table dedupes images across
 * devices exactly like the md5 primary key does locally. The md5 stays the local key and the only
 * truth about content; the uuid is just its protocol encoding:
 *
 * ```
 * images.id                                      = md5(dataUrl)
 * data_entity_map(dataset = 'notes.images')       local_id = md5(dataUrl), sync_id = uuidv5(md5)
 * ```
 *
 * A second write of the same data URL therefore resolves to the same image row and the same
 * mapping, and the upsert is a no-op.
 *
 * ## Size and integrity limits
 *
 * A data URL is inlined in the payload, so an oversized image would bloat the outbox, the wire and
 * every backup chunk. Payloads above {@link MAX_IMAGE_DATA_URL_BYTES} are rejected with a clear
 * error instead of being stored. A payload whose md5 does not match the entity id is rejected too.
 *
 * ## Tombstones and foreign keys
 *
 * Deleting an image is only safe when nothing references it. `documents_content.image_id` and
 * `wiki.image_id` are foreign keys into `images`, and plugins may add their own referencing tables
 * (a music plugin's cover columns), so the applier:
 *
 * 1. counts the references found through the live `pg_constraint` catalog (so tables that do not
 *    exist in a pristine build are simply absent), then
 * 2. if none remain, deletes inside a savepoint. Any residual foreign-key rejection — a reference
 *    shape the catalog walk cannot see — rolls the delete back to the savepoint.
 *
 * In both blocked cases the image row and its mapping are kept (the local copy is still in use) and
 * the caller is told through {@link ImagesApplierOptions.onDeleteBlocked}. Keeping is deliberate: a
 * blocked tombstone must not abort the sync batch and must never remove a picture the UI still
 * displays.
 */
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'

const DATASET = 'notes.images' as const

/**
 * Maximum accepted data-URL size in bytes (8 MiB). The table stores base64 data URLs, so this is
 * roughly 6 MiB of binary image data; bigger payloads do not belong in an entity change.
 */
export const MAX_IMAGE_DATA_URL_BYTES = 8 * 1024 * 1024

/**
 * Namespace of the deterministic `notes.images` sync ids. Changing it re-keys every image entity,
 * so it is a wire-contract constant and must never be edited.
 */
const IMAGE_SYNC_ID_NAMESPACE = '9d3f6a52-1c4b-4e7d-8a90-f2b3c4d5e6a7'

/** `images.id`: md5 of the data URL, lowercase hex (mirrors `saveImageRow`). */
export function imageIdFromDataUrl(dataUrl: string): string {
  return createHash('md5').update(dataUrl, 'utf8').digest('hex')
}

/** Deterministic UUIDv5 of the md5, used as the portable entity id of the image. */
export function imageSyncIdFromImageId(imageId: string): string {
  const namespace = Buffer.from(IMAGE_SYNC_ID_NAMESPACE.replace(/-/g, ''), 'hex')
  const digest = createHash('sha1').update(namespace).update(imageId, 'utf8').digest()
  const bytes = Buffer.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x50 // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC 4122 variant
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * Validates a canonical image payload and proves it belongs to `entityId`.
 * Returns the md5 (the local `images.id`) on success; throws a descriptive error on any mismatch.
 */
export function parseImagePayload(entityId: string, payload: string): { imageId: string } {
  if (typeof payload !== 'string' || payload === '') {
    throw new Error('notes.images payload: the data URL must be a non-empty string')
  }
  const bytes = Buffer.byteLength(payload, 'utf8')
  if (bytes > MAX_IMAGE_DATA_URL_BYTES) {
    throw new Error(
      `notes.images payload is ${bytes} bytes, over the ${MAX_IMAGE_DATA_URL_BYTES}-byte (8 MiB) limit`
    )
  }
  const imageId = imageIdFromDataUrl(payload)
  if (imageSyncIdFromImageId(imageId) !== entityId) {
    throw new Error('notes.images payload: md5 of the data URL does not match the entity id')
  }
  return { imageId }
}

/** What an inbound tombstone could not delete; exposed so the composition root can log it. */
export interface ImageDeleteBlockedInfo {
  /** `images.id`, i.e. the md5 of the data URL. */
  readonly imageId: string
  /** Portable `notes.images` entity id (UUIDv5 of the md5). */
  readonly syncId: string
  /** Number of catalog-visible rows that still reference the image. */
  readonly references: number
}

export interface ImagesApplierOptions {
  /**
   * Called when a tombstone is skipped because the image is still referenced. The image row and its
   * mapping are kept. Defaults to doing nothing; production wiring should log the message.
   */
  readonly onDeleteBlocked?: (info: ImageDeleteBlockedInfo) => void
}

interface ImageReferenceRow {
  schema_name: string
  table_name: string
  column_name: string
}

export class ImagesApplier implements DatasetApplier {
  private readonly onDeleteBlocked: (info: ImageDeleteBlockedInfo) => void

  constructor(options: ImagesApplierOptions = {}) {
    this.onDeleteBlocked = options.onDeleteBlocked ?? (() => undefined)
  }

  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) throw new Error(`ImagesApplier received ${change.dataset}`)
    if (change.op === 'delete') {
      const imageId = await this.findImageId(tx, change.entityId)
      if (imageId !== null) await this.deleteImage(tx, imageId, change.entityId)
      return
    }
    const { imageId } = parseImagePayload(change.entityId, change.payload)
    // `ON CONFLICT DO UPDATE` repairs a tampered row with the same content address; it is
    // equivalent to a no-op when the stored data is already the payload.
    await tx.execute(sql`
      insert into images (id, data) values (${imageId}, ${change.payload})
      on conflict (id) do update set data = excluded.data
    `)
    // The deterministic sync id makes the mapping a content-addressed identity, not a generated one.
    await tx.execute(sql`
      insert into data_entity_map (dataset, local_id, sync_id)
      values (${DATASET}, ${imageId}, ${change.entityId})
      on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
    `)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`ImagesApplier received ${dataset}`)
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
      select sync_id, local_id from data_entity_map where dataset = ${DATASET}
    `)
    for (const row of mapped.rows as Array<{ sync_id: string; local_id: string }>) {
      if (present.has(row.sync_id)) continue
      // A still-referenced image is kept (and reported); its mapping deliberately survives.
      await this.deleteImage(tx, row.local_id, row.sync_id)
    }
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
  }

  private async findImageId(tx: PgliteTransaction, syncId: string): Promise<string | null> {
    const rows = await tx.execute(sql`
      select local_id from data_entity_map
      where dataset = ${DATASET} and sync_id = ${syncId}
      limit 1
    `)
    const row = (rows.rows as Array<{ local_id: string }>)[0]
    return row ? row.local_id : null
  }

  /**
   * Deletes the image only when no live foreign key references it. `onDeleteBlocked` fires for both
   * the "references found" and the "residual FK rejection" case; the mapping and the row stay.
   */
  private async deleteImage(tx: PgliteTransaction, imageId: string, syncId: string): Promise<void> {
    const references = await this.countReferences(tx, imageId)
    if (references > 0) {
      this.onDeleteBlocked({ imageId, syncId, references })
      return
    }
    let deleted = false
    // A savepoint keeps the outer sync transaction usable when an unseen foreign key rejects the
    // delete (plugins may add referencing tables after the catalog walk).
    try {
      await tx.transaction(async (savepoint) => {
        await savepoint.execute(sql`delete from images where id = ${imageId}`)
      })
      deleted = true
    } catch {
      deleted = false
    }
    if (!deleted) {
      this.onDeleteBlocked({ imageId, syncId, references: 0 })
      return
    }
    await tx.execute(sql`
      delete from data_entity_map where dataset = ${DATASET} and local_id = ${imageId}
    `)
  }

  /**
   * Counts rows that reference `imageId` through any single-column foreign key into `images`.
   *
   * The catalog (`pg_constraint`) is used instead of a fixed table list because referencing tables
   * are not always present: pristine builds have no music plugin, so its tables do not exist and a
   * hard-coded query would fail. The catalog only lists what this database actually has.
   */
  private async countReferences(tx: PgliteTransaction, imageId: string): Promise<number> {
    const constraints = await tx.execute(sql`
      select ns.nspname as schema_name, cls.relname as table_name, att.attname as column_name
      from pg_constraint con
      join pg_class cls on cls.oid = con.conrelid
      join pg_namespace ns on ns.oid = cls.relnamespace
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
      where con.contype = 'f'
        and con.confrelid = 'images'::regclass
        and array_length(con.conkey, 1) = 1
    `)
    let references = 0
    for (const reference of constraints.rows as unknown as ImageReferenceRow[]) {
      const table = sql`${sql.identifier(reference.schema_name)}.${sql.identifier(reference.table_name)}`
      const result = await tx.execute(sql`
        select count(*)::int as n
        from ${table}
        where ${sql.identifier(reference.column_name)} = ${imageId}
      `)
      references += (result.rows as Array<{ n: number }>)[0]?.n ?? 0
    }
    return references
  }
}
