import { eq } from 'drizzle-orm'
import { withOrm } from '../../orm'
import { images } from '../../schema'
import { saveImageRow } from './image-write'

async function saveImage(dataUrl: string | null): Promise<string | null> {
  if (!dataUrl) return null

  // The row write itself is shared with the document transaction (`document-transaction.ts`).
  return withOrm('saveImage', (db) => saveImageRow(db, dataUrl))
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
