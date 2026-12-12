import { createHash } from 'node:crypto'
import logger from 'electron-log'
import { activity, type ActivityHandle } from '../activity/index.ts'
import { tryResolveEmbeddingConfig } from '../embedding/config'
import { requestEmbeddings } from '../embedding/http'
import {
  clearDocumentIndex,
  deleteDocumentIndex,
  getCachedEmbeddings,
  listStaleDocumentIds,
  listStoredChunks,
  markDocumentIndexFailed,
  markDocumentIndexSkipped,
  putEmbeddingCache,
  replaceDocumentIndex,
  type ChunkWrite
} from '../database/mapper/notes/embedding'
import { getDocumentsByIds } from '../database/mapper/notes/search'
import {
  chunkEmbeddingText,
  chunkMarkdown,
  estimateTokens,
  meanVector,
  normalizeVector,
  type MarkdownChunk
} from './text-search'
import { invalidateVectorCache, removeCachedVector, upsertCachedVector } from './vector-cache'

const AUTO_INDEX_DELAY_MS = 2_000
const STARTUP_BACKFILL_DELAY_MS = 15_000
const STARTUP_BACKFILL_LIMIT = 40
/** Reconciliation catches documents changed by sync/appliers, which bypass the mapper hooks. */
const RECONCILE_INTERVAL_MS = 5 * 60_000

const timers = new Map<number, ReturnType<typeof setTimeout>>()
const pending = new Set<number>()
let draining = false
let stopped = false
let reconciling = false
let startupTimer: ReturnType<typeof setTimeout> | null = null
let reconcileTimer: ReturnType<typeof setInterval> | null = null
let lastError: string | null = null
let lastRunAt: string | null = null

/** Shell activity feed entry for the workspace indexer (one item while any work is queued). */
let indexActivity: ActivityHandle | null = null
/** Progress of the current backfill batch; `null` when no backfill is running. */
let backfill: { done: number; total: number } | null = null

/**
 * Mirrors the indexer queue into the activity feed.
 *
 * The item exists only while there is real work (debounced writes, the drain loop, or a backfill
 * batch); the stat switches from "N queued" to "step x/y" during a backfill and the bar only appears
 * when a total is known.
 */
function syncIndexActivity(): void {
  const queued = pending.size + timers.size
  const backfilling = backfill !== null && backfill.done < backfill.total
  if (queued === 0 && !draining && !backfilling) {
    indexActivity?.done()
    indexActivity = null
    return
  }
  if (!indexActivity) {
    indexActivity = activity.begin({
      id: 'workspace:index',
      kind: 'workspace',
      titleKey: 'shell.activity.workspace.title',
      target: { kind: 'workspace' }
    })
  }
  indexActivity.update({
    stat: backfill
      ? {
          key: 'shell.activity.stat.step',
          params: { current: backfill.done, total: backfill.total }
        }
      : { key: 'shell.activity.stat.queue', params: { count: queued } },
    ...(backfill
      ? { progress: { current: backfill.done, total: backfill.total } }
      : { progress: null })
  })
}

function hashText(text: string): string {
  return createHash('md5').update(text).digest('hex')
}

/** Human-readable tag text for the document-level embedding (tags are stored as a JSON array). */
function tagsForEmbedding(raw: string | null): string {
  if (!raw) return ''
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map((tag) => String(tag)).join(' ')
  } catch {
    // Legacy comma/space separated tags are used as-is.
  }
  return raw
}

function vectorToArray(vector: ArrayLike<number>): number[] {
  const normalized = normalizeVector(vector)
  return Array.from(normalized)
}

/** Runtime counters for the settings page (combined with DB counters by the IPC layer). */
export function getIndexRuntimeStatus(): {
  queueLength: number
  running: boolean
  lastError: string | null
  lastRunAt: string | null
} {
  return {
    queueLength: pending.size + timers.size,
    running: draining,
    lastError,
    lastRunAt
  }
}

/**
 * Index one document now.
 *
 * Reuses unchanged chunks by `(chunkIndex, contentHash, model)` and pulls vectors from the
 * content-addressed cache, so an unchanged document performs zero provider calls. A provider error
 * marks the row failed and keeps the previous index intact.
 */
