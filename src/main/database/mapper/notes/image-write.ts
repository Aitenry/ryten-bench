/**
 * Pure image row write, shared by the notes transaction cores through `image-transaction.ts`
 * (the app-wide ORM `image.ts` and the library/document transactions all save covers/images there).
 *
 * This module intentionally imports neither Electron nor the mapper ORM singleton: the caller passes
 * its transaction handle in, so the image row commits or rolls back together with the entity that
 * references it. `image-transaction.ts` adds the outbox recording on top of this insert.
 */
import * as crypto from 'node:crypto'
import { images } from '../../schema/common.ts'
import type { Orm } from '../../orm'

/** Minimal handle needed to insert a row; satisfied by both the ORM and a drizzle transaction. */
export type ImageInsertHandle = Pick<Orm, 'insert'>

/**
 * Inserts the image data URL (deduplicated by md5), returning the image id. `null` input stays
 * `null` so callers can store "no image" without a NULL hash.
 */
export async function saveImageRow(
  db: ImageInsertHandle,
  dataUrl: string | null
): Promise<string | null> {
  if (!dataUrl) return null
  const id = crypto.createHash('md5').update(dataUrl).digest('hex')
  await db.insert(images).values({ id, data: dataUrl }).onConflictDoNothing()
  return id
}
