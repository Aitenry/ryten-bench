import type { TodoItem, TodoStore } from './todo-store'

/**
 * Close-out convergence for the conversation todo list (write_todos) — the fallback for
 * "no item stays in progress once this turn ends".
 *
 * Why it is needed: the list is written by the model itself, and its final write is unreliable.
 * Instance from 2026-09-18: all six items were finished and the answer was delivered, yet the
 * last write_todos still left one item in_progress, so the card was stuck forever at
 * "5/6 completed · 1 in progress"; it is even more visible under goal auto-continuation — the
 * final round marks the goal complete, but nobody closes out that remaining item (user,
 * 2026-09-23: "the task is clearly done, but the page still shows one last task unfinished").
 *
 * Two criteria, in order:
 *   1. An **interrupted** turn (the user stopped it, or the stream / model failed) is closed out
 *      immediately: no round is coming (a pending question is settled by the interruption and the
 *      goal is disarmed by the caller). Its in-progress items are paused back to pending, not
 *      marked completed — the work is not known to be done;
 *   2. Otherwise: **will another round take over this list after the current turn**?
 *      - Yes (goal active + armed, the driver is about to dispatch the next round) → leave it
 *        alone, the list is left to the model to keep maintaining;
 *      - No (normal user turn end, goal completed/blocked/disarmed, round limit) → close it out.
 *        A normal end trusts the model's last write and marks in-progress items completed (the
 *        2026-09-18 fallback for a forgotten final status).
 *
 * Close-out only touches this in-process cache (nothing is persisted), so the model's planning
 * ability is unaffected (the next write_todos overwrites the whole list anyway).
 */

/**
 * External facts needed for the decision (all injected by the caller: this module touches no DB,
 * goal storage or question service)
 */
export interface CloseOutSources {
  /**
   * Whether the turn was stopped by the user or ended in a model/stream failure.
   *
   * An interrupted turn has no next round taking the list over, so it must be closed out even when
   * it was a goal round or a question was open (both are settled by the interruption). Its
   * in-progress items are paused, not marked completed (see CloseOutMode).
   */
  interrupted: boolean
  /**
   * Whether this turn was taken over by the goal auto-continuation driver (source === 'goal-round')
   */
  isGoalRound: boolean
  /**
   * Whether the topic's goal will still auto-continue another round (active + armed, under the
   * round cap)
   */
  goalWillContinue: () => Promise<boolean>
  /**
   * Whether the topic has a question waiting for an answer (the model is waiting for the user, so
   * the task is genuinely still mid-flight)
   */
  hasPendingQuestion: () => boolean
}

/**
 * Close-out decision: whether to close out, and if not, why (the reason goes to the log so it is
 * easy to trace why the card was not closed)
 */
export type CloseOutDecision =
  | { close: true }
  | { close: false; reason: 'pending-question' | 'goal-continues' | 'deadline' }

/**
 * Close-out decision (pure logic + two async queries, no side effects; the fixture
 * tests/manual/verify-todo-closeout.mjs runs the real code directly).
 *
 * An interrupted turn takes priority: the user stopped it or the stream failed, so nothing will
 * take the list over (a pending question is settled by the interruption and a goal is disarmed by
 * the caller), and leaving an in-progress item behind would show a spinner nothing is driving.
 *
 * A pending question then takes priority over goal continuation: while the model has a question
 * open, no close-out happens on any round — it is waiting for the user's answer, so the task is
 * genuinely unfinished.
 */
export async function decideCloseOutOnTurnEnd(sources: CloseOutSources): Promise<CloseOutDecision> {
  if (sources.interrupted) return { close: true }
  if (sources.hasPendingQuestion()) return { close: false, reason: 'pending-question' }
  if (sources.isGoalRound && (await sources.goalWillContinue())) {
    return { close: false, reason: 'goal-continues' }
  }
  return { close: true }
}

/** Close-out result: completion counts after convergence (null when nothing was written) */
export interface CloseOutResult {
  /** Number of "in progress" items handled by this run */
  closed: number
  /** Number of completed items in the list after convergence */
  completed: number
  /** Total number of items in the list */
  total: number
}

/**
 * How a still-in-progress item is settled at turn end:
 *
 * - `complete` — the turn ended normally, so the model's last write is trusted: mark it completed
 *   (the long-standing fallback for "the work is clearly done but the last write_todos forgot the
 *   final status");
 * - `pause` — the user stopped the turn or the stream failed: the work is **not** known to be done,
 *   so the item goes back to pending (no spinner, no false "completed").
 */
export type CloseOutMode = 'complete' | 'pause'

/**
 * Settle items still in in_progress at turn end (returns null when there are none, so no extra
 * broadcast is produced).
 *
 * Writes go through store.set, so onChange fires as usual → the harness-todos-updated broadcast,
 * and the task card above the composer reflects the new state. The write never reveals a list that
 * a new turn already hid: in that case it updates the stored list silently, and only the next
 * `write_todos` puts the card back.
 */
export function closeOutInProgress(
  store: TodoStore,
  topicId: number,
  mode: CloseOutMode = 'complete'
): CloseOutResult | null {
  const todos = store.get(topicId)
  const running = todos.filter((t) => t.status === 'in_progress')
  if (running.length === 0) return null
  const closed: TodoItem[] = todos.map((t) =>
    t.status === 'in_progress'
      ? {
          ...t,
          status: mode === 'pause' ? ('pending' as const) : ('completed' as const),
          activeForm: undefined
        }
      : t
  )
  store.set(topicId, closed, { reveal: false })
  return {
    closed: running.length,
    completed: closed.filter((t) => t.status === 'completed').length,
    total: closed.length
  }
}
