import type { MessageBlock, ToolCall } from './types'

/**
 * Tool-card phase machine: applying one tool stream event (`preparing` → `executing` →
 * `completed`) to a renderer block list.
 *
 * Why it is a separate pure module (2026-11-30 production incident): the chat kept showing
 * `plugin_publish · running…` after the tool had returned and the turn continued. Completion used
 * to be a patch that silently did nothing when no open block matched; the event was then lost for
 * good, and a late duplicate `executing`/`preparing` keep-alive could even revive the card. The
 * phase machine also has to survive the workshop's normal flow of **repeated same-name calls**
 * (`plugin_publish` → `plugin_verify` → `plugin_publish`), where call ids from different sources
 * may not agree.
 *
 * Rules implemented here:
 * - identity is the call id when both sides have one; otherwise the existing name+phase fallback;
 * - `completed` closes the matching open block, or appends a completed card when the open block
 *   is gone (a completion is never dropped);
 * - a duplicate completion only patches output/card;
 * - `preparing`/`executing` never duplicate or reopen a call that is already executing/completed.
 *
 * Pure (types only) so the rules are unit-testable offline — the merge runs on every chunk and
 * a wrong rule shows up as permanently wrong cards, not as a crash.
 */

/** Whether a tool block and an incoming event are the same call.
 *
 * Match by callId first; the id from content-block-start and the callId from run.toolCalls come
 * from different sources and may disagree, in which case fall back to name+status: a block with
 * the same name that hasn't completed counts as the same call.
 */
export function isSameToolCall(
  blockTool: Pick<ToolCall, 'id' | 'name' | 'status'>,
  incoming: Pick<ToolCall, 'id' | 'name'>
): boolean {
  if (incoming.id) {
    if (blockTool.id === incoming.id) return true
    // No id yet during preparing, so match by name
    if (!blockTool.id && blockTool.status === 'preparing' && blockTool.name === incoming.name)
      return true
    // Different id but same name and the block hasn't completed: content-block-start and
    // call.callId come from different sources, so fall back to name
    return !!(
      blockTool.id &&
      blockTool.status &&
      blockTool.status !== 'completed' &&
      blockTool.name === incoming.name
    )
  }
  return blockTool.name === incoming.name || blockTool.name === ''
}

/** Placeholder-name fallback: some providers register the first tool block without a tool name
 * (under the placeholder name 'tool'). When executing finds no matching preparing block by name,
 * fold it into the most recent placeholder block and rename it to the real tool name, so that no
 * ghost "tool · building arguments…" block coexists with the real tool block. Returns the index,
 * or -1 if not found. */
export function findPlaceholderPreparingTool(blocks: MessageBlock[]): number {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    if (b.type === 'tool' && b.tool?.status === 'preparing' && b.tool.name === 'tool') return i
  }
  return -1
}

function toolBlock(tool: ToolCall): MessageBlock {
  return { type: 'tool', tool }
}

/** Apply one `preparing` event (the model named the tool and is generating arguments) */
function applyPreparing(blocks: MessageBlock[], incoming: ToolCall): MessageBlock[] {
  // A keep-alive must never duplicate/reopen a call we already track (executing or completed):
  // match by call id when present, by name otherwise.
  const exists = blocks.some(
    (b) =>
      b.type === 'tool' &&
      (incoming.id ? b.tool?.id === incoming.id : b.tool?.name === incoming.name)
  )
  if (exists) return blocks
  return [
    ...blocks,
    toolBlock({
      name: incoming.name,
      input: {},
      output: '',
      status: 'preparing',
      id: incoming.id
    })
  ]
}

/** Apply one `executing` event */
function applyExecuting(blocks: MessageBlock[], incoming: ToolCall): MessageBlock[] {
  const knownIndex = incoming.id
    ? blocks.findIndex((b) => b.type === 'tool' && b.tool?.id === incoming.id)
    : -1
  if (knownIndex >= 0) {
    // A late duplicate `executing` for a completed call must not revive the card
    if (blocks[knownIndex].tool?.status === 'completed') return blocks
    const known = blocks[knownIndex].tool as ToolCall
    const next = [...blocks]
    next[knownIndex] = toolBlock({
      ...known,
      name: incoming.name,
      input: incoming.input,
      output: '',
      status: 'executing',
      id: known.id ?? incoming.id
    })
    return next
  }
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    if (b.type === 'tool' && b.tool?.status === 'preparing' && isSameToolCall(b.tool, incoming)) {
      const next = [...blocks]
      next[i] = toolBlock({
        name: incoming.name,
        input: incoming.input,
        output: '',
        status: 'executing',
        id: b.tool.id ?? incoming.id
      })
      return next
    }
  }
  const placeholderIdx = findPlaceholderPreparingTool(blocks)
  if (placeholderIdx >= 0) {
    const b = blocks[placeholderIdx]
    if (b.type === 'tool' && b.tool) {
      const next = [...blocks]
      next[placeholderIdx] = toolBlock({
        name: incoming.name,
        input: incoming.input,
        output: '',
        status: 'executing',
        id: b.tool.id ?? incoming.id
      })
      return next
    }
  }
  return [
    ...blocks,
    toolBlock({
      name: incoming.name,
      input: incoming.input,
      output: incoming.output,
      status: (incoming.status || 'executing') as ToolCall['status'],
      id: incoming.id
    })
  ]
}

/** Apply one `completed` event: idempotent, never dropped */
function applyCompleted(blocks: MessageBlock[], incoming: ToolCall): MessageBlock[] {
  let targetIndex = incoming.id
    ? blocks.findIndex((b) => b.type === 'tool' && b.tool?.id === incoming.id)
    : -1
  if (targetIndex < 0) {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]
      if (
        b.type === 'tool' &&
        b.tool &&
        b.tool.status !== 'completed' &&
        isSameToolCall(b.tool, incoming)
      ) {
        targetIndex = i
        break
      }
    }
  }
  // No id at all (some providers omit it): an identical duplicate completion is a patch,
  // not a second card — match the same name + output that is already completed.
  if (targetIndex < 0 && !incoming.id) {
    targetIndex = blocks.findIndex(
      (b) =>
        b.type === 'tool' &&
        b.tool?.status === 'completed' &&
        b.tool.name === incoming.name &&
        b.tool.output === incoming.output
    )
  }
  if (targetIndex >= 0) {
    const existing = blocks[targetIndex].tool as ToolCall
    const next = [...blocks]
    next[targetIndex] = toolBlock({
      ...existing,
      name: incoming.name,
      output: incoming.output,
      status: 'completed',
      card: incoming.card ?? existing.card,
      images: incoming.images ?? existing.images
    })
    return next
  }
  return [
    ...blocks,
    toolBlock({
      name: incoming.name,
      input: incoming.input ?? {},
      output: incoming.output,
      status: 'completed',
      id: incoming.id,
      card: incoming.card,
      images: incoming.images
    })
  ]
}

/**
 * Apply one tool event to a block list. Returns a new array (or the same reference when the event
 * is a no-op), mirroring the immutable updates the renderer relies on.
 */
export function mergeToolCall(
  blocks: MessageBlock[],
  incoming: ToolCall,
  status: 'preparing' | 'executing' | 'completed'
): MessageBlock[] {
  if (status === 'completed') return applyCompleted(blocks, incoming)
  if (status === 'preparing') return applyPreparing(blocks, incoming)
  return applyExecuting(blocks, incoming)
}
