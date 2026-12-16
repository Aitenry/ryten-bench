/**
 * Turn-scoped tool guard notices.
 *
 * The tool-call budget (soft warning at 75%, hard cap at 100%) and the other synthetic guard
 * decisions in agent.ts are scoped to one graph run (= one turn). Their notices are skipped-call
 * results for the model: they are persisted with the transcript so the UI can show what happened,
 * but replaying them into later turns is wrong. The hard-limit notice says "Stop calling tools
 * now"; replaying it made the next turn's model refuse every tool call and repeat "tool call limit
 * reached" (production incident 2026-12-16, topic 151).
 *
 * This module is dependency-free so the agent, history replay and offline tests share the wording
 * and legacy detection in one place.
 */

/** Soft wrap-up warning emitted once near the per-turn tool-call cap (skips that tool call) */
export function softToolCallWarning(totalCalls: number, callLimit: number): string {
  return (
    `You have used ${totalCalls} tool calls in this turn (the per-turn tool call round cap is ` +
    `${callLimit}). If not essential, wrap up now and answer with the information you already have.`
  )
}

/** Hard cap notice emitted when a turn tries to exceed its tool-call budget (skips that tool call) */
export function toolCallLimitReached(callLimit: number): string {
  return (
    `This turn has reached its total limit of ${callLimit} tool calls (the per-turn tool call round ` +
    `cap). Stop calling tools now and answer directly with the information you already have. ` +
    `The cap resets on the next turn.`
  )
}

/**
 * Exact prefixes of the pre-2026-12-16 notices that were persisted without the `turnScoped` marker.
 * Anchored at the start and narrow enough that real tool output is never mistaken for a notice.
 */
const LEGACY_BUDGET_NOTICE_RE =
  /^(?:You have used \d+ tool calls in this conversation, which is a long task\.|This conversation has reached its total limit of \d+ tool calls \(the tool call round cap\)\.)/

export interface TurnScopedToolLike {
  /** Explicit marker written by the current runtime (see ToolCallDetail.turnScoped) */
  turnScoped?: boolean
  /** Tool result text, used to recognise legacy unmarked budget notices */
  output?: string
}

/**
 * Whether a persisted tool block is a turn-scoped guard result that must be excluded from model
 * history replay (the UI still renders it from the transcript).
 */
export function isTurnScopedToolResult(tool: TurnScopedToolLike): boolean {
  if (tool.turnScoped === true) return true
  return typeof tool.output === 'string' && LEGACY_BUDGET_NOTICE_RE.test(tool.output)
}
