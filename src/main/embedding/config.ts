import logger from 'electron-log'
import { settingsStore } from '../context'
import { getProviderService } from '../provider/service'
import { supportsEmbeddingProvider } from './http.ts'
import type { EmbeddingConfig } from './types.ts'

/** Known OpenAI-compatible base URLs for providers that expose an embeddings endpoint. */
const DEFAULT_BASE_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  mistral: 'https://api.mistral.ai/v1',
  mistralai: 'https://api.mistral.ai/v1',
  deepseek: 'https://api.deepseek.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  xai: 'https://api.x.ai/v1',
  ollama: 'http://localhost:11434',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  'google-genai': 'https://generativelanguage.googleapis.com/v1beta'
}

const DEFAULT_BATCH_SIZE = 32

/**
 * Resolve the embedding model selected in Settings -> Graph.
 *
 * Returns `null` when no embedding model is configured (the normal lexical-only state). Throws a
 * descriptive error when a model is configured but the provider cannot be used (missing API key,
 * no base URL for a custom endpoint, unsupported provider), so the caller can record the reason in
 * the index state instead of silently indexing nothing.
 */
export async function resolveEmbeddingConfig(): Promise<EmbeddingConfig | null> {
  const providerId = settingsStore.get('defaultEmbeddingModelId') as number | undefined
  if (!providerId || providerId <= 0) return null

  const config = await getProviderService().getConfig(providerId)
  const provider = config.provider.toLowerCase()

  if (!supportsEmbeddingProvider(provider)) {
    throw new Error(
      `Provider "${config.provider}" does not expose an embeddings API; choose an embedding-capable provider in Settings -> Graph`
    )
  }

  const configuredBase = config.base_url?.trim()
  const baseUrl =
    configuredBase ||
    DEFAULT_BASE_URLS[provider] ||
    (provider === 'ollama' ? DEFAULT_BASE_URLS.ollama : '')
  if (!baseUrl) {
    throw new Error(
      `Provider "${config.provider}" has no base URL; set one before using it for embeddings`
    )
  }
  if (!config.api_key && provider !== 'ollama' && provider !== 'custom') {
    throw new Error(
      `Provider "${config.provider}" has no API key; embeddings cannot be requested without one`
    )
  }
  if (!config.model || !config.model.trim()) {
    throw new Error(`Provider "${config.provider}" has no model id configured`)
  }

  return {
    provider,
    model: config.model.trim(),
    modelKey: `${provider}:${config.model.trim()}`.toLowerCase(),
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey: config.api_key ?? null,
    maxBatchSize: DEFAULT_BATCH_SIZE
  }
}

/**
 * Same as {@link resolveEmbeddingConfig} but for optional callers: configuration problems are
 * logged once and reported as `null`, so a broken embedding setup never breaks lexical search.
 */
export async function tryResolveEmbeddingConfig(): Promise<EmbeddingConfig | null> {
  try {
    return await resolveEmbeddingConfig()
  } catch (error) {
    logger.warn('[embedding] Embedding model unavailable:', error)
    return null
  }
}
