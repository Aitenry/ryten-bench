/**
 * Context-composition allocation shared by the main process (live turn events) and the renderer
 * (persisted usage rows).
 *
 * Providers report the **real** prompt token total but not how it splits between the system
 * prompt, tool schemas and conversation. Both sides therefore persist character weights for those
 * three sections and allocate the real prompt tokens by that share. The result is approximate and
 * the UI prefixes every derived number with "~".
 */

/** Character weights of the three prompt sections */
export interface ContextCharsView {
  systemChars: number
  toolChars: number
  messageChars: number
}

/** Approximate token split of one model call's context */
export interface ContextBreakdownView {
  systemTokens: number
  toolTokens: number
  messageTokens: number
  outputTokens: number
  totalTokens: number
}

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Split `promptTokens` across the three sections by character share, then add the real output.
 * Returns null when there is nothing to split (no prompt tokens or no character weights).
 */
export function allocateContextBreakdown(
  promptTokens: number,
  outputTokens: number,
  chars: ContextCharsView | null | undefined
): ContextBreakdownView | null {
  if (!chars) return null
  const systemChars = nonNegative(chars.systemChars)
  const toolChars = nonNegative(chars.toolChars)
  const messageChars = nonNegative(chars.messageChars)
  const totalChars = systemChars + toolChars + messageChars
  const prompt = nonNegative(promptTokens)
  if (totalChars <= 0 || prompt <= 0) return null
  const output = nonNegative(outputTokens)
  const systemTokens = Math.round((prompt * systemChars) / totalChars)
  const toolTokens = Math.min(
    Math.max(0, prompt - systemTokens),
    Math.round((prompt * toolChars) / totalChars)
  )
  const messageTokens = Math.max(0, prompt - systemTokens - toolTokens)
  return {
    systemTokens,
    toolTokens,
    messageTokens,
    outputTokens: output,
    totalTokens: prompt + output
  }
}
