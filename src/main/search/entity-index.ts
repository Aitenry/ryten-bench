import { createHash } from 'node:crypto'
import logger from 'electron-log'
import { tryResolveEmbeddingConfig } from '../embedding/config'
import { requestEmbeddings } from '../embedding/http'
import { getEntitiesByIds, type GraphEntity } from '../database/mapper/notes/graph'
import { getCachedEmbeddings, putEmbeddingCache } from '../database/mapper/notes/embedding'
import {
  listEntitiesNeedingIndex,
  upsertEntityIndexBatch
} from '../database/mapper/notes/entity-index'
import { normalizeVector } from './text-search'
import {
  invalidateEntityVectorCache,
  removeEntityVector,
  upsertEntityVector
} from './entity-vector-cache'

const DEFAULT_BATCH_SIZE = 32
const MAX_BATCHES_PER_RUN = 40

let lastError: string | null = null
let lastRunAt: string | null = null

function parseAliases(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map((item) => String(item))
  } catch {
    // Legacy / malformed JSON: keep the raw text out of the embedding and continue.
  }
  return []
}

/** Text sent to the embedding model for one entity. */
export function entityEmbeddingText(entity: GraphEntity): string {
  const aliases = parseAliases(entity.aliases)
  return [
    entity.name,
    entity.type,
    aliases.length > 0 ? `aliases: ${aliases.join(', ')}` : '',
    entity.description ?? ''
  ]
    .filter((part) => part.trim() !== '')
    .join('\n')
}

/**
 * Must match the SQL expression in `listEntitiesNeedingIndex` byte for byte.
 * The raw aliases column is used so a JSON reorder (or any stored-field edit) invalidates the row.
 */
export function entityTextHash(entity: GraphEntity): string {
  return createHash('md5')
    .update(
      [entity.name, entity.type, entity.aliases ?? '', entity.description ?? ''].join('\u0001')
    )
    .digest('hex')
}

export function getEntityIndexRuntimeStatus(): {
  lastError: string | null
  lastRunAt: string | null
} {
  return { lastError, lastRunAt }
}

function hashEmbeddingText(text: string): string {
  return createHash('md5').update(text).digest('hex')
}

async function indexEntityBatch(
  config: Awaited<ReturnType<typeof tryResolveEmbeddingConfig>>,
  entities: GraphEntity[]
): Promise<void> {
  if (!config || entities.length === 0) return
  for (let i = 0; i < entities.length; i += DEFAULT_BATCH_SIZE) {
    const batch = entities.slice(i, i + DEFAULT_BATCH_SIZE)
    const texts = batch.map((entity) => entityEmbeddingText(entity))
    const hashes = texts.map(hashEmbeddingText)

    // Reuse vectors from the shared content-addressed cache (also populated by document chunks).
    const cached = await getCachedEmbeddings(config.modelKey, hashes)
    const missing = new Map<string, string>()
    for (let index = 0; index < texts.length; index++) {
      if (!cached.has(hashes[index])) missing.set(hashes[index], texts[index])
    }

    const computed = new Map<string, number[]>()
    if (missing.size > 0) {
      const entries = [...missing.entries()]
      const cacheWrites: Array<{
        contentHash: string
        modelKey: string
        dim: number
        embedding: number[]
      }> = []
      for (let offset = 0; offset < entries.length; offset += DEFAULT_BATCH_SIZE) {
        const slice = entries.slice(offset, offset + DEFAULT_BATCH_SIZE)
        const vectors = await requestEmbeddings(
          config,
          slice.map((entry) => entry[1])
        )
        for (let j = 0; j < slice.length; j++) {
          const vector = Array.from(normalizeVector(vectors[j]))
          computed.set(slice[j][0], vector)
          cacheWrites.push({
            contentHash: slice[j][0],
            modelKey: config.modelKey,
            dim: vector.length,
            embedding: vector
          })
        }
      }
      await putEmbeddingCache(cacheWrites)
    }

    const entries = batch.map((entity, index) => {
      const vector = cached.get(hashes[index]) ?? computed.get(hashes[index]) ?? []
      return {
        entityId: entity.id,
        modelKey: config.modelKey,
        embedding: vector,
        dim: vector.length,
        textHash: entityTextHash(entity)
      }
    })
    // A provider should never return an empty vector; skip rows that somehow did instead of
    // storing an unusable zero-length array.
    const valid = entries.filter((entry) => entry.embedding.length > 0)
    await upsertEntityIndexBatch(valid)
    for (const entry of valid) {
      upsertEntityVector(entry.entityId, entry.embedding)
    }
  }
}

/**
 * Bring the entity index up to date (optionally for one graph scope). Processes bounded batches so a large
 * graph does not block the caller; returns the number of entities indexed.
 */
async function runIndexEntities(
  options: {
    libraryId?: number
    folderId?: number | null
    maxBatches?: number
  } = {}
): Promise<number> {
  const config = await tryResolveEmbeddingConfig()
  if (!config) return 0
  let indexed = 0
  const maxBatches = Math.max(1, options.maxBatches ?? MAX_BATCHES_PER_RUN)
  try {
    for (let batch = 0; batch < maxBatches; batch++) {
      const tasks = await listEntitiesNeedingIndex({
        modelKey: config.modelKey,
        libraryId: options.libraryId,
        folderId: options.folderId,
        limit: 200
      })
      if (tasks.length === 0) break
      const entities = await getEntitiesByIds(tasks.map((task) => task.entityId))
      if (entities.length === 0) break
      await indexEntityBatch(config, entities)
      indexed += entities.length
      if (entities.length < tasks.length) break
    }
    lastRunAt = new Date().toISOString()
    lastError = null
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error)
    logger.warn('[entity-index] Entity indexing failed:', error)
  }
  return indexed
}

/** Serialize entity indexing: a build, a settings rebuild and the periodic reconciliation can
 * otherwise embed the same entities concurrently (duplicate provider spend). */
let activeIndexPromise: Promise<number> | null = null

export function indexEntities(
  options: {
    libraryId?: number
    folderId?: number | null
    maxBatches?: number
  } = {}
): Promise<number> {
  if (activeIndexPromise) return activeIndexPromise
  activeIndexPromise = runIndexEntities(options).finally(() => {
    activeIndexPromise = null
  })
  return activeIndexPromise
}

/** Wait for an in-flight entity indexing run (used before clearing the index on rebuild). */
export async function waitForEntityIndexing(): Promise<void> {
  if (activeIndexPromise) await activeIndexPromise
}

/** Index one graph scope right after its graph was built or appended to. */
export async function indexEntitiesForScope(scope: {
  libraryId: number
  folderId?: number | null
}): Promise<number> {
  return indexEntities({
    libraryId: scope.libraryId,
    folderId: scope.folderId ?? null,
    maxBatches: 40
  })
}

/** Drop stale vectors when the model changed or the database was swapped. */
export function resetEntityIndexCache(): void {
  invalidateEntityVectorCache()
}

/** Remove a deleted entity from the in-memory cache (the DB row cascades). */
export function forgetEntityVector(entityId: number): void {
  removeEntityVector(entityId)
}
