/**
 * Context-overflow handling (pure helpers + a process-level "this topic overflowed" marker).
 *
 * Why this exists
 * ---------------
 * Compaction pressure is measured **once, at the start of a turn**, from the previous call's
 * provider token usage. A long tool loop can grow the request far past the window in the middle of
 * a turn, and local gateways often enforce their own budget in a different unit (e.g. UTF-8 bytes
 * plus an output reserve) that the provider's `prompt_tokens` never reflects. When that happens the
 * request is rejected with a 400 whose wording is provider-specific; classifying it as a generic
 * "rejected" error kills the turn and throws away everything it had built.
 *
 * Two pieces live here:
 *  - `isContextOverflowMessage`: recognise those wordings so the error can be recovered instead of
 *    being treated as permanent;
 *  - `planOverflowTrim`: drop the oldest part of the in-memory conversation at a safe boundary
 *    (never splitting a tool call from its results) so the failed call can be retried once.
 *
 * The topic marker lets the next turn force a real checkpoint compaction: the in-memory trim keeps
 * the current turn alive, and the checkpoint makes the *database* history smaller so the next turn
 * does not overflow again.
 */

import type { BaseMessage } from '../../ai/messages'

/**
 * Tool calls of a message, read structurally.
 *
 * Deliberately no `instanceof AIMessage`: this module is unit-tested in plain Node (where the
 * project's extensionless runtime imports do not resolve) and only needs the `tool_calls` field.
 */
function toolCallsOf(message: BaseMessage): unknown[] | null {
  const calls = (message as { tool_calls?: unknown }).tool_calls
  return Array.isArray(calls) ? calls : null
}

/**
 * Provider / gateway wordings meaning "this request exceeds the context budget".
 *
 * Only applied to 4xx responses, so a false positive would merely turn a permanent failure into one
 * recovery attempt; the patterns stay specific to context/token size to avoid matching unrelated
 * 400s (invalid role, bad schema, …).
 */
const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /context[\s_-]?(?:length|window)[\s_-]?(?:exceeded|limit|budget)/i,
  /context budget/i,
  /maximum context/i,
  /exceeds? the (?:maximum )?context/i,
  /prompt is too long/i,
  /too many tokens/i,
  /reduce the length/i,
  /request too large/i,
  /token limit/i,
  /context_length_exceeded/i,
  /CONTEXT_WINDOW_EXCEEDED/,
  // Chinese gateways (wordings escaped as \uXXXX): over-long context / context budget / over context
  /\u4E0A\u4E0B\u6587(?:\u957F\u5EA6|\u7A97\u53E3|\u9884\u7B97)?[^\uFF0C\u3002;\uFF1B]{0,16}(?:\u8D85|\u9650\u5236)/,
  /\u8D85\u51FA[^\uFF0C\u3002;\uFF1B]{0,8}\u4E0A\u4E0B\u6587/
]

/** Whether an error message means the request was rejected because it is over the context budget */
export function isContextOverflowMessage(message: string): boolean {
  if (!message) return false
  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(message))
}

/** UTF-8 byte size of a string (matches byte-oriented gateways; Chinese is 3 bytes per character) */
function textBytes(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

/** UTF-8 byte size of one message's content, counting base64 image data at its real size */
function contentBytes(content: BaseMessage['content']): number {
  if (typeof content === 'string') return textBytes(content)
  if (!Array.isArray(content)) return 0
  let bytes = 0
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'image_url' || part.type === 'image') {
      const raw = (part as { image_url?: unknown }).image_url
      const url =
        typeof raw === 'string'
          ? raw
          : raw && typeof raw === 'object' && typeof (raw as { url?: unknown }).url === 'string'
            ? ((raw as { url: string }).url as string)
            : ''
      bytes += url ? textBytes(url) : 0
      continue
    }
    if (typeof (part as { text?: unknown }).text === 'string') {
      bytes += textBytes((part as { text: string }).text)
      continue
    }
    try {
      bytes += textBytes(JSON.stringify(part))
    } catch {
      // Unserializable block: it cannot be counted meaningfully, skip it.
    }
  }
  return bytes
}

/** UTF-8 byte size of one message, including tool-call arguments */
export function messageByteSize(message: BaseMessage): number {
  let bytes = contentBytes(message.content)
  const toolCalls = toolCallsOf(message)
  if (toolCalls && toolCalls.length > 0) {
    try {
      bytes += textBytes(JSON.stringify(toolCalls))
    } catch {
      // Ignore a non-serializable tool call; the message still has its content weight.
    }
  }
  return bytes
}

/** Result of an overflow trim plan */
export interface OverflowTrimPlan {
  /** Index of the first message to keep (everything before it is dropped, except `pinned`) */
  cutIndex: number
  /** Messages always kept at the front (the original user request, when the cut cannot land on a human boundary) */
  pinned: BaseMessage[]
  /** Number of messages dropped (approximate: pinned messages are re-added) */
  dropped: number
  /** Bytes kept (pinned + suffix) */
  keptBytes: number
  /** Bytes of the full message list */
  totalBytes: number
}

