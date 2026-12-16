import { createHash } from 'node:crypto'
import { nativeImage } from 'electron'
import type { LibrarySnapshot } from '../../database/mapper/notes/library'

const MAX_EDGE = 480
const MAX_CACHE_ENTRIES = 300
const cache = new Map<string, string | null>()

/**
 * Bound cover payloads returned by `notes:library-snapshot` for cards/folder previews.
 * Original images stay untouched in the database and are only loaded in full by the document
 * editor; library cards receive a cached thumbnail whose longest edge is at most 480px.
 */
export function toCoverThumbnail(dataUrl: string | null | undefined): string | null {
  if (!dataUrl) return null
  if (!dataUrl.startsWith('data:image/')) return dataUrl
  const key = createHash('sha1').update(dataUrl).digest('hex')
  if (cache.has(key)) return cache.get(key) ?? null
  let result = dataUrl
  try {
    const image = nativeImage.createFromDataURL(dataUrl)
    if (!image.isEmpty()) {
      const { width, height } = image.getSize()
      if (Math.max(width, height) > MAX_EDGE) {
        const resized =
          width >= height
            ? image.resize({ width: MAX_EDGE, quality: 'good' })
            : image.resize({ height: MAX_EDGE, quality: 'good' })
        const jpeg = resized.toJPEG(82)
        if (jpeg.length > 0) {
          result = `data:image/jpeg;base64,${jpeg.toString('base64')}`
        }
      }
    }
  } catch {
    // Non-Electron test environment or an unsupported image format: keep the original data URL.
    result = dataUrl
  }
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, result)
  return result
}

export function shrinkLibrarySnapshot(snapshot: LibrarySnapshot): LibrarySnapshot {
  return {
    ...snapshot,
    folders: snapshot.folders.map((folder) => ({
      ...folder,
      image: toCoverThumbnail(folder.image)
    })),
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      cover: toCoverThumbnail(entry.cover)
    }))
  }
}
