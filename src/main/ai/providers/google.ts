/**
 * Google Gemini implementation (`generativelanguage.googleapis.com` / Vertex AI share the same
 * payload format).
 *
 * Protocol: `POST {base}/.../{model}:streamGenerateContent?alt=sse`
 * - Request: contents (alternating user/model) / systemInstruction / tools.functionDeclarations /
 *   generationConfig (including thinkingConfig);
 * - Streaming: each SSE data item is a `GenerateContentResponse`; parts may contain text,
 *   thought (reasoning), or functionCall (tool call);
 * - Tool results: functionResponse in the user turn (name is looked up from the tool_call id in
 *   history).
 *
 * Auth: the Gemini API always uses the `x-goog-api-key` header, so the key never appears in the
 * request URL. Vertex AI keeps the key in the `key` query parameter (upstream Express-Mode
 * contract, see vertexai.ts); the shared request wrapper masks credentials from any transport
 * error text so no error/log path can echo the live key.
 *
 * Vertex differs only in URL / auth; see vertexai.ts.
 */
import {
  AIMessage,
  BaseMessage,
  contentToBlocks,
  contentToText,
  MessageContentComplex
} from '../messages'
import { PROVIDER_ENDPOINTS } from '../../../shared/provider/catalog'
import {
  BaseChatModel,
  hasMeaningfulOutput,
  ModelCallOptions,
  ModelStreamCollector,
  type FallbackSnapshot
} from '../chat-model'
import {
  httpRequest,
  inferStatusFromErrorPayload,
  ModelEmptyResponseError,
  modelConfigError,
  parseSseStream,
  providerPayloadError,
  safeReadText,
  shouldTryNonStreamingFallback,
  type HttpRequestOptions
} from '../http'
import { jsonSchemaOf, StructuredToolInterface } from '../tools'

export interface GoogleFields {
  apiKey?: string
  /** Custom service address (Gemini: defaults to https://generativelanguage.googleapis.com) */
  baseUrl?: string
  baseURL?: string
  maxOutputTokens?: number
  temperature?: number
  topP?: number
  topK?: number
  /** Thinking config (assembled by thinking-params and passed in via fields) */
  thinkingConfig?: Record<string, unknown>
  safetySettings?: Array<Record<string, unknown>>
  timeout?: number
  modelKwargs?: Record<string, unknown>
  [key: string]: unknown
}

