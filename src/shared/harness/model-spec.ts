/**
 * Session model selection as a portable `provider:model` spec.
 *
 * A conversation stores the model it uses as `provider:model` on its topic row
 * (`harness_topic.model`), never as the local provider row id: topic rows are part of the synced
 * dataset and may be restored on another machine where provider ids differ. Scheduled tasks and
 * subagent model overrides already use the same spec format, so all three resolve through one
 * rule and a spec recorded in one place keeps the same meaning everywhere.
 *
 * The spec is deliberately resolved against the **enabled** provider list only: a provider that
 * was disabled or deleted must not be used, and the caller falls back to the default model.
 */

/** Minimal provider shape needed to build or resolve a spec. */
export interface ModelSpecProvider {
  id: number
  provider: string
  model: string
}

/** Normalize a stored spec (trim; an empty value becomes null). */
export function normalizeModelSpec(spec: string | null | undefined): string | null {
  const value = (spec ?? '').trim()
  return value ? value : null
}

/** Build a provider's `provider:model` spec; null when either half is empty. */
export function modelSpecOf(
  provider: Pick<ModelSpecProvider, 'provider' | 'model'> | null | undefined
): string | null {
  const providerType = (provider?.provider ?? '').trim()
  const modelName = (provider?.model ?? '').trim()
  return providerType && modelName ? `${providerType}:${modelName}` : null
}

/**
 * Parse a spec into its two halves.
 *
 * Splits on the first colon only (the model name itself may contain colons, e.g. ollama's
 * "qwen2.5:7b"); a malformed spec yields null. Matching is case-insensitive because provider
 * protocols are stored lower-case while user-entered model names are not normalized.
 */
export function parseModelSpec(
  spec: string | null | undefined
): { providerType: string; modelName: string } | null {
  const value = normalizeModelSpec(spec)
  if (!value) return null
  const separator = value.indexOf(':')
  if (separator <= 0) return null
  const providerType = value.slice(0, separator).trim().toLowerCase()
  const modelName = value
    .slice(separator + 1)
    .trim()
    .toLowerCase()
  if (!providerType || !modelName) return null
  return { providerType, modelName }
}

/**
 * Resolve a spec to the matching provider row id (the first match; null when nothing matches).
 *
 * Used by the composer to restore a session's model choice and by the main process to resolve
 * persisted `provider:model` overrides.
 */
export function resolveModelSpecProviderId<T extends ModelSpecProvider>(
  providers: readonly T[],
  spec: string | null | undefined
): number | null {
  const parsed = parseModelSpec(spec)
  if (!parsed) return null
  const match = providers.find(
    (provider) =>
      (provider.provider ?? '').trim().toLowerCase() === parsed.providerType &&
      (provider.model ?? '').trim().toLowerCase() === parsed.modelName
  )
  return match?.id ?? null
}
