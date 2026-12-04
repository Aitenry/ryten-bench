import logger from 'electron-log'
import { onDatabaseInstanceChanged } from '../database/instance'
import { loadEntityVectors } from '../database/mapper/notes/entity-index'
import { cosineSimilarity, normalizeVector } from './text-search'

/**
 * In-memory cache of graph-entity vectors.
 *
 * Entity counts are much smaller than chunk counts, so a linear cosine scan is cheap and avoids a
 * database round-trip per graph search. The cache is rebuilt when the embedding model changes or
 * the database instance is swapped.
 */
let modelKey: string | null = null
let vectors = new Map<number, Float32Array>()
let loadPromise: Promise<void> | null = null
let invalidationRegistered = false

function ensureInvalidationHook(): void {
  if (invalidationRegistered) return
  invalidationRegistered = true
  onDatabaseInstanceChanged(() => invalidateEntityVectorCache())
}

export function invalidateEntityVectorCache(): void {
  vectors = new Map()
  modelKey = null
  loadPromise = null
}

async function load(model: string): Promise<void> {
  const rows = await loadEntityVectors(model)
  const next = new Map<number, Float32Array>()
  for (const row of rows) {
    if (row.embedding.length === 0) continue
    next.set(row.entityId, normalizeVector(row.embedding))
  }
  vectors = next
  modelKey = model
  logger.info(`[entity-index] Loaded ${next.size} entity vectors (${model})`)
}

export async function ensureEntityVectorCache(model: string): Promise<void> {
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

export function upsertEntityVector(entityId: number, vector: ArrayLike<number>): void {
  vectors.set(entityId, normalizeVector(vector))
}

export function removeEntityVector(entityId: number): void {
  vectors.delete(entityId)
}

export function queryEntityVectorCache(
  queryVector: ArrayLike<number>,
  limit: number
): Array<{ entityId: number; score: number }> {
  const hits: Array<{ entityId: number; score: number }> = []
  for (const [entityId, vector] of vectors) {
    const score = cosineSimilarity(queryVector, vector)
    if (score > 0) hits.push({ entityId, score })
  }
  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, Math.max(1, limit))
}

export function cachedEntityVectorCount(): number {
  return vectors.size
}