export async function indexDocument(docId: number): Promise<void> {
  const [doc] = await getDocumentsByIds([docId])
  if (!doc) {
    await deleteDocumentIndex(docId)
    removeCachedVector(docId)
    return
  }

  const content = doc.content ?? ''
  // The index covers title/summary too (title-only documents are valid), so the state hash must
  // include them; otherwise renaming a document would never invalidate its index row.
  const contentHash = hashText([doc.title, doc.summary ?? '', content].join('\u0001'))
  const config = await tryResolveEmbeddingConfig()
  if (!config) {
    // Do not persist a "skipped" row for a missing model: once the user configures one, a row-less
    // document is picked up by the stale query. (An empty body still gets a skipped row, but its
    // hash changes when content is added.)
    await deleteDocumentIndex(docId)
    removeCachedVector(docId)
    return
  }

  let chunks = chunkMarkdown(content)
  if (chunks.length === 0) {
    // Title-only / summary-only documents still need a semantic anchor; otherwise they would be
    // invisible to semantic recall even though their title is often the best description.
    const fallback = [doc.title, doc.summary].filter((part) => Boolean(part?.trim())).join('\n\n')
    if (!fallback.trim()) {
      await markDocumentIndexSkipped({ docId, contentHash, reason: 'Document body is empty' })
      removeCachedVector(docId)
      return
    }
    chunks = [
      {
        index: 0,
        heading: doc.title,
        headingPath: [doc.title],
        content: fallback,
        tokenCount: estimateTokens(fallback)
      }
    ]
  }

  try {
    const stored = await listStoredChunks(docId)
    const reusableByHash = new Map(
      stored
        .filter((chunk) => chunk.embeddingModel === config.modelKey && chunk.embedding != null)
        .map((chunk) => [chunk.contentHash, chunk.embedding as number[]])
    )

    const plans: Array<{
      chunk: MarkdownChunk
      contentHash: string
      embedding: number[] | null
    }> = chunks.map((chunk) => {
      const text = chunkEmbeddingText(chunk)
      return { chunk, contentHash: hashText(text), embedding: null }
    })

    const missingHashes = new Set<string>()
    for (const plan of plans) {
      const reusable = reusableByHash.get(plan.contentHash)
      if (reusable) {
        plan.embedding = reusable
      } else {
        missingHashes.add(plan.contentHash)
      }
    }

    if (missingHashes.size > 0) {
      const cached = await getCachedEmbeddings(config.modelKey, [...missingHashes])
      for (const plan of plans) {
        if (plan.embedding) continue
        const vector = cached.get(plan.contentHash)
        if (vector) plan.embedding = vector
      }

      const stillMissing = new Map<string, string>()
      for (const plan of plans) {
        if (!plan.embedding && !cached.has(plan.contentHash)) {
          stillMissing.set(plan.contentHash, chunkEmbeddingText(plan.chunk))
        }
      }

      if (stillMissing.size > 0) {
        const entries = [...stillMissing.entries()]
        const cacheWrites: Array<{
          contentHash: string
          modelKey: string
          dim: number
          embedding: number[]
        }> = []
        for (let i = 0; i < entries.length; i += config.maxBatchSize) {
          const batch = entries.slice(i, i + config.maxBatchSize)
          const vectors = await requestEmbeddings(
            config,
            batch.map((entry) => entry[1])
          )
          for (let j = 0; j < batch.length; j++) {
            const vector = vectorToArray(vectors[j])
            cacheWrites.push({
              contentHash: batch[j][0],
              modelKey: config.modelKey,
              dim: vector.length,
              embedding: vector
            })
            const plan = plans.find((entry) => entry.contentHash === batch[j][0])
            if (plan) plan.embedding = vector
          }
        }
        await putEmbeddingCache(cacheWrites)
      }
    }

    const chunkWrites: ChunkWrite[] = plans.map((plan) => ({
      chunkIndex: plan.chunk.index,
      heading: plan.chunk.heading,
      content: plan.chunk.content,
      contentHash: plan.contentHash,
      tokenCount: plan.chunk.tokenCount,
      embedding: plan.embedding,
      embeddingModel: plan.embedding ? config.modelKey : null,
      embeddedAt: plan.embedding ? new Date().toISOString() : null
    }))

    const vectors = chunkWrites
      .map((chunk) => chunk.embedding)
      .filter((embedding): embedding is number[] => embedding != null)
    const weights = chunkWrites
      .filter((chunk) => chunk.embedding != null)
      .map((chunk) => Math.max(1, chunk.tokenCount))
    const chunkVector = vectors.length > 0 ? vectorToArray(meanVector(vectors, weights)) : null

    // A document vector built only from body chunks cannot recall a document whose title or summary
    // uses words absent from the body. Blend in a metadata embedding (title/tags/summary) so
    // "the release plan" can find "Q4 release plan" even when the body never repeats the title.
    const metaText = [doc.title, tagsForEmbedding(doc.tags), doc.summary]
      .filter((part): part is string => Boolean(part?.trim()))
      .join('\n')
      .slice(0, 4_000)
    let metaVector: number[] | null = null
    if (metaText.trim()) {
      try {
        const metaHash = hashText(metaText)
        const metaCached = await getCachedEmbeddings(config.modelKey, [metaHash])
        metaVector = metaCached.get(metaHash) ?? null
        if (!metaVector) {
          const [vector] = await requestEmbeddings(config, [metaText])
          metaVector = vectorToArray(vector)
          await putEmbeddingCache([
            {
              contentHash: metaHash,
              modelKey: config.modelKey,
              dim: metaVector.length,
              embedding: metaVector
            }
          ])
        }
      } catch (error) {
        // A metadata-only failure must not throw away successfully embedded body chunks.
        logger.warn(`[embedding-index] Metadata embedding failed for document ${docId}:`, error)
        metaVector = null
      }
    }
    const docVector =
      chunkVector && metaVector
        ? vectorToArray(meanVector([chunkVector, metaVector], [0.7, 0.3]))
        : (chunkVector ?? metaVector)

    await replaceDocumentIndex({
      docId,
      contentHash,
      embeddingModel: docVector ? config.modelKey : null,
      embedding: docVector,
      dim: docVector?.length ?? 0,
      chunks: chunkWrites,
      status: 'indexed'
    })
    if (docVector) upsertCachedVector(docId, docVector)
    else removeCachedVector(docId)
    lastRunAt = new Date().toISOString()
    lastError = null
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    lastError = message
    logger.warn(`[embedding-index] Failed to index document ${docId}:`, error)
    await markDocumentIndexFailed({ docId, contentHash, error: message }).catch((stateError) => {
      logger.warn('[embedding-index] Failed to persist index failure state:', stateError)
    })
  }
}

