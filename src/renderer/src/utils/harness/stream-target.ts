import type { Message } from '../../types/harness/types'

/**
 * Stream-target helpers shared by the live stream listener (useHarnessHandlers).
 *
 * Background (2026-11-28, production topic 6): a whole turn streamed in the main process
 * (155 blocks / 1107 characters persisted as dialogue 98) while the renderer kept showing
 * "generating…" — not one chunk reached the bubble. The listener silently discarded every batch
 * because the session cache / the target message had disappeared in the meantime, and there was no
 * way back: `applyChunkToMessages` only maps over existing messages, so an unknown id is a no-op.
 *
 * The three rules below make that path fail loud and self-healing instead of silently empty:
 *  - the target bubble is created when missing, so a batch always has somewhere to land;
 *  - "nothing on this card yet" is a single predicate shared by the stream path and the done path;
 *  - the done path can fill an empty card from the persisted dialogue row (the content is never
 *    lost — it is in the database, the renderer just failed to render it live).
 */

/**
 * Merge the persisted dialogue row into an empty live message (self-heal after a lost stream).
 *
 * Only an empty card is replaced: if any chunk did arrive, the live (already streamed) content is
 * authoritative and the row must not overwrite it.
 */
export function applySettledDialogue(
  messages: Message[],
  targetId: string,
  row: { id: number; content: string; blocks: string | null },
  /**
   * Optional block normalizer applied to the persisted blocks before mounting them (the caller
   * passes `closeInProgressToolBlocks`: a row written by an aborted turn may still hold a card in
   * preparing/executing). Kept as a callback so this module stays dependency-free and unit-testable
   * in plain Node.
   */
  normalizeBlocks?: (blocks: Message['blocks']) => Message['blocks']
): Message[] {
  let blocks: Message['blocks'] = []
  if (row.blocks) {
    try {
      const parsed: unknown = JSON.parse(row.blocks)
      if (Array.isArray(parsed)) {
        const loaded = parsed as Message['blocks']
        // A row persisted by an aborted turn may still carry a card in preparing/executing; the
        // turn is over (this path only runs for a settled row), so close those cards.
        blocks = normalizeBlocks ? normalizeBlocks(loaded) : loaded
      }
    } catch {
      blocks = []
    }
  }
  return messages.map((message) =>
    message.id === targetId && isEmptyAssistantCard(message)
      ? { ...message, content: row.content, blocks, dialogueId: row.id, loading: false }
      : message
  )
}

/**
 * Append the streaming target bubble when it is not in the list.
 *
 * Used before applying a chunk batch: without it, a missing target makes `applyChunkToMessages`
 * a silent no-op and the whole turn stays invisible.
 */
export function ensureStreamTarget(
  messages: Message[],
  targetId: string,
  timestamp = Date.now()
): Message[] {
  if (messages.some((message) => message.id === targetId)) return messages
  const placeholder: Message = {
    id: targetId,
    role: 'assistant',
    content: '',
    blocks: [],
    timestamp,
    toolCalls: [],
    loading: true
  }
  return [...messages, placeholder]
}

/**
 * Whether an assistant card has nothing to show yet (still empty while the turn settles).
 *
 * Text / reasoning / tool calls / blocks are all checked: a card holding only tool or sub-agent
 * blocks is *not* empty and must never be replaced by the "generating…" placeholder.
 */
export function isEmptyAssistantCard(message: Message | undefined): boolean {
  if (!message) return false
  if (message.role !== 'assistant') return false
  return (
    !message.content &&
    !message.reasoning_content &&
    (message.blocks?.length ?? 0) === 0 &&
    (message.toolCalls?.length ?? 0) === 0
  )
}

/** Persisted dialogue row ids of one turn (the shape carried by the `done` event) */
export interface TurnDialogueRowIds {
  userDialogueId?: number | null
  assistantDialogueId?: number | null
  segments?: { messageId: string; dialogueId?: number | null }[]
}

/**
 * Write a settled turn's database row ids onto its two live messages: the answer bubble and the
 * question directly above it.
 *
 * Why the target id and not the `loading` flag: pressing stop and a stream error both clear
 * `loading` before `done` arrives. The old handler located the pair through "the last loading
 * message", found nothing, and left both bubbles on their temporary renderer ids. "Delete this
 * exchange" then had no row id to delete: the bubbles disappeared from the screen while the rows
 * stayed in the database and came back on the next load — only an app restart (which reloads them
 * with real ids) made deleting work again. The streaming target id is fixed for the whole turn, so
 * it survives every early settle.
 *
 * The question is found by walking back from the answer: it is the nearest user message before
 * it, which is exactly the exchange the user sees (and what "delete this exchange" removes).
 *
 * Returns the same array when the target is no longer mounted (the user deleted it while the turn
 * was finishing) or when there is nothing new to attach.
 */
export function attachTurnDialogueIds(
  messages: Message[],
  targetId: string,
  ids: TurnDialogueRowIds
): Message[] {
  const targetIndex = messages.findIndex((message) => message.id === targetId)
  if (targetIndex < 0) return messages
  let userIndex = -1
  for (let i = targetIndex - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') {
      userIndex = i
      break
    }
  }
  // A per-segment id wins: with interjections one assistant row exists per segment, and the
  // assistant-level id only names the last one.
  const assistantId =
    ids.segments?.find((segment) => segment.messageId === targetId)?.dialogueId ??
    ids.assistantDialogueId ??
    null
  if (assistantId == null && ids.userDialogueId == null) return messages
  return messages.map((message, index) => {
    if (index === targetIndex && assistantId != null) {
      return { ...message, dialogueId: assistantId }
    }
    if (index === userIndex && ids.userDialogueId != null) {
      return { ...message, dialogueId: ids.userDialogueId }
    }
    return message
  })
}