/** Strip the `models/` prefix from the model name (the URL template adds it back) */
function bareModelName(model: string): string {
  return model.replace(/^models\//, '')
}

/**
 * Query parameters that carry credentials in provider request URLs. Only the Vertex AI express
 * mode still uses one (`?key=`, upstream contract); Gemini sends its key as a header.
 */
const SENSITIVE_URL_QUERY_PARAMS = ['key', 'api_key', 'apikey', 'access_token', 'token'] as const

/**
 * Redact credential values from a provider request URL before it is logged or embedded in an
 * error message (PRIV-05 residual risk: proxies, crash dumps, future log statements).
 */
export function redactProviderUrl(url: string): string {
  try {
    const parsed = new URL(url)
    for (const name of SENSITIVE_URL_QUERY_PARAMS) {
      if (parsed.searchParams.has(name)) parsed.searchParams.set(name, '***')
    }
    if (parsed.username || parsed.password) {
      parsed.username = ''
      parsed.password = ''
    }
    return parsed.toString()
  } catch {
    // Not a parseable URL: scrub the well-known parameter shapes conservatively.
    return url.replace(/([?&](?:key|api_key|apikey|access_token|token)=)[^&#]*/gi, '$1***')
  }
}

/**
 * Mask every occurrence of the credentials embedded in `url` (sensitive query values, the
 * userinfo password) plus explicit `secrets` in arbitrary text — an upstream gateway or a
 * transport error can echo the request URL back, and that text reaches logs/toasts.
 */
export function maskProviderSecrets(
  text: string,
  url: string,
  secrets: readonly (string | undefined)[] = []
): string {
  const candidates = new Set<string>()
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) candidates.add(secret)
  }
  try {
    const parsed = new URL(url)
    for (const name of SENSITIVE_URL_QUERY_PARAMS) {
      const value = parsed.searchParams.get(name)
      if (value) candidates.add(value)
    }
    if (parsed.password) candidates.add(parsed.password)
  } catch {
    // A malformed URL extracts nothing; the explicit secret list is still masked.
  }

  let masked = text
  for (const secret of candidates) masked = masked.split(secret).join('***')
  if (masked.includes(url)) masked = masked.split(url).join(redactProviderUrl(url))
  return masked
}

/**
 * Mask provider credentials in a transport error in place. The class is kept (API error classes
 * carry the status code used for retry classification), only the message/cause text is scrubbed.
 */
function maskProviderRequestError<T>(error: T, url: string, secrets: readonly string[]): T {
  if (error instanceof Error) {
    error.message = maskProviderSecrets(error.message, url, secrets)
    const cause = (error as { cause?: unknown }).cause
    if (cause instanceof Error) {
      cause.message = maskProviderSecrets(cause.message, url, secrets)
    }
  }
  return error
}

/** Gemini only accepts a subset of OpenAPI: drop JSON Schema keywords it does not recognize */
export function sanitizeSchemaForGemini(schema: Record<string, unknown>): Record<string, unknown> {
  const clone = removeUnsupportedKeys(schema)
  return clone
}

function removeUnsupportedKeys(value: unknown): Record<string, unknown> {
  const source = (value ?? {}) as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(source)) {
    if (key === 'additionalProperties' || key === '$schema' || key === 'strict') continue
    if (Array.isArray(entry)) {
      result[key] = entry.map((item) =>
        item && typeof item === 'object' ? removeUnsupportedKeys(item) : item
      )
    } else if (entry && typeof entry === 'object') {
      result[key] = removeUnsupportedKeys(entry)
    } else {
      result[key] = entry
    }
  }
  return result
}

/** Image block → Gemini inlineData / fileData */
function toGeminiImagePart(block: MessageContentComplex): Record<string, unknown> | null {
  const raw =
    typeof block.image_url === 'string'
      ? block.image_url
      : (block.image_url as { url?: string } | undefined)?.url
  if (!raw) return null
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(raw)
  if (match && match[2]) {
    return { inlineData: { mimeType: match[1] || 'image/png', data: match[3] } }
  }
  const mime = /\.png($|\?)/i.test(raw)
    ? 'image/png'
    : /\.webp($|\?)/i.test(raw)
      ? 'image/webp'
      : /\.gif($|\?)/i.test(raw)
        ? 'image/gif'
        : 'image/jpeg'
  return { fileData: { mimeType: mime, fileUri: raw } }
}

/** Tool call id → tool name (functionResponse requires a name) */
function buildToolNameIndex(messages: BaseMessage[]): Map<string, string> {
  const index = new Map<string, string>()
  for (const message of messages) {
    if (message.type !== 'ai') continue
    const toolCalls = (message as AIMessage).tool_calls ?? []
    for (const call of toolCalls) {
      if (call.id) index.set(call.id, call.name)
    }
  }
  return index
}

