/**
 * Renderer-side alias for the provider DTOs.
 *
 * The shapes themselves live in `src/shared/provider/types.ts` so the main process, the preload
 * bridge and the renderer all typecheck against one definition. This module stays as the
 * renderer's stable import path (`@renderer/types/provider`) so components do not need to know
 * where the DTOs are defined.
 */
export type {
  FetchedModel,
  LlmProviderConfig,
  LlmProviderInput,
  ModelCapabilities,
  ModelMetadata
} from '../../../shared/provider/types'

export type { ThinkingMode } from '../../../shared/model-params'