async function drain(): Promise<void> {
  if (draining) return
  draining = true
  syncIndexActivity()
  try {
    while (pending.size > 0) {
      const next = pending.values().next().value
      if (next === undefined) break
      pending.delete(next)
      await indexDocument(next)
      syncIndexActivity()
    }
  } finally {
    draining = false
    syncIndexActivity()
  }
}

/** Debounced auto-index after a document write. Safe to call before the database is ready. */
export function scheduleDocumentIndex(docId: number, delayMs = AUTO_INDEX_DELAY_MS): void {
  if (stopped) return
  const existing = timers.get(docId)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(
    () => {
      timers.delete(docId)
      pending.add(docId)
      void drain()
    },
    Math.max(0, delayMs)
  )
  timer.unref?.()
  timers.set(docId, timer)
  syncIndexActivity()
}

/** Remove a deleted document from the index and the in-memory cache. */
export async function removeDocumentFromIndex(docId: number): Promise<void> {
  const timer = timers.get(docId)
  if (timer) {
    clearTimeout(timer)
    timers.delete(docId)
  }
  pending.delete(docId)
  syncIndexActivity()
  removeCachedVector(docId)
  try {
    await deleteDocumentIndex(docId)
  } catch (error) {
    logger.warn(`[embedding-index] Failed to delete index rows for document ${docId}:`, error)
  }
}

/**
 * Index stale documents (newest first) in small serial batches. Returns the number of documents
 * processed. Does nothing when no embedding model is configured.
 */
