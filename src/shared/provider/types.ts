/**
 * Model provider DTOs shared by the main process, the preload bridge and the renderer.
 *
 * These shapes cross the process boundary (they are what `provider-*` IPC returns and what the
 * settings form submits), so they must live in `src/shared` rather than in the database mapper:
 * before this file existed the renderer carried a hand-maintained copy, the preload imported the
 * main-process mapper for its types, and `metadata` had already drifted to a different type on the
 * two sides. Typecheck now validates the single definition.
 */
import type { ThinkingMode } from '../model-params'

/** Model capability fields (the capabilities structure of `models-profile.json`). */
export interface ModelCapabilities {
  supports_text_input?: boolean
  supports_text_output?: boolean
  supports_image_input?: boolean
  supports_image_output?: boolean
  supports_audio_input?: boolean
  supports_audio_output?: boolean
  supports_video_input?: boolean
  supports_thinking?: boolean
  supports_function_calling?: boolean
  supports_streaming?: boolean
  supports_json_mode?: boolean
  supports_structured_output?: boolean
  supports_batch?: boolean
  supports_fine_tuning?: boolean
  supports_embeddings?: boolean
  reasoning_effort_levels?: string[]

  [key: string]: boolean | string[] | undefined
}

/** Model metadata (one `models-profile.json` entry; null when the model is not listed). */
export interface ModelMetadata {
  id?: string
  vendor?: string
  display_name?: string
  type?: string
  status?: string
  release_date?: string | null
  knowledge_cutoff?: string | null
  capabilities?: ModelCapabilities
  context_window?: number | null
  max_output_tokens?: number | null
  image_options?: Record<string, unknown> | null

  [key: string]: unknown
}

/**
 * Provider config returned to the renderer.
 *
 * `api_key` is always null on list/read paths: the decrypted key never leaves the main process.
 */
export interface LlmProviderConfig {
  id: number
  name: string
  provider: string
  base_url: string | null
  api_key: string | null
  model: string
  /** Sampling temperature: null = unset, use the provider's best default. */
  temperature: number | null
  max_tokens: number | null
  top_p: number | null
  top_k: number | null
  thinking_mode: ThinkingMode
  /** Reasoning effort: null = unset (no tier parameter is sent); values come from the model profile. */
  reasoning_effort: string | null
  /** Upper bound on total tool calls in a single conversation. */
  max_tool_rounds: number
  extra_config: Record<string, unknown> | null
  metadata: ModelMetadata | null
  is_default: boolean
  is_enabled: boolean
  /** Pin sort value (>0 means pinned, computed by the main process SQL as max+1); ordering only. */
  sort_order: number
  /** Whether pinned (projection of `sort_order > 0`, read directly by the UI toggle). */
  is_pinned: boolean
}

/** Input for create/update (auto-generated fields excluded). */
export interface LlmProviderInput {
  name: string
  provider: string
  base_url?: string | null
  /** Plaintext input, encrypted inside the mapper; an empty value keeps the existing key. */
  api_key?: string | null
  model: string
  /** Sampling params: empty (undefined/null) = not sent, use the provider's best default. */
  temperature?: number | null
  max_tokens?: number | null
  top_p?: number | null
  top_k?: number | null
  thinking_mode?: ThinkingMode
  /** Reasoning effort: empty = unset, no tier parameter is sent. */
  reasoning_effort?: string | null
  max_tool_rounds?: number
  extra_config?: Record<string, unknown> | null
  metadata?: ModelMetadata | null
  is_default?: boolean
  is_enabled?: boolean
  /** Pinned: true → sort_order becomes max+1 in SQL, false → reset to 0. */
  pinned?: boolean
}

/** Item returned by the fetch-models API. */
export interface FetchedModel {
  id: string
  metadata: ModelMetadata | null
}
