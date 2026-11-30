/**
 * What to keep from a turn that failed mid-stream.
 *
 * A failed turn used to be dropped entirely (`acc.failed` skipped persistence), so a long tool loop
 * that hit an error vanished on reload even though every step had been streamed to the user. The
 * turn is now persisted as an **interrupted** message:
 *
 *  - text / reasoning / memory / compaction blocks are kept (they really were produced);
 *  - tool blocks are kept **only when completed** — a preparing/executing call has no result, and
 *    replaying an assistant `tool_calls` entry without its matching tool result makes the next
 *    provider request fail with a 400 (OpenAI/Anthropic both require the pair);
 *  - sub-agent children follow the same rule;
 *  - one `error` block records why the turn stopped.
 *
 * The error block is display-only: `history.ts` only replays `text` blocks, so the provider's error
 * wording never becomes part of the model's own conversation history.
 */

/** The fields this module inspects; any extra block fields are preserved untouched */
interface SanitizableBlock {
  type: string
  text?: string
  reasoning?: string
  tool?: { status?: string }
  children?: SanitizableBlock[]
}

/** Keep only blocks that can be persisted and replayed safely, then append the error block */
export function sanitizeFailedBlocks<T extends { type: string }>(
  blocks: readonly T[],
  errorMessage: string
): T[] {
  const kept: T[] = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    const loose = block as T & SanitizableBlock
    // Renderer-only transition blocks never belong in the database.
    if (loose.type === 'retrying' || loose.type === 'historyCompacting') continue
    if (loose.type === 'tool') {
      if (loose.tool?.status !== 'completed') continue
      kept.push(block)
      continue
    }
    if (loose.type === 'subAgent' && Array.isArray(loose.children)) {
      kept.push({
        ...block,
        children: sanitizeChildren(loose.children as unknown as T[])
      } as T)
      continue
    }
    kept.push(block)
  }

  // Drop empty text/reasoning fragments (a tool loop can end on an empty delta).
  const meaningful = kept.filter((block) => {
    const loose = block as SanitizableBlock
    if (loose.type === 'text') return Boolean(loose.text && loose.text.trim())
    if (loose.type === 'reasoning') return Boolean(loose.reasoning && loose.reasoning.trim())
    return true
  })

  if (meaningful.some((block) => (block as SanitizableBlock).type === 'error')) return meaningful
  return [...meaningful, { type: 'error', error: errorMessage } as unknown as T]
}

/** Keep completed tool children of a sub-agent block (same pairing rule as the top level) */
function sanitizeChildren<T extends { type: string }>(children: readonly T[]): T[] {
  return children.filter((child) => {
    const loose = child as T & SanitizableBlock
    return loose.type !== 'tool' || loose.tool?.status === 'completed'
  })
}

/**
 * Whether a failed turn produced anything worth a database row. The sanitized list always contains
 * the error block, so this is effectively "always"; keeping the predicate explicit documents the
 * decision and gives callers one place to change it.
 */
export function hasPersistableFailure(blocks: readonly { type: string }[]): boolean {
  return blocks.length > 0
}
