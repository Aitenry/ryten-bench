/**
 * Unified web search entry: resolve the global default engine -> call its adapter.
 *
 * All searches (`web_search` tool, the settings page "Test" button) go through here; UI and tools only
 * receive normalized results.
 *
 * There is no keyless default engine: when no engine is configured the entry fails with
 * `not-configured`, and the `web_search` tool is not mounted for the turn at all (see
 * `search/availability.ts`).
 */
import { deepseekSearchProvider } from './deepseek'
import { tavilySearchProvider } from './tavily'
import { asSearchProviderId, getProviderApiKey } from './settings'
import { getSearchSettingsRow } from '../database/mapper/search'
import type { SearchOutcome, SearchProvider, SearchProviderId, SearchRequest } from './types'
import { MAX_SEARCH_QUERY_CHARS, MAX_SEARCH_RESULTS, SEARCH_TIMEOUT_MS, clipText } from './types'

/** Adapter table (adding an engine only needs one line here + one adapter file) */
export const SEARCH_PROVIDERS: Record<SearchProviderId, SearchProvider> = {
  deepseek: deepseekSearchProvider,
  tavily: tavilySearchProvider
}

export interface SearchWebOptions {
  query: string
  maxResults?: number
  includeContent?: boolean
}

/** Normalize the request (truncate query, clamp result count) */
function normalizeRequest(
  query: string,
  maxResults: number | undefined,
  includeContent: boolean
): SearchRequest | null {
  const trimmed = query.trim()
  if (!trimmed) return null
  return {
    query: clipText(trimmed, MAX_SEARCH_QUERY_CHARS),
    maxResults: Math.max(1, Math.min(MAX_SEARCH_RESULTS, maxResults ?? 8)),
    includeContent
  }
}

/**
 * Unified search entry.
 *
 * Fails with `not-configured` when the user has not picked a search engine (or its key is gone),
 * which is the only state in which `web_search` is not offered to the model.
 */
export async function searchWeb(options: SearchWebOptions): Promise<SearchOutcome> {
  const settings = await getSearchSettingsRow()
  const includeContent = options.includeContent ?? settings.includeContent
  const request = normalizeRequest(options.query, options.maxResults, includeContent)
  if (!request) {
    return { ok: false, code: 'invalid-query', message: 'empty query' }
  }
  const providerId = asSearchProviderId(settings.defaultProvider)
  if (!providerId) {
    return { ok: false, code: 'not-configured', message: 'no search engine configured' }
  }
  const provider = SEARCH_PROVIDERS[providerId]
  const apiKey = await getProviderApiKey(providerId)
  if (!apiKey) {
    return { ok: false, provider: providerId, code: 'not-configured', message: 'missing API key' }
  }
  return withTimeout(provider.search(request, apiKey), SEARCH_TIMEOUT_MS + 2_000)
}

/** Add another hard timeout layer around the adapter (so a broken SDK timeout cannot stall the turn) */
async function withTimeout(
  promise: Promise<SearchOutcome>,
  timeoutMs: number
): Promise<SearchOutcome> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<SearchOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, code: 'timeout', message: 'search timed out' }),
      timeoutMs
    )
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Settings page "Test": send one minimal search with the stored key and return only the outcome */
export async function testSearchProvider(providerId: SearchProviderId): Promise<{
  ok: boolean
  provider: SearchProviderId
  elapsedMs: number
  itemCount: number
  code?: string
  message?: string
}> {
  const provider = SEARCH_PROVIDERS[providerId]
  if (!provider) {
    return { ok: false, provider: providerId, elapsedMs: 0, itemCount: 0, code: 'invalid-query' }
  }
  const apiKey = await getProviderApiKey(providerId)
  if (!apiKey) {
    return {
      ok: false,
      provider: providerId,
      elapsedMs: 0,
      itemCount: 0,
      code: 'not-configured'
    }
  }
  const startedAt = Date.now()
  const outcome = await withTimeout(
    provider.search({ query: 'ping', maxResults: 1, includeContent: false }, apiKey),
    SEARCH_TIMEOUT_MS + 2_000
  )
  if (outcome.ok) {
    return {
      ok: true,
      provider: providerId,
      elapsedMs: Date.now() - startedAt,
      itemCount: outcome.items.length
    }
  }
  return {
    ok: false,
    provider: providerId,
    elapsedMs: Date.now() - startedAt,
    itemCount: 0,
    code: outcome.code,
    message: outcome.message
  }
}
