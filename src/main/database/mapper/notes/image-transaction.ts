/**
 * Transactional write core for `images` rows.
 *
 * Every local write that creates an image row (a folder cover, a document cover or a direct
 * `saveImage` call) commits the row **and** its `notes.images` outbox row in one transaction, so a
 * crash can never persist one without the other.
 *
 * Kept separate from `image.ts` so it can be exercised by the plain Node test runner against an
 * in-memory PGlite database (this module imports no Electron / app-global ORM). `image.ts` supplies
 * the app ORM, the process-wide change recorder and the edition-gated `record` option.
 *
 * ## Identity (content-addressed, never random)
 *
 * `images.id` is the md5 of the data URL (see `image-write.ts`), so the same picture already has the
 * same local key on every device. The portable `entity_id` is therefore the **deterministic UUIDv5**
 * of that md5 (`imageSyncIdFromImageId`), not a random id: a generated id would make the same picture
 * two different entities when two devices save it independently. The recorder's `syncIdFor()` would
 * generate a random uuid for an unmapped local key, so the content-addressed mapping is written to
 * `data_entity_map` first and the recorder then reuses it. This mirrors what `dataset-exporter.ts`
 * does for a backup.
 *
 * ## Payload and deletions
 *
 * The canonical payload is the raw data URL, not JSON (see `appliers/images.ts`), so recording uses
 * `recordUpsertPayload()` instead of the canonical-JSON upsert.
 *
 * Deleting an image is only safe when nothing references it: `documents_content.image_id` and
 * `library_folders.image_id` are foreign keys, and plugins may add their own referencing tables. The delete is
 * attempted inside a savepoint (like `ImagesApplier`) and a foreign-key rejection keeps the row —
 * exactly the applier's "referenced images are never deleted" rule. A tombstone is recorded **only**
 * when the row was actually removed; a referenced or already-missing image records nothing.
 */
import { sql } from 'drizzle-orm'
import type { Orm } from '../../orm'
import type {
  ChangeRecorder,
  RecorderTransaction
} from '../../../data-platform/app/change-recorder.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import { imageSyncIdFromImageId } from '../../../data-platform/adapters/local/appliers/images.ts'
import { saveImageRow } from './image-write.ts'

const DATASET = 'notes.images' as const

/** Edition gate shared by every write core: `record: false` is what a pristine build passes. */
export interface ImageWriteOptions {
  record?: boolean
}

/** Outcome of a local image delete; only `deleted` is recorded as a tombstone. */
export type ImageDeleteOutcome = 'deleted' | 'referenced' | 'missing'

/**
 * Writes the content-addressed identity mapping of an image.
 *
 * The uuid is derived from the md5, so this is idempotent. `ON CONFLICT ... DO UPDATE` repairs a
 * mapping that a previous (random-id) implementation or a backup import may have written with a
 * different sync id, matching `ImagesApplier`/`PgliteDatasetExporter`.
 */
async function ensureImageMapping(tx: RecorderTransaction, imageId: string): Promise<void> {
  const syncId = imageSyncIdFromImageId(imageId)
  await tx.execute(sql`
    insert into data_entity_map (dataset, local_id, sync_id)
    values (${DATASET}, ${imageId}, ${syncId})
    on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
  `)
}

/**
 * Inserts the image row (deduplicated by md5) in the **caller's** transaction and records the
 * canonical upsert right after it. Returns the md5 image id, or `null` for "no image".
 *
 * Used by the other notes write cores (`library-transaction.ts`, `document-transaction.ts`) so an
 * image that a cover references is part of that entity's transaction too.
 */
export async function saveImageInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  dataUrl: string | null,
  options: ImageWriteOptions = {}
): Promise<string | null> {
  if (!dataUrl) return null
  const imageId = await saveImageRow(tx, dataUrl)
  if (imageId === null) return null
  if (options.record !== false) {
    // The identity mapping must exist before the recorder resolves it, otherwise `syncIdFor()`
    // would generate a random uuid for a content-addressed entity.
    await ensureImageMapping(tx, imageId)
    await recorder.recordUpsertPayload(tx, {
      dataset: DATASET,
      localId: imageId,
      payload: dataUrl,
      baseCursor: 0
    })
  }
  return imageId
}

/**
 * Saves an image in its own transaction, recording the `notes.images` upsert in that same
 * transaction. `options.record` defaults to `true`; the mapper passes `recordingEnabled`.
 */
export async function saveImageTx(
  db: Orm,
  recorder: ChangeRecorder,
  dataUrl: string | null,
  options: ImageWriteOptions = {}
): Promise<string | null> {
  let recorded = false
  const imageId = await db.transaction(async (tx) => {
    const id = await saveImageInTransaction(tx, recorder, dataUrl, options)
    recorded = id !== null && options.record !== false
    return id
  })
  // Notify only after the commit: a rolled-back write must not request a push.
  if (recorded) notifyLocalChange()
  return imageId
}

/**
 * Deletes the image row in the **caller's** transaction when no live foreign key references it.
 *
 * A foreign-key rejection rolls the delete back to a savepoint and reports `referenced`; the row and
 * its identity mapping are kept, exactly like the inbound applier. Only a real removal records the
 * tombstone, so a still-displayed picture is never deleted remotely.
 */
export async function deleteImageInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  imageId: string,
  options: ImageWriteOptions = {}
): Promise<ImageDeleteOutcome> {
  let deleted = false
  try {
    await tx.transaction(async (savepoint) => {
      const result = await savepoint.execute(sql`
        delete from images where id = ${imageId} returning id
      `)
      deleted = result.rows.length > 0
    })
  } catch {
    // A live foreign key still references the image (document body, folder cover or a plugin table).
    return 'referenced'
  }
  if (!deleted) return 'missing'
  if (options.record !== false) {
    // The tombstone needs the deterministic portable id; repair/create the mapping after the delete.
    await ensureImageMapping(tx, imageId)
    await recorder.recordDelete(tx, { dataset: DATASET, localId: imageId, baseCursor: 0 })
  }
  return 'deleted'
}

/**
 * Deletes an image in its own transaction, recording the tombstone in that same transaction only
 * when the row was actually removed.
 */
export async function deleteImageTx(
  db: Orm,
  recorder: ChangeRecorder,
  imageId: string,
  options: ImageWriteOptions = {}
): Promise<ImageDeleteOutcome> {
  let recorded = false
  const outcome = await db.transaction(async (tx) => {
    const result = await deleteImageInTransaction(tx, recorder, imageId, options)
    recorded = result === 'deleted' && options.record !== false
    return result
  })
  if (recorded) notifyLocalChange()
  return outcome
}
