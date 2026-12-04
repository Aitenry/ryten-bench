import logger from 'electron-log'
import { onDatabaseInstanceChanged } from '../database/instance'
import { loadDocumentVectors } from '../database/mapper/notes/embedding'
import { cosineSimilarity, normalizeVector } from './text-search'

/**
 * In-memory document-vector cache used by semantic search.
 *
 * A personal knowledge base has on the order of hundreds to a few thousand documents; keeping one
 * normalized Float32Array per document makes semantic recall a simple linear scan with no database
 * round-trip per query. The cache is rebuilt from `document_index_state` when the model changes,
 * and invalidated when the database instance is swapped (account switch / unlock).
 */
let modelKey: string | null = null
let vectors = new Map<number, Float32Array>()
let loadPromise: Promise<void> | null = null

let invalidationRegistered = false
function ensureInvalidationHook(): void {
  if (invalidationRegistered) return
  invalidationRegistered = true
  onDatabaseInstanceChanged(() => {
    vectors = new Map()
    modelKey = null
    loadPromise = null
  })
}

export function invalidateVectorCache(): void {
  vectors = new Map()
  modelKey = null
  loadPromise = null
}

async function load(model: string): Promise<void> {
  ensureInvalidationHook()
  const rows = await loadDocumentVectors(model)
  const next = new Map<number, Float32Array>()
  for (const row of rows) {
    if (row.embedding.length === 0) continue
    next.set(row.docId, normalizeVector(row.embedding))
  }
  vectors = next
  modelKey = model
  logger.info(`[embedding-index] Loaded ${next.size} document vectors (${model})`)
}

/** Ensure the cache contains the vectors for this model; one load per model per process. */
export async function ensureVectorCache(model: string): Promise<void> {
  ensureInvalidationHook()
  if (modelKey === model) return
  if (loadPromise) {
    await loadPromise
    if (modelKey === model) return
  }
  loadPromise = load(model).finally(() => {
    loadPromise = null
  })
  await loadPromise
}

/** Normalized document vector, when this document was indexed for the active model. */
export function getCachedVector(docId: number): Float32Array | undefined {
  return vectors.get(docId)
}

export function upsertCachedVector(docId: number, vector: ArrayLike<number>): void {
  vectors.set(docId, normalizeVector(vector))
}

export function removeCachedVector(docId: number): void {
  vectors.delete(docId)
}

/**
 * Top semantic document hits for a normalized query vector.
 * Scores are cosine similarities in [-1, 1]; callers normalize across the result set.
 */
export function queryVectorCache(
  queryVector: ArrayLike<number>,
  limit: number
): Array<{ docId: number; score: number }> {
  const hits: Array<{ docId: number; score: number }> = []
  for (const [docId, vector] of vectors) {
    const score = cosineSimilarity(queryVector, vector)
    if (score > 0) hits.push({ docId, score })
  }
  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, Math.max(1, limit))
}

/** Number of documents with a vector for the loaded model (diagnostics/tests). */
export function cachedVectorCount(): number {
  return vectors.size
}