/** Message sequence → Gemini contents + systemInstruction */
export function toGeminiContents(messages: BaseMessage[]): {
  contents: Array<Record<string, unknown>>
  systemInstruction?: Record<string, unknown>
  thoughtSignatures: string[]
} {
  const systemParts: string[] = []
  const contents: Array<Record<string, unknown>> = []
  const toolNames = buildToolNameIndex(messages)
  const thoughtSignatures: string[] = []
  // Reasoning signatures: read back from AIMessage.additional_kwargs in tool-call order
  const signatureQueue: string[] = []

  const append = (role: 'user' | 'model', parts: Array<Record<string, unknown>>): void => {
    if (parts.length === 0) return
    const last = contents[contents.length - 1]
    if (last && last.role === role) {
      ;(last.parts as Array<Record<string, unknown>>).push(...parts)
      return
    }
    contents.push({ role, parts })
  }

  for (const message of messages) {
    switch (message.type) {
      case 'system':
        systemParts.push(contentToText(message.content))
        break
      case 'human': {
        const parts: Array<Record<string, unknown>> = []
        for (const block of contentToBlocks(message.content)) {
          if (block.type === 'text') parts.push({ text: block.text ?? '' })
          else if (block.type === 'image_url') {
            const image = toGeminiImagePart(block)
            if (image) parts.push(image)
          }
        }
        append('user', parts)
        break
      }
      case 'ai': {
        const ai = message as AIMessage
        const parts: Array<Record<string, unknown>> = []
        const text = contentToText(message.content)
        if (text) parts.push({ text })
        const stored = message.additional_kwargs?.['__gemini_thought_signatures__']
        if (Array.isArray(stored)) {
          for (const signature of stored) {
            if (typeof signature === 'string') signatureQueue.push(signature)
          }
        }
        for (const call of ai.tool_calls ?? []) {
          const signature = signatureQueue.shift()
          parts.push({
            functionCall: {
              name: call.name,
              args: call.args ?? {}
            },
            ...(signature ? { thoughtSignature: signature } : {})
          })
          if (signature) thoughtSignatures.push(signature)
        }
        append('model', parts)
        break
      }
      case 'tool': {
        const toolMessage = message as BaseMessage & { tool_call_id?: string; tool_name?: string }
        const callId = toolMessage.tool_call_id ?? ''
        const name = toolMessage.tool_name ?? toolNames.get(callId) ?? 'tool'
        const text = contentToText(message.content)
        let responseContent: unknown = text
        try {
          responseContent = JSON.parse(text) as unknown
        } catch {
          responseContent = text
        }
        append('user', [
          {
            functionResponse: {
              name,
              response: { content: responseContent }
            }
          }
        ])
        break
      }
      default:
        break
    }
  }

  return {
    contents,
    systemInstruction: systemParts.filter(Boolean).length
      ? { parts: systemParts.filter(Boolean).map((text) => ({ text })) }
      : undefined,
    thoughtSignatures
  }
}

/** Tool declarations */
function toGeminiTools(tools: StructuredToolInterface[]): Array<Record<string, unknown>> {
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        parameters: sanitizeSchemaForGemini(jsonSchemaOf(tool))
      }))
    }
  ]
}

/**
 * ChatModel base class shared by Gemini / Vertex: payload and streaming parsing are identical,
 * subclasses only provide the URL and auth headers.
 */
export abstract class GoogleChatModelBase extends BaseChatModel {
  readonly model: string
  protected readonly fields: GoogleFields
  protected readonly maxOutputTokens?: number
  protected readonly temperature?: number
  protected readonly topP?: number
  protected readonly topK?: number
  protected readonly thinkingConfig?: Record<string, unknown>
  protected readonly safetySettings?: Array<Record<string, unknown>>
  protected readonly timeoutMs?: number
  protected readonly modelKwargs?: Record<string, unknown>
  /** Whether streaming requests are used (can be disabled explicitly via extra_config, or degraded automatically when streaming fails) */
  protected readonly streaming: boolean

  constructor(model: string, fields: GoogleFields = {}) {
    super()
    if (!model) throw new Error('Google ChatModel requires a "model" field')
    this.model = model
    this.fields = fields
    this.maxOutputTokens =
      typeof fields.maxOutputTokens === 'number' ? fields.maxOutputTokens : undefined
    this.temperature = typeof fields.temperature === 'number' ? fields.temperature : undefined
    this.topP = typeof fields.topP === 'number' ? fields.topP : undefined
    this.topK = typeof fields.topK === 'number' ? fields.topK : undefined
    this.thinkingConfig = fields.thinkingConfig
    this.safetySettings = fields.safetySettings
    this.timeoutMs = typeof fields.timeout === 'number' ? fields.timeout : undefined
    this.modelKwargs = fields.modelKwargs
    this.streaming = fields.streaming !== false
  }