/**
 * Plan an emergency trim of the in-memory conversation.
 *
 * Preferred cut: a **human message**, which guarantees the kept suffix never starts with a tool
 * result whose `tool_calls` were dropped (OpenAI/Anthropic reject such a request with a 400).
 *
 * Fallback (a single-user-message turn with a long tool loop): keep the first user message and cut
 * at the newest assistant message that carries tool calls, so that call and all of its tool results
 * stay together. Dropping from a tool result would orphan it.
 *
 * `targetRatio` is how much of the current byte size to keep (0.5 = drop roughly half). The actual
 * result can keep more when the message boundaries do not divide evenly. Returns null when there is
 * nothing safe to drop.
 */
export function planOverflowTrim(
  messages: BaseMessage[],
  targetRatio = 0.5
): OverflowTrimPlan | null {
  if (messages.length < 2) return null
  const sizes = messages.map(messageByteSize)
  const totalBytes = sizes.reduce((sum, size) => sum + size, 0)
  if (totalBytes <= 0) return null
  const target = Math.max(1, Math.floor(totalBytes * Math.min(0.9, Math.max(0.1, targetRatio))))

  const humanIndices: number[] = []
  let lastToolCallIndex = -1
  let lastSafeTextIndex = -1
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    if (message._getType() === 'human') humanIndices.push(i)
    if (message._getType() === 'ai') {
      const toolCalls = toolCallsOf(message)
      if (toolCalls && toolCalls.length > 0) {
        lastToolCallIndex = i
      } else {
        // A plain assistant text message is a safe cut boundary too: it has no tool result that
        // must follow it.
        lastSafeTextIndex = i
      }
    }
  }

  const suffixBytes = (from: number, pinned: BaseMessage[] = []): number => {
    let sum = 0
    for (const message of pinned) sum += messageByteSize(message)
    for (let i = from; i < sizes.length; i++) sum += sizes[i]
    return sum
  }

  const plan = (cutIndex: number, pinned: BaseMessage[]): OverflowTrimPlan => ({
    cutIndex,
    pinned,
    dropped: Math.max(0, cutIndex - pinned.length),
    keptBytes: suffixBytes(cutIndex, pinned),
    totalBytes
  })
  /** A plan that removes nothing must not be returned: the retried request would be identical */
  const usable = (cutIndex: number, pinned: BaseMessage[]): OverflowTrimPlan | null => {
    const candidate = plan(cutIndex, pinned)
    return candidate.dropped > 0 && candidate.keptBytes < candidate.totalBytes ? candidate : null
  }

  // Ascending index → the first cut that already fits keeps the most history while satisfying the
  // target. Index 0 means "no drop needed" only when the full list already fits; otherwise keep
  // looking at later human messages.
  for (const index of humanIndices) {
    if (suffixBytes(index) > target) continue
    if (index === 0) return null
    return usable(index, [])
  }

  // No human boundary fits (typically: the first turn grew huge inside one tool loop). Keep the
  // first user message and drop everything before the newest assistant tool-call round.
  const pinned = humanIndices.length > 0 ? [messages[humanIndices[0]]] : []
  if (lastToolCallIndex > 0) {
    return usable(lastToolCallIndex, pinned)
  }
  if (lastSafeTextIndex > 0) {
    return usable(lastSafeTextIndex, pinned)
  }
  // Last resort: keep only the newest human message (dropping its predecessors), if that is smaller.
  const lastHuman = humanIndices.length > 0 ? humanIndices[humanIndices.length - 1] : -1
  if (lastHuman > 0) return usable(lastHuman, [])
  return null
}

/** Note prepended to a trimmed request so the model knows why early history is missing */
export const OVERFLOW_TRIM_NOTE =
  'Some earlier messages were omitted automatically because this request exceeded the model context limit. Continue from the most recent state shown below; do not repeat work that is already done.'

/* ── Topic marker: "this topic hit a context overflow, force a checkpoint next turn" ─────────── */

const overflowedTopics = new Set<number>()

/** Remember that a topic needed an emergency trim (the next turn forces compaction) */
export function markTopicOverflow(topicId: number): void {
  if (Number.isFinite(topicId) && topicId > 0) overflowedTopics.add(topicId)
}

/** Whether the topic is currently marked (read-only; used by tests and diagnostics) */
export function hasTopicOverflow(topicId: number): boolean {
  return overflowedTopics.has(topicId)
}

/**
 * Take and clear the marker. The next turn consumes it so it forces exactly one checkpoint
 * compaction; a successful compaction (or a deliberate fallback) clears it.
 */
export function consumeTopicOverflow(topicId: number): boolean {
  if (!overflowedTopics.has(topicId)) return false
  overflowedTopics.delete(topicId)
  return true
}

/** Test hook: forget every marker */
export function clearTopicOverflowMarkers(): void {
  overflowedTopics.clear()
}
