import type { Message } from '../../types/harness/types'
import { resolveDialogueId } from './dialogue-id'

/**
 * What "delete this exchange" (the trash button on a message action bar) must remove.
 *
 * A turn is normally a user question plus its assistant answer, but the list can also hold:
 * - an orphan question (no reply: a failed/aborted send), which only has a user row;
 * - an answer whose question sits on an older page, so no user message is adjacent;
 * - live bubbles that still carry renderer temporary ids because the `done` event was missed.
 * The selection is kept pure here so the persistence lookup in the hook cannot silently skip the
 * real row ids (the bug was exactly that: only temporary ids were resolved, so history rows were
 * never deleted and came back on the next load).
 */
export interface ExchangeDeleteTargets {
  /** Indices into the full messages array to remove from the screen */
  indicesToDelete: number[]
  /** Already-persisted dialogue row ids to delete from the database */
  rowIds: number[]
  /** Temporary message ids whose persisted rows must be resolved through the settled-turn index */
  temporaryLookupKeys: string[]
  /** Index of the exchange's question, -1 when it has none in the loaded list */
  userIndex: number
  /** Index of the exchange's answer, -1 for an orphan question */
  assistantIndex: number
}

/** Select the indices and persisted ids involved in deleting the exchange at `msgIndex`. */
export function resolveExchangeDeleteTargets(
  messages: readonly Message[],
  msgIndex: number
): ExchangeDeleteTargets {
  let userIndex = -1
  let assistantIndex = -1
  const indicesToDelete: number[] = []
  const current = messages[msgIndex]
  if (!current) {
    return { indicesToDelete, rowIds: [], temporaryLookupKeys: [], userIndex, assistantIndex }
  }

  if (current.role === 'user') {
    userIndex = msgIndex
    indicesToDelete.push(msgIndex)
    if (messages[msgIndex + 1]?.role === 'assistant') {
      assistantIndex = msgIndex + 1
      indicesToDelete.push(assistantIndex)
    }
  } else {
    if (msgIndex - 1 >= 0 && messages[msgIndex - 1].role === 'user') {
      userIndex = msgIndex - 1
      indicesToDelete.push(userIndex)
    }
    indicesToDelete.push(msgIndex)
    assistantIndex = msgIndex
  }

  // Real rows: history messages and settled turns already carry their row id.
  const rowIds: number[] = []
  for (const index of [userIndex, assistantIndex]) {
    if (index < 0) continue
    const rowId = resolveDialogueId(messages[index])
    if (rowId != null) rowIds.push(rowId)
  }

  // Temporary rows: the main process must map the renderer id to what that turn persisted.
  const temporaryLookupKeys = [assistantIndex, userIndex]
    .filter((index) => index >= 0 && resolveDialogueId(messages[index]) == null)
    .map((index) => messages[index].id)

  return { indicesToDelete, rowIds, temporaryLookupKeys, userIndex, assistantIndex }
}
