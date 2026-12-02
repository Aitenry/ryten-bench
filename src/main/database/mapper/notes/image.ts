import { eq } from 'drizzle-orm'
import { changeRecorder, recordingEnabled } from '../../../data-platform/live.ts'
import { withOrm } from '../../orm'
import { images } from '../../schema'
import { saveImageTx } from './image-transaction'

/**
 * Saves the data URL as an `images` row and records its `notes.images` outbox row in one
 * transaction (`image-transaction.ts` owns the content-addressed identity rules).
 */
async function saveImage(dataUrl: string | null): Promise<string | null> {
  if (!dataUrl) return null
  return withOrm('saveImage', (db) =>
    saveImageTx(db, changeRecorder, dataUrl, { record: recordingEnabled })
  )
}

async function getImageData(id: string): Promise<string | null> {
  return withOrm('getImageData', async (db) => {
    const rows = await db
      .select({ data: images.data })
      .from(images)
      .where(eq(images.id, id))
      .limit(1)
    return rows[0]?.data ?? null
  })
}

export { saveImage, getImageData }