  get provider(): string {
    return 'google'
  }

  /** Subclass: build the request URL (including auth parameters) */
  protected abstract buildRequestUrl(streaming: boolean): Promise<string>

  /** Subclass: auth headers */
  protected abstract buildRequestHeaders(): Promise<Record<string, string>>

  /** Subclass: literal secrets sent outside the URL (header auth) to mask from transport errors. */
  protected requestSecrets(): string[] {
    return []
  }

  /** Send one request; credentials are masked from any transport error text (never echoed). */
  private async sendRequest(url: string, init: HttpRequestOptions): Promise<Response> {
    try {
      return await httpRequest(url, init)
    } catch (error) {
      throw maskProviderRequestError(error, url, this.requestSecrets())
    }
  }

  /** Assemble the request body */
  protected buildBody(
    messages: BaseMessage[],
    tools: StructuredToolInterface[]
  ): Record<string, unknown> {
    const { contents, systemInstruction } = toGeminiContents(messages)
    const body: Record<string, unknown> = { contents }
    if (systemInstruction) body.systemInstruction = systemInstruction
    if (tools.length > 0) body.tools = toGeminiTools(tools)
    const generationConfig: Record<string, unknown> = {}
    if (this.maxOutputTokens != null) generationConfig.maxOutputTokens = this.maxOutputTokens
    if (this.temperature != null) generationConfig.temperature = this.temperature
    if (this.topP != null) generationConfig.topP = this.topP
    if (this.topK != null) generationConfig.topK = this.topK
    if (this.thinkingConfig) generationConfig.thinkingConfig = this.thinkingConfig
    if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig
    if (this.safetySettings && this.safetySettings.length > 0) {
      body.safetySettings = this.safetySettings
    }
    if (this.modelKwargs) Object.assign(body, this.modelKwargs)
    return body
  }

  /** Handle one GenerateContentResponse (streaming and non-streaming share the same shape) */
  private handleResponse(
    payload: Record<string, unknown>,
    collector: ModelStreamCollector,
    state: { nextToolIndex: number; thoughtSignatures: string[] }
  ): void {
    if (typeof payload.modelVersion === 'string') {
      collector.metadata({ model_name: payload.modelVersion })
    }
    const promptFeedback = payload.promptFeedback as Record<string, unknown> | undefined
    if (promptFeedback?.blockReason) {
      throw new Error(`Gemini request blocked: ${String(promptFeedback.blockReason)}`)
    }
    const usage = payload.usageMetadata as Record<string, unknown> | undefined
    if (usage) {
      const input = typeof usage.promptTokenCount === 'number' ? usage.promptTokenCount : undefined
      const candidates =
        typeof usage.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : undefined
      const thoughts =
        typeof usage.thoughtsTokenCount === 'number' ? usage.thoughtsTokenCount : undefined
      const total = typeof usage.totalTokenCount === 'number' ? usage.totalTokenCount : undefined
      const cached =
        typeof usage.cachedContentTokenCount === 'number'
          ? usage.cachedContentTokenCount
          : undefined
      const output =
        candidates == null && thoughts == null ? undefined : (candidates ?? 0) + (thoughts ?? 0)
      const metadata: Record<string, unknown> = {
        input_tokens: input,
        output_tokens: output,
        total_tokens: total ?? (input ?? 0) + (output ?? 0)
      }
      if (cached != null) {
        metadata.input_token_details = { cache_read: cached }
        metadata.cachedContentTokenCount = cached
      }
      if (thoughts != null) metadata.output_token_details = { reasoning: thoughts }
      collector.usage(metadata)
    }
    const candidates = payload.candidates
    if (!Array.isArray(candidates) || candidates.length === 0) return
    const candidate = candidates[0] as Record<string, unknown>
    if (typeof candidate.finishReason === 'string') {
      collector.metadata({ finish_reason: candidate.finishReason })
      if (
        ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT'].includes(candidate.finishReason)
      ) {
        throw new Error(`Gemini response blocked: ${candidate.finishReason}`)
      }
    }
    const content = candidate.content as Record<string, unknown> | undefined
    const parts = content?.parts
    if (!Array.isArray(parts)) return
    for (const rawPart of parts as Array<Record<string, unknown>>) {
      if (!rawPart || typeof rawPart !== 'object') continue
      const text = rawPart.text
      if (typeof text === 'string' && text) {
        if (rawPart.thought === true) collector.reasoning(text)
        else collector.text(text)
      }
      const functionCall = rawPart.functionCall as Record<string, unknown> | undefined
      if (functionCall && typeof functionCall.name === 'string') {
        const index = state.nextToolIndex++
        const signature = rawPart.thoughtSignature
        if (typeof signature === 'string') state.thoughtSignatures.push(signature)
        collector.toolDelta(index, {
          id: typeof functionCall.id === 'string' ? functionCall.id : undefined,
          name: functionCall.name,
          // Some gateways return args as a raw JSON string: pass it through as argument text
          // to avoid double encoding
          args:
            typeof functionCall.args === 'string'
              ? functionCall.args
              : JSON.stringify(functionCall.args ?? {})
        })
      }
    }
  }

