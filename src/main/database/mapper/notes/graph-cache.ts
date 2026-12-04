import { eq, lt, sql } from 'drizzle-orm'
import { withOrm } from '../../orm'
import { graph_llm_cache } from '../../schema'

/**
 * Persistent cache of graph LLM calls (see `graph_llm_cache` in the schema).
 *
 * The adapter is intentionally forgiving: a database hiccup must not fail a graph build, so callers
 * use the safe wrappers below and degrade to in-memory caching for that run.
 */

async function getCachedGraphResponse(cacheKey: string): Promise<string | null> {
  return withOrm('getCachedGraphResponse', async (db) => {
    const rows = await db
      .select({ response: graph_llm_cache.response })
      .from(graph_llm_cache)
      .where(eq(graph_llm_cache.cache_key, cacheKey))
      .limit(1)
    return rows[0]?.response ?? null
  })
}

async function putCachedGraphResponse(
  cacheKey: string,
  modelKey: string,
  response: string
): Promise<void> {
  if (!response) return
  await withOrm('putCachedGraphResponse', async (db) => {
    await db
      .insert(graph_llm_cache)
      .values({ cache_key: cacheKey, model_key: modelKey, response })
      .onConflictDoNothing()
  })
}

/** Drop one cached answer (used when the stored text no longer parses). */
async function deleteCachedGraphResponse(cacheKey: string): Promise<void> {
  await withOrm('deleteCachedGraphResponse', async (db) => {
    await db.delete(graph_llm_cache).where(eq(graph_llm_cache.cache_key, cacheKey))
  })
}

/** Remove cache rows older than the given number of days (called on an explicit maintenance path). */
async function pruneGraphCache(days: number): Promise<number> {
  const safeDays = Number.isFinite(days) ? Math.max(1, Math.floor(days)) : 30
  return withOrm('pruneGraphCache', async (db) => {
    const rows = await db
      .delete(graph_llm_cache)
      .where(lt(graph_llm_cache.created_at, sql`now() - (${safeDays} || ' days')::interval`))
      .returning({ key: graph_llm_cache.cache_key })
    return rows.length
  })
}

export {
  getCachedGraphResponse,
  putCachedGraphResponse,
  deleteCachedGraphResponse,
  pruneGraphCache
}
