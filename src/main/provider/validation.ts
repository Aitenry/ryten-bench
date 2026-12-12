/**
 * Server-side validation of provider create/update IPC payloads (SHELL-01).
 *
 * The settings form validates its own fields first, but the preload bridge is reachable from
 * devtools and from future callers, and the database columns are nullable/unbounded, so invalid
 * rows used to be persisted (empty identity fields, temperature 999, max_tokens -1). This module is
 * the single source of truth for the rules; the IPC layer rejects with a readable message and the
 * batch-create path filters invalid entries instead of throwing.
 *
 * Deliberately dependency-free (no electron / no i18n): the rules are unit-tested directly.
 */
import type { LlmProviderInput } from '../../shared/provider/types'

/** Maximum length of the user-visible identity strings (name / model / provider id). */
export const PROVIDER_TEXT_MAX_LENGTH = 200

/** Sampling ranges documented for the settings page ("advanced configuration"). */
export const TEMPERATURE_RANGE = { min: 0, max: 2 } as const
export const TOP_P_RANGE = { min: 0, max: 1 } as const

/**
 * Provider / protocol identifier grammar.
 *
 * The settings presets use lowercase slugs (`openai`, `google-genai`, `aws-bedrock`, …), and the
 * "custom provider" flow deliberately lets the user name their own endpoint id (the renderer
 * enforces `^[a-z0-9-]+$` there), so a closed preset allowlist would reject valid custom providers.
 * Unknown ids still fall back to the OpenAI-compatible protocol in `provider/service.ts`, which is
 * the documented behaviour. The grammar below is what makes a row usable; it also keeps historical
 * rows (e.g. `google`, `vertexai`, `mistralai`) editable.
 */
export const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/i

/** True when the value is a usable provider identifier (trimmed, non-empty, slug-shaped). */
export function isValidProviderId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= PROVIDER_TEXT_MAX_LENGTH &&
    PROVIDER_ID_PATTERN.test(value.trim())
  )
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Identity field: required non-empty trimmed string within the length bound. */
function checkRequiredText(
  errors: string[],
  field: 'name' | 'model',
  value: unknown
): void {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${field} must be a non-empty string`)
    return
  }
  if (value.trim().length > PROVIDER_TEXT_MAX_LENGTH) {
    errors.push(`${field} must be at most ${PROVIDER_TEXT_MAX_LENGTH} characters`)
  }
}

/** Sampling value: absent means "use the provider default"; present must satisfy the range. */
function checkOptionalNumber(
  errors: string[],
  field: 'temperature' | 'top_p',
  value: unknown,
  range: { min: number; max: number }
): void {
  if (value === undefined || value === null) return
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(`${field} must be a finite number between ${range.min} and ${range.max}`)
    return
  }
  if (value < range.min || value > range.max) {
    errors.push(`${field} must be between ${range.min} and ${range.max}`)
  }
}

function checkOptionalInteger(
  errors: string[],
  field: 'top_k' | 'max_tokens' | 'max_tool_rounds',
  value: unknown,
  min: number
): void {
  if (value === undefined || value === null) return
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    errors.push(`${field} must be ${min === 0 ? 'a non-negative integer' : 'a positive integer'}`)
    return
  }
  if (value < min) {
    errors.push(`${field} must be ${min === 0 ? 'a non-negative integer' : 'a positive integer'}`)
  }
}

/**
 * Validate the fields the settings form submits on create. Unknown extra fields are ignored
 * (the DTO carries more optional columns than this module validates).
 */
export function validateProviderCreateInput(input: unknown): string[] {
  const errors: string[] = []
  if (!isObject(input)) return ['provider input must be an object']

  checkRequiredText(errors, 'name', input.name)
  if (typeof input.provider !== 'string' || input.provider.trim() === '') {
    errors.push('provider must be a non-empty identifier')
  } else if (!isValidProviderId(input.provider)) {
    errors.push(
      'provider must contain only letters, digits and dashes (max 64 characters), e.g. "openai"'
    )
  }
  checkRequiredText(errors, 'model', input.model)

  checkOptionalNumber(errors, 'temperature', input.temperature, TEMPERATURE_RANGE)
  checkOptionalNumber(errors, 'top_p', input.top_p, TOP_P_RANGE)
  checkOptionalInteger(errors, 'top_k', input.top_k, 0)
  checkOptionalInteger(errors, 'max_tokens', input.max_tokens, 1)
  checkOptionalInteger(errors, 'max_tool_rounds', input.max_tool_rounds, 1)
  return errors
}

/** Validate a provider id received from the renderer (update / delete style calls). */
export function validateProviderId(id: unknown): string[] {
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) {
    return ['provider id must be a positive integer']
  }
  return []
}

/**
 * Validate an update patch. Only fields present in the patch are checked, so partial updates
 * (e.g. the composer switching `reasoning_effort`) stay valid; an empty patch is allowed and is
 * reported as a no-op by the mapper.
 */
export function validateProviderUpdateInput(updates: unknown): string[] {
  if (!isObject(updates)) return ['provider update must be an object']
  const errors: string[] = []

  if (updates.name !== undefined) checkRequiredText(errors, 'name', updates.name)
  if (updates.provider !== undefined) {
    if (typeof updates.provider !== 'string' || updates.provider.trim() === '') {
      errors.push('provider must be a non-empty identifier')
    } else if (!isValidProviderId(updates.provider)) {
      errors.push(
        'provider must contain only letters, digits and dashes (max 64 characters), e.g. "openai"'
      )
    }
  }
  if (updates.model !== undefined) checkRequiredText(errors, 'model', updates.model)

  checkOptionalNumber(errors, 'temperature', updates.temperature, TEMPERATURE_RANGE)
  checkOptionalNumber(errors, 'top_p', updates.top_p, TOP_P_RANGE)
  checkOptionalInteger(errors, 'top_k', updates.top_k, 0)
  checkOptionalInteger(errors, 'max_tokens', updates.max_tokens, 1)
  checkOptionalInteger(errors, 'max_tool_rounds', updates.max_tool_rounds, 1)
  return errors
}

/** True when batch-create may insert the input (same rules as single create, used to skip rows). */
export function isInsertableProviderInput(input: unknown): input is LlmProviderInput {
  return validateProviderCreateInput(input).length === 0
}

/**
 * Normalize the identity strings before persistence: the renderer trims them, and a direct bridge
 * caller must not be able to store `" openai "` (which would dispatch as an unknown protocol).
 * Only present fields are touched, so this is safe for partial update patches.
 */
export function normalizeProviderInput<T extends Partial<LlmProviderInput>>(input: T): T {
  const normalized: Partial<LlmProviderInput> = { ...input }
  if (typeof normalized.name === 'string') normalized.name = normalized.name.trim()
  if (typeof normalized.provider === 'string') normalized.provider = normalized.provider.trim()
  if (typeof normalized.model === 'string') normalized.model = normalized.model.trim()
  return normalized as T
}