  /** Parse non-streaming JSON (single object or array) → content; returns the status code from an error payload */
  private consumeJsonResponse(
    text: string,
    collector: ModelStreamCollector,
    state: { nextToolIndex: number; thoughtSignatures: string[] }
  ): number | undefined {
    collector.recordRaw(text)
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      return undefined
    }
    const payloads = Array.isArray(parsed) ? parsed : [parsed]
    for (const payload of payloads) {
      const record = payload as Record<string, unknown>
      if (record.error) throw providerPayloadError('google', record, text)
      this.handleResponse(record, collector, state)
    }
    return inferStatusFromErrorPayload(parsed)
  }

  /** Non-streaming fallback: `:generateContent` (some gateways only implement the non-streaming path) */
  private async requestNonStreaming(
    messages: BaseMessage[],
    tools: StructuredToolInterface[],
    options: ModelCallOptions,
    previous?: FallbackSnapshot
  ): Promise<AIMessage> {
    const url = await this.buildRequestUrl(false)
    const headers = await this.buildRequestHeaders()
    const collector = new ModelStreamCollector(options.onModelChunk)
    const state = { nextToolIndex: 0, thoughtSignatures: [] as string[] }
    const response = await this.sendRequest(url, {
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(this.buildBody(messages, tools)),
      signal: options.signal,
      timeoutMs: this.timeoutMs
    })
    const text = await safeReadText(response)
    const contentType = response.headers.get('content-type') ?? ''
    const status = this.consumeJsonResponse(text, collector, state)
    const message = this.finalize(collector, state, { contentType, status, previous })
    message.response_metadata = { ...message.response_metadata, fallback: 'non-streaming' }
    return message
  }

  protected async _generate(
    messages: BaseMessage[],
    tools: StructuredToolInterface[],
    options: ModelCallOptions
  ): Promise<AIMessage> {
    if (!this.streaming) {
      return await this.requestNonStreaming(messages, tools, options)
    }
    const url = await this.buildRequestUrl(true)
    const headers = await this.buildRequestHeaders()
    const collector = new ModelStreamCollector(options.onModelChunk)
    const state = { nextToolIndex: 0, thoughtSignatures: [] as string[] }
    let response: Response
    try {
      response = await this.sendRequest(url, {
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          ...headers
        },
        body: JSON.stringify(this.buildBody(messages, tools)),
        signal: options.signal,
        timeoutMs: this.timeoutMs
      })
    } catch (err) {
      if (shouldTryNonStreamingFallback(err)) {
        return await this.requestNonStreaming(messages, tools, options, {
          raw: err instanceof Error ? err.message : String(err)
        })
      }
      throw err
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      const text = await safeReadText(response)
      this.consumeJsonResponse(text, collector, state)
      const message = collector.finalize()
      if (hasMeaningfulOutput(message)) {
        if (state.thoughtSignatures.length > 0) {
          message.additional_kwargs['__gemini_thought_signatures__'] = state.thoughtSignatures
        }
        return message
      }
      return await this.requestNonStreaming(messages, tools, options, collector.fallbackSnapshot())
    }

    try {
      for await (const event of parseSseStream(response, options.signal, (chunk) =>
        collector.recordRaw(chunk)
      )) {
        const data = event.data.trim()
        if (!data) continue
        let payload: Record<string, unknown>
        try {
          payload = JSON.parse(data) as Record<string, unknown>
        } catch {
          continue
        }
        if (payload.error) throw providerPayloadError('google', payload, data)
        this.handleResponse(payload, collector, state)
      }
    } catch (err) {
      if (shouldTryNonStreamingFallback(err)) {
        return await this.requestNonStreaming(
          messages,
          tools,
          options,
          collector.fallbackSnapshot()
        )
      }
      throw err
    }
    try {
      return this.finalize(collector, state, { contentType })
    } catch (err) {
      // Empty stream: switch to a non-streaming request and continue (matching the default
      // stream:false behavior)
      if (err instanceof ModelEmptyResponseError) {
        return await this.requestNonStreaming(
          messages,
          tools,
          options,
          collector.fallbackSnapshot()
        )
      }
      throw err
    }
  }

  /** Finalize: attach tool-call reasoning signatures back to the message (needed when tool results are sent back next turn) and guard against empty responses */
  private finalize(
    collector: ModelStreamCollector,
    state: { thoughtSignatures: string[] },
    context: { contentType?: string; status?: number; previous?: FallbackSnapshot } = {}
  ): AIMessage {
    const message = collector.finalizeOrThrow({
      provider: this.provider,
      model: this.model,
      status: context.status,
      contentType: context.contentType,
      previous: context.previous
    })
    if (state.thoughtSignatures.length > 0) {
      message.additional_kwargs['__gemini_thought_signatures__'] = state.thoughtSignatures
    }
    return message
  }
}

