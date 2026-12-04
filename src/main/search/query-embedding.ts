import { requestEmbeddings } from '../embedding/http'
import type { EmbeddingConfig } from '../embedding/types'

/**
 * Small TTL cache for query embeddings shared by document search and graph entity search.
 *
 * Typing in the search box can issue many queries; the provider caches nothing for us, so the same
 * query text should not be embedded twice within a session.
 */
interface CacheEntry {
  vector: number[]
  at: number
}

const TTL_MS = 10 * 60_000
const LIMIT = 64
const cache = new Map<string, CacheEntry>()

export async function embedSearchQuery(config: EmbeddingConfig, query: string): Promise<number[]> {
  const key = `${config.modelKey}\u0000${query}`
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < TTL_MS) return cached.vector

  const [vector] = await requestEmbeddings(config, [query], {
    timeoutMs: 10_000,
    retries: 1
  })
  if (!vector) throw new Error('The embedding provider returned no query vector')

  if (cache.size >= LIMIT) {
    const first = cache.keys().next().value
    if (first) cache.delete(first)
  }
  cache.set(key, { vector, at: Date.now() })
  return vector
}
