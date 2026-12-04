import { EmbeddingHttpError, type EmbeddingConfig } from './types.ts'

export { EmbeddingHttpError }

export interface EmbeddingRequestOptions {
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch
  timeoutMs?: number
  /** Extra attempts for retryable statuses / network failures (default 2). */
  retries?: number
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504])
const DEFAULT_TIMEOUT_MS = 45_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function trimBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

function errorExcerpt(body: string): string {
  return body.length > 800 ? `${body.slice(0, 800)}…` : body
}

function openAiUrl(config: EmbeddingConfig): string {
  const base = trimBaseUrl(config.baseUrl)
  return base.endsWith('/embeddings') ? base : `${base}/embeddings`
}

function ollamaUrl(config: EmbeddingConfig): string {
  const base = trimBaseUrl(config.baseUrl)
  return base.endsWith('/api/embed') ? base : `${base}/api/embed`
}

function googleUrl(config: EmbeddingConfig): string {
  const base = trimBaseUrl(config.baseUrl)
  const model = config.model.startsWith('models/') ? config.model : `models/${config.model}`
  return `${base}/${model}:batchEmbedContents`
}

/**
 * Parse the three response shapes the supported providers use.
 * Order is preserved; a response whose length differs from the input is rejected loudly rather
 * than silently pairing the wrong vector with a chunk.
 */
export function parseEmbeddingResponse(config: EmbeddingConfig, payload: unknown): number[][] {
  const record = payload as Record<string, unknown> | null
  if (!record || typeof record !== 'object') {
    throw new EmbeddingHttpError('Embedding response is not a JSON object')
  }

  const asVector = (value: unknown): number[] | null => {
    if (!Array.isArray(value) || value.length === 0) return null
    const vector = value.map((item) => Number(item))
    if (vector.some((item) => !Number.isFinite(item))) return null
    return vector
  }

  if (config.provider === 'ollama') {
    if (Array.isArray(record.embeddings)) {
      return (record.embeddings as unknown[]).map((item) => {
        const vector = asVector(item)
        if (!vector) throw new EmbeddingHttpError('Ollama returned an invalid embedding vector')
        return vector
      })
    }
    const single = asVector(record.embedding)
    if (single) return [single]
    throw new EmbeddingHttpError('Ollama response contains no embeddings')
  }

  if (config.provider === 'google' || config.provider === 'google-genai') {
    if (Array.isArray(record.embeddings)) {
      return (record.embeddings as unknown[]).map((item) => {
        const values = (item as Record<string, unknown> | null)?.values
        const vector = asVector(values)
        if (!vector) throw new EmbeddingHttpError('Google returned an invalid embedding vector')
        return vector
      })
    }
    throw new EmbeddingHttpError('Google response contains no embeddings')
  }

  const data = record.data
  if (!Array.isArray(data)) {
    throw new EmbeddingHttpError('Embedding response has no `data` array')
  }
  const ordered = data.map((item, index) => {
    const value = item as Record<string, unknown> | null
    const vector = asVector(value?.embedding)
    if (!vector) throw new EmbeddingHttpError('Embedding response contains an invalid vector')
    const itemIndex = typeof value?.index === 'number' ? value.index : index
    return { index: itemIndex, vector }
  })
  ordered.sort((a, b) => a.index - b.index)
  return ordered.map((item) => item.vector)
}

async function requestOnce(
  config: EmbeddingConfig,
  inputs: string[],
  options: EmbeddingRequestOptions
): Promise<number[][]> {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  let url: string
  let body: string

  if (config.provider === 'ollama') {
    url = ollamaUrl(config)
    body = JSON.stringify({ model: config.model, input: inputs })
  } else if (config.provider === 'google' || config.provider === 'google-genai') {
    url = googleUrl(config)
    if (config.apiKey) headers['x-goog-api-key'] = config.apiKey
    body = JSON.stringify({
      requests: inputs.map((text) => ({
        model: config.model.startsWith('models/') ? config.model : `models/${config.model}`,
        content: { parts: [{ text }] }
      }))
    })
  } else {
    url = openAiUrl(config)
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`
    body = JSON.stringify({ model: config.model, input: inputs })
  }

  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    throw new EmbeddingHttpError(
      `Embedding request to ${config.provider} failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }

  const text = await response.text()
  if (!response.ok) {
    throw new EmbeddingHttpError(
      `Embedding provider ${config.provider} returned HTTP ${response.status}: ${errorExcerpt(text)}`,
      { status: response.status, bodyText: text }
    )
  }

  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch (error) {
    throw new EmbeddingHttpError(
      `Embedding provider ${config.provider} returned non-JSON content: ${errorExcerpt(text)}`,
      { cause: error }
    )
  }

  const vectors = parseEmbeddingResponse(config, payload)
  if (vectors.length !== inputs.length) {
    throw new EmbeddingHttpError(
      `Embedding provider ${config.provider} returned ${vectors.length} vectors for ${inputs.length} inputs`
    )
  }
  return vectors
}

/**
 * Embed a list of texts with the configured provider.
 *
 * The caller owns batching (`config.maxBatchSize`); this function performs one logical request with
 * bounded retries. It never returns partially filled results: either every input has a vector or
 * the promise rejects.
 */
export async function requestEmbeddings(
  config: EmbeddingConfig,
  inputs: string[],
  options: EmbeddingRequestOptions = {}
): Promise<number[][]> {
  if (inputs.length === 0) return []
  if (inputs.some((input) => typeof input !== 'string')) {
    throw new EmbeddingHttpError('Embedding inputs must be strings')
  }

  const retries = Math.max(0, options.retries ?? 2)
  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await requestOnce(config, inputs, options)
    } catch (error) {
      lastError = error
      const status = error instanceof EmbeddingHttpError ? error.status : undefined
      const retryable = status === undefined || RETRYABLE_STATUS.has(status)
      if (!retryable || attempt === retries) break
      await sleep(Math.min(8_000, 500 * 2 ** attempt))
    }
  }
  if (lastError instanceof EmbeddingHttpError) throw lastError
  throw new EmbeddingHttpError(
    `Embedding request failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    { cause: lastError }
  )
}

/** Exposed for callers that need to decide whether a provider can be used at all. */
export function supportsEmbeddingProvider(provider: string): boolean {
  return !['anthropic', 'bedrock', 'aws', 'vertexai', 'google-vertexai', 'cloudflare'].includes(
    provider.toLowerCase()
  )
}