/** Google Generative AI (Gemini official API, API key auth) */
export class ChatGoogleGenerativeAI extends GoogleChatModelBase {
  private readonly apiKey?: string

  constructor(model: string, fields: GoogleFields = {}) {
    super(model, fields)
    this.apiKey = fields.apiKey ?? process.env.GOOGLE_API_KEY ?? process.env.GEMINI_API_KEY
  }

  protected async buildRequestUrl(streaming: boolean): Promise<string> {
    if (!this.apiKey) {
      throw modelConfigError(
        'Google Generative AI API key not found. Set it in the provider settings, or via the GOOGLE_API_KEY environment variable.'
      )
    }
    const base = (
      this.fields.baseUrl ??
      this.fields.baseURL ??
      PROVIDER_ENDPOINTS['google-genai']
    ).replace(/\/+$/, '')
    const method = streaming ? 'streamGenerateContent' : 'generateContent'
    // The key is sent as the `x-goog-api-key` header (see buildRequestHeaders) instead of the
    // upstream's alternative `?key=` query parameter: URLs end up in proxy logs, crash dumps and
    // provider error bodies far more often than headers do (PRIV-05 residual risk).
    return `${base}/v1beta/models/${bareModelName(this.model)}:${method}${streaming ? '?alt=sse' : ''}`
  }

  protected async buildRequestHeaders(): Promise<Record<string, string>> {
    const apiKey = this.apiKey
    if (!apiKey) return {}
    return { 'x-goog-api-key': apiKey }
  }

  protected requestSecrets(): string[] {
    const apiKey = this.apiKey
    return apiKey ? [apiKey] : []
  }
}
