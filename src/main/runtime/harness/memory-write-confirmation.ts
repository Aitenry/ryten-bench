/**
 * Which Mnemon tool calls are durable memory writes that the user must confirm.
 *
 * Consent is decided by the user through the approval dialog (see `permission-gate.ts`), never by
 * matching the user's wording: any phrasing works, and a write always waits for an explicit
 * "allow". This module only answers "does this call need a dialog, and what should it show" — plain
 * logic, asserted offline.
 */

/** Tools whose writes are durable memory (injected into future turns or recalled across sessions). */
const MEMORY_WRITE_TOOLS = new Set(['memory_hot', 'memory_remember'])

/** Whether this tool writes durable memory and therefore needs the user's approval. */
export function isMemoryWriteTool(toolName: string): boolean {
  return MEMORY_WRITE_TOOLS.has(toolName)
}

/** Longest preview shown in the approval dialog. */
const MAX_PREVIEW_CHARS = 400

/**
 * Returns the text to show in the approval dialog, or null when the call needs no confirmation:
 * a removal (cleanup of existing entries), an unsupported action, or an empty payload.
 */
export function memoryWriteConfirmation(
  toolName: string,
  args: Record<string, unknown>
): string | null {
  if (!MEMORY_WRITE_TOOLS.has(toolName)) return null
  // Replacing/removing needs a locator; only add and replace introduce new durable content.
  if (toolName === 'memory_hot' && args.action !== 'add' && args.action !== 'replace') return null

  const content = typeof args.content === 'string' ? args.content.trim() : ''
  if (!content) return null
  const previous = typeof args.old_text === 'string' ? args.old_text.trim() : ''
  const preview = previous ? `${previous} → ${content}` : content
  return preview.length > MAX_PREVIEW_CHARS ? `${preview.slice(0, MAX_PREVIEW_CHARS)}…` : preview
}
