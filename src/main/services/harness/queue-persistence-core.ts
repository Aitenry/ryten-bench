/**
 * Pure serialization for the interjection queue (no Electron / filesystem access).
 *
 * Kept separate from `queue-persistence.ts` so the format and its size guards can be covered by the
 * Node regression suite without an Electron runtime.
 *
 * Why the queue is persisted at all (production incident 2026-12-13): a stalled turn left the main
 * process believing it was still generating; a message the user then wrote was enqueued and the app
 * had to be restarted, which destroyed the in-memory queue. The queue file makes that message
 * survive and reappear in the queue after the restart.
 */
import type { QueuedMessage } from './queue-store'

/** Current on-disk format version (bump when the shape changes incompatibly). */
export const QUEUE_FILE_VERSION = 1

/**
 * Upper bound for the serialized file. Queue entries are small except for pasted images, which are
 * data URLs: above this size images are dropped first, then the oldest entries (never silently — the
 * caller logs what was omitted).
 */
export const MAX_QUEUE_FILE_BYTES = 8 * 1024 * 1024

/** Per-message text cap: a single pathological paste must not make the whole queue unsavable. */
export const MAX_QUEUE_TEXT_CHARS = 200_000

export interface PersistedQueueItem {
  id?: string
  topicId: number
  text: string
  createdAt: number
  images?: string[]
  documents?: Array<{ fileName: string; filePath: string }>
}

export interface PersistedQueueFile {
  version: typeof QUEUE_FILE_VERSION
  savedAt: number
  items: PersistedQueueItem[]
}

export interface SerializedQueue {
  text: string
  /** Entries stored (may be fewer than the input when the size cap had to drop old ones) */
  kept: number
  /** Entries omitted because the file was still too large after dropping images */
  dropped: number
  /** Whether image data URLs were dropped to fit */
  droppedImages: boolean
}

function toItem(item: QueuedMessage): PersistedQueueItem {
  const text =
    item.text.length > MAX_QUEUE_TEXT_CHARS
      ? `${item.text.slice(0, MAX_QUEUE_TEXT_CHARS)}\n…(truncated when saved)`
      : item.text
  return {
    id: item.id,
    topicId: item.topicId,
    text,
    createdAt: item.createdAt,
    images: item.images?.length ? item.images : undefined,
    documents: item.documents?.length ? item.documents : undefined
  }
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/**
 * Serialize the queue, enforcing {@link MAX_QUEUE_FILE_BYTES}.
 *
 * Degradation order: drop image payloads → drop the oldest entries (keeping the newest, because a
 * newer instruction is more likely to still be relevant). Returns `null` when even one entry cannot
 * fit (the caller keeps the previous file instead of writing a useless one).
 */
export function serializeQueueFile(
  items: readonly QueuedMessage[],
  savedAt: number = Date.now()
): SerializedQueue | null {
  if (items.length === 0) {
    const empty: PersistedQueueFile = { version: QUEUE_FILE_VERSION, savedAt, items: [] }
    return { text: JSON.stringify(empty), kept: 0, dropped: 0, droppedImages: false }
  }
  const persisted = items.map(toItem)
  const encode = (entries: PersistedQueueItem[]): string =>
    JSON.stringify({ version: QUEUE_FILE_VERSION, savedAt, items: entries })

  let text = encode(persisted)
  if (byteLength(text) <= MAX_QUEUE_FILE_BYTES) {
    return { text, kept: persisted.length, dropped: 0, droppedImages: false }
  }

  const withoutImages = persisted.map((item) => ({ ...item, images: undefined }))
  text = encode(withoutImages)
  if (byteLength(text) <= MAX_QUEUE_FILE_BYTES) {
    return { text, kept: withoutImages.length, dropped: 0, droppedImages: true }
  }

  // Still too large: drop the oldest entries until the file fits.
  let kept = withoutImages.slice()
  let dropped = 0
  while (kept.length > 1) {
    kept = kept.slice(1)
    dropped += 1
    text = encode(kept)
    if (byteLength(text) <= MAX_QUEUE_FILE_BYTES) {
      return { text, kept: kept.length, dropped, droppedImages: true }
    }
  }
  text = encode(kept)
  if (byteLength(text) <= MAX_QUEUE_FILE_BYTES) {
    return { text, kept: kept.length, dropped, droppedImages: true }
  }
  return null
}

/** Parse the queue file; anything malformed yields an empty list (the caller quarantines the file). */
export function parseQueueFile(raw: string): PersistedQueueItem[] {
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedQueueFile> | null
    if (!parsed || parsed.version !== QUEUE_FILE_VERSION || !Array.isArray(parsed.items)) return []
    const items: PersistedQueueItem[] = []
    for (const item of parsed.items) {
      if (!item || typeof item !== 'object') continue
      const candidate = item as PersistedQueueItem
      if (!Number.isInteger(candidate.topicId) || candidate.topicId <= 0) continue
      if (typeof candidate.text !== 'string' || !candidate.text.trim()) continue
      items.push({
        id: typeof candidate.id === 'string' ? candidate.id : undefined,
        topicId: candidate.topicId,
        text: candidate.text,
        createdAt: Number.isFinite(candidate.createdAt) ? candidate.createdAt : Date.now(),
        images: Array.isArray(candidate.images)
          ? candidate.images.filter((image): image is string => typeof image === 'string')
          : undefined,
        documents: Array.isArray(candidate.documents)
          ? candidate.documents.filter(
              (doc): doc is { fileName: string; filePath: string } =>
                Boolean(doc) && typeof doc.fileName === 'string' && typeof doc.filePath === 'string'
            )
          : undefined
      })
    }
    return items
  } catch {
    return []
  }
}
