/**
 * Pure renderer-side logic for the `suggest_actions` tool (no React / electron dependencies, so it
 * is easy to unit test).
 *
 * Current behavior (user decision 2026-12-07): suggestions are rendered as chips **under every
 * assistant reply**, not as a single prefill bar above the composer. Clicking a chip only fills the
 * composer; the user reviews and sends the message themselves. This module decides which
 * suggestion group a message owns and what text each chip inserts.
 *
 * `propose_action` is the legacy tool name; persisted conversations still use it, so the renderer
 * accepts both names and keeps rendering their chips.
 */

export interface ProposalActionItem {
  label: string
  description?: string
  reply?: string
}

/** The suggestion group rendered under one assistant message (its last completed tool call) */
export interface MessageProposalView {
  /** Stable key: tool id + message id + block index (survives reloads and replay) */
  key: string
  actions: ProposalActionItem[]
}

/** Minimal block shape (only what the decision needs, so tests don't depend on the full Message type) */
export interface ProposalBlockLike {
  type?: string
  tool?: {
    name?: string
    status?: string
    id?: string
    input?: unknown
  }
}

/** Current tool name plus the legacy name kept by persisted conversations */
const SUGGESTION_TOOL_NAMES = new Set(['suggest_actions', 'propose_action'])

/** Whether a tool block belongs to the suggestion feature (current or legacy name) */
export function isSuggestionToolName(name: string | undefined): boolean {
  return name != null && SUGGESTION_TOOL_NAMES.has(name)
}

function normalizeActions(raw: unknown): ProposalActionItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (action): action is ProposalActionItem =>
        typeof action === 'object' &&
        action !== null &&
        typeof (action as { label?: unknown }).label === 'string' &&
        ((action as { label: string }).label ?? '').trim().length > 0
    )
    .map((action) => ({
      label: action.label.trim(),
      description:
        typeof action.description === 'string' && action.description.trim()
          ? action.description.trim()
          : undefined,
      reply:
        typeof action.reply === 'string' && action.reply.trim() ? action.reply.trim() : undefined
    }))
    .slice(0, 4)
}

/**
 * Find the suggestion group owned by one assistant message.
 *
 * Only the **last** suggestion tool call in the message is considered: an earlier one is stale once
 * the model offers a newer set. A block that is still running (or completed with no usable actions)
 * yields no suggestion group, so no chips are shown for it.
 */
export function findMessageProposal(
  messageId: string,
  blocks: readonly ProposalBlockLike[]
): MessageProposalView | null {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const tool = blocks[index].tool
    if (!tool || !isSuggestionToolName(tool.name)) continue
    if ((tool.status ?? 'completed') !== 'completed') return null
    const input = (tool.input ?? {}) as { actions?: unknown }
    const actions = normalizeActions(input.actions)
    if (actions.length === 0) return null
    return {
      key: `${tool.id ?? 'no-id'}:${messageId}:${index}`,
      actions
    }
  }
  return null
}

/** Text inserted into the composer when an action is clicked: `reply` when present, else `label` */
export function proposalActionText(action: ProposalActionItem): string {
  const reply = action.reply?.trim()
  return reply || action.label.trim()
}
