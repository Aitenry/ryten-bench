/** Resolved embedding provider configuration (no Electron / settings dependency). */
export interface EmbeddingConfig {
  /** Provider id as stored in `llm_providers.provider` (lowercase). */
  provider: string
  /** Model id sent to the provider. */
  model: string
  /** Stable cache key: `provider:model`. */
  modelKey: string
  /** Base URL without a trailing slash. */
  baseUrl: string
  /** Decrypted API key; `null` for local providers such as Ollama. */
  apiKey: string | null
  /** Maximum inputs per HTTP request. */
  maxBatchSize: number
}

/** A request-level failure that carries enough context for the caller to log and degrade. */
export class EmbeddingHttpError extends Error {
  readonly status?: number
  readonly bodyText?: string

  constructor(
    message: string,
    options: { status?: number; bodyText?: string; cause?: unknown } = {}
  ) {
    super(message)
    this.name = 'EmbeddingHttpError'
    this.status = options.status
    this.bodyText = options.bodyText
    if (options.cause !== undefined) this.cause = options.cause
  }
}
