import { createHash } from 'node:crypto'
import { BaseChatModel } from '../../ai/chat-model'
import { StructuredOutputParser } from '../../ai/output-parsers'
import logger from 'electron-log'
import { parseFromLLM } from 'json-llm-repair'
import type { z } from 'zod/v3'

export interface ServiceContext {
  model: BaseChatModel
  cache: Map<string, string>
  cachedInvoke: <T>(
    prompt: string,
    parser: StructuredOutputParser<z.ZodTypeAny>
  ) => Promise<T | null>
}

const CACHE_MAX_SIZE = 500

/**
 * Optional persistent layer behind the per-build in-memory cache.
 *
 * The graph service supplies an adapter backed by `graph_llm_cache`, so rebuilding an unchanged
 * document does not call the model again. Adapter failures are swallowed: a database problem must
 * degrade to the in-memory cache, never fail a build.
 */
export interface PersistentPromptCache {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  /** Remove a stored answer that no longer parses, so the next call retries the model. */
  delete(key: string): Promise<void>
}

export function createCachedInvoke(
  model: BaseChatModel,
  cache: Map<string, string>,
  persistent?: PersistentPromptCache
) {
  const modelKey = `${model.provider}:${model.model}`
  return async function cachedStructuredInvoke<T>(
    prompt: string,
    parser: StructuredOutputParser<z.ZodTypeAny>
  ): Promise<T | null> {
    // The cache key must cover the whole prompt: taking only the first and last 200 characters
    // meant that calls whose variable payload (entity lists and the like) sits in the middle and
    // whose template edges stay constant (e.g. the multiple batches of entity merging or
    // cross-chunk completion) shared one key, so later batches hit the first batch's cached answer
    // and results contaminated each other. Hashing the entire string keeps deduplication while
    // avoiding a large key in memory. The model is part of the key because a model switch must
    // never replay another model's answers.
    const cacheKey = createHash('sha256').update(`${modelKey}\u0000${prompt}`).digest('hex')
    const cached = cache.get(cacheKey)

    let rawContent: string
    let persisted: string | null = null
    if (cached !== undefined) {
      rawContent = cached
    } else {
      if (persistent) {
        try {
          persisted = await persistent.get(cacheKey)
        } catch (error) {
          logger.warn('Persistent prompt cache read failed; continuing without it:', error)
        }
      }

      if (persisted != null) {
        rawContent = persisted
      } else {
        const response = await model.invoke(prompt)
        rawContent = typeof response.content === 'string' ? response.content : ''
      }

      if (cache.size >= CACHE_MAX_SIZE) {
        const firstKey = cache.keys().next().value
        if (firstKey) cache.delete(firstKey)
      }
      cache.set(cacheKey, rawContent)
    }

    const attempt = <T>(fn: () => T | Promise<T>): Promise<T | null> =>
      Promise.resolve(fn()).catch(() => null)

    const parsed =
      (await attempt(() => parser.parse(rawContent) as T)) ??
      (await attempt(() => parseFromLLM(rawContent, { mode: 'repair' }) as T))

    if (parsed == null) {
      // Do not let a malformed answer poison later identical calls in this build or on disk.
      cache.delete(cacheKey)
      if (persistent && persisted != null) {
        try {
          await persistent.delete(cacheKey)
        } catch (error) {
          logger.warn('Persistent prompt cache delete failed:', error)
        }
      }
      logger.warn('All parsing strategies failed for prompt')
    } else if (persistent && rawContent && persisted == null) {
      // Persist only a response that parsed successfully: caching malformed output would make
      // every later rebuild replay the same parse failure.
      try {
        await persistent.set(cacheKey, rawContent)
      } catch (error) {
        logger.warn('Persistent prompt cache write failed; continuing without it:', error)
      }
    }

    return parsed as T
  }
}