export async function runIndexBackfill(limit = STARTUP_BACKFILL_LIMIT): Promise<number> {
  const config = await tryResolveEmbeddingConfig()
  if (!config) return 0
  let ids: number[]
  try {
    ids = await listStaleDocumentIds(config.modelKey, Math.max(1, limit))
  } catch (error) {
    logger.warn('[embedding-index] Failed to list stale documents:', error)
    return 0
  }
  if (ids.length === 0) return 0
  backfill = { done: 0, total: ids.length }
  syncIndexActivity()
  try {
    for (const id of ids) {
      await indexDocument(id)
      if (backfill) backfill.done += 1
      syncIndexActivity()
    }
    return ids.length
  } finally {
    backfill = null
    syncIndexActivity()
  }
}

/** Drop every chunk/state row and rebuild the index for all documents in bounded batches. */
export async function rebuildDocumentIndex(): Promise<{ documents: number }> {
  const config = await tryResolveEmbeddingConfig()
  if (!config) {
    throw new Error('No embedding model is configured (Settings -> Graph)')
  }
  await clearDocumentIndex()
  invalidateVectorCache()
  // Entity vectors are model-specific too; clear and rebuild them with the same button.
  const { clearEntityIndex } = await import('../database/mapper/notes/entity-index')
  const { resetEntityIndexCache, indexEntities, waitForEntityIndexing } =
    await import('./entity-index')
  // Never clear the table while a background run is still writing rows: wait for it first.
  await waitForEntityIndexing()
  await clearEntityIndex()
  resetEntityIndexCache()

  let documents = 0
  for (let i = 0; i < 200; i++) {
    const count = await runIndexBackfill(STARTUP_BACKFILL_LIMIT)
    documents += count
    if (count === 0) break
  }
  await indexEntities({ maxBatches: 40 })
  return { documents }
}

/**
 * Start the low-priority startup backfill. Called once by the notes assembly after the database is
 * available. The delay keeps model calls away from the first paint and from other startup work.
 */
async function reconcileOnce(): Promise<void> {
  if (reconciling || stopped) return
  reconciling = true
  try {
    await runIndexBackfill(20)
    const { indexEntities } = await import('./entity-index')
    await indexEntities({ maxBatches: 2 })
  } catch (error) {
    logger.warn('[embedding-index] Reconciliation failed:', error)
  } finally {
    reconciling = false
  }
}

export function startEmbeddingIndexer(): void {
  if (startupTimer) return
  stopped = false
  startupTimer = setTimeout(() => {
    startupTimer = null
    void (async () => {
      // Index in small batches so a large library does not turn startup into one huge burst of
      // provider calls. The cap keeps this low-priority pass bounded; the settings page offers a
      // full rebuild for larger libraries.
      for (let batch = 0; batch < 20; batch++) {
        if (stopped) break
        const count = await runIndexBackfill(20)
        if (count === 0) break
        await new Promise((resolve) => setTimeout(resolve, 1_000))
      }
      if (stopped) return
      // Graph entities share the same embedding model; bring them up to date once per startup.
      const { indexEntities } = await import('./entity-index')
      await indexEntities({ maxBatches: 5 })
      // Prompt-cache maintenance: old responses are harmless but grow the database indefinitely.
      const { pruneGraphCache } = await import('../database/mapper/notes/graph-cache')
      await pruneGraphCache(90)
    })().catch((error) => {
      logger.warn('[embedding-index] Startup backfill failed:', error)
    })
  }, STARTUP_BACKFILL_DELAY_MS)
  startupTimer.unref?.()

  if (!reconcileTimer) {
    reconcileTimer = setInterval(() => {
      void reconcileOnce()
    }, RECONCILE_INTERVAL_MS)
    reconcileTimer.unref?.()
  }
}

export function stopEmbeddingIndexer(): void {
  stopped = true
  if (startupTimer) {
    clearTimeout(startupTimer)
    startupTimer = null
  }
  if (reconcileTimer) {
    clearInterval(reconcileTimer)
    reconcileTimer = null
  }
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  pending.clear()
  backfill = null
  syncIndexActivity()
}
