import type { Message } from '../../types/harness/types'

/**
 * Resolve a message's dialogue row id in the database.
 *
 * Messages during streaming use temporary ids (user messages `Date.now().toString()`, assistant
 * messages `timestamp_topic_random`); they are **not** `harness_dialogue` row ids, so deleting or
 * linking usage with them would hit nonexistent rows. Therefore: prefer the `dialogueId` returned
 * by the main process; otherwise accept only ids shaped like a small auto-increment integer
 * (timestamps are around 1.7e12 and are always treated as temporary ids).
 */
export function resolveDialogueId(message: Message | undefined): number | null {
  if (!message) return null
  if (typeof message.dialogueId === 'number') return message.dialogueId
  const numeric = Number(message.id)
  return Number.isInteger(numeric) && numeric > 0 && numeric < 1e10 ? numeric : null
}
