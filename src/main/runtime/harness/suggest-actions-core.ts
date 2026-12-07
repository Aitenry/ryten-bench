/**
 * Pure logic for `suggest_actions`: validate the optional suggestions and build the confirmation
 * text shown to the model.
 *
 * The chips themselves are rendered by the renderer from the tool input (clicking one only fills
 * the composer); the tool result only tells the model what was displayed. Suggestions are optional
 * shortcuts, not questions: the model must not wait for a pick. Validation and text assembly are
 * split into pure functions for offline testing (length caps, dedupe, item cap, reply fallback).
 */

/** A single optional next-step suggestion (shared by the renderer and the tool) */
export interface SuggestedAction {
  /** Chip text (this is what the user clicks) */
  label: string
  /** Optional one-line description */
  description?: string
  /** Optional: text inserted into the composer after clicking (defaults to label) */
  reply?: string
}

/** Maximum number of suggestions (only the first N are kept so the chip row stays short) */
export const MAX_SUGGESTED_ACTIONS = 4
/** Maximum length of a single label */
export const MAX_SUGGESTION_LABEL_CHARS = 60
/** Maximum length of a single description */
export const MAX_SUGGESTION_DESCRIPTION_CHARS = 160
/** Maximum length of a reply */
export const MAX_SUGGESTION_REPLY_CHARS = 200

/** Texts (provided by i18n according to the UI language) */
export interface SuggestActionsTexts {
  shown: string
  item: string
  hint: string
  empty: string
}

type Format = (template: string, values: Record<string, string | number>) => string

/**
 * Normalize the suggestion list: drop empty labels, dedupe by label, truncate oversized fields, and
 * cap the count.
 *
 * Returns `null` when no usable suggestion remains (the caller returns the "empty" text).
 */
export function normalizeSuggestedActions(raw: unknown): SuggestedAction[] | null {
  if (!Array.isArray(raw)) return null
  const actions: SuggestedAction[] = []
  const seen = new Set<string>()
  for (const candidate of raw) {
    if (typeof candidate !== 'object' || candidate === null) continue
    const item = candidate as Record<string, unknown>
    const label = typeof item.label === 'string' ? item.label.trim() : ''
    if (!label) continue
    const clipped = label.slice(0, MAX_SUGGESTION_LABEL_CHARS)
    if (seen.has(clipped)) continue
    seen.add(clipped)
    const action: SuggestedAction = { label: clipped }
    if (typeof item.description === 'string' && item.description.trim()) {
      action.description = item.description.trim().slice(0, MAX_SUGGESTION_DESCRIPTION_CHARS)
    }
    if (typeof item.reply === 'string' && item.reply.trim()) {
      action.reply = item.reply.trim().slice(0, MAX_SUGGESTION_REPLY_CHARS)
    }
    actions.push(action)
    if (actions.length >= MAX_SUGGESTED_ACTIONS) break
  }
  return actions.length > 0 ? actions : null
}

/** Result text for the model: the list of displayed suggestions plus the non-blocking hint */
export function formatSuggestedActions(
  format: Format,
  texts: SuggestActionsTexts,
  actions: SuggestedAction[]
): string {
  const header = format(texts.shown, { count: String(actions.length) })
  const items = actions.map((action) =>
    format(texts.item, {
      label: action.label,
      description: action.description ? `— ${action.description}` : ''
    })
  )
  return [header, ...items, '', texts.hint].join('\n')
}
