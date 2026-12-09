/**
 * Work-state prompt builders: the always-on protocol section (L1) and the per-turn snapshot
 * (L2/L3) that tell the model which long-lived state exists and which tool reads or updates it.
 *
 * Pure by design: no store access, no Electron, no i18n. Callers pass the already-resolved goal,
 * plan-mode flag, todo list, and the exact tool-name set assembled for this turn, so a scoped or
 * routed tool that is not mounted is never named here.
 *
 * @module @ryten-bench/harness/work-state-prompt
 */

import type { GoalView } from './goal'
import type { TodoItem } from './todo-store'

/** Rollout mode: `off` = no work-state text at all, `system` = L1+L2 in the system prompt, `tail` = L1 in the system prompt + L2 prefixed to the user message. */
export type WorkStatePromptMode = 'off' | 'system' | 'tail'

/** Default mode once the tail path has been validated. */
export const DEFAULT_WORK_STATE_PROMPT_MODE: WorkStatePromptMode = 'tail'

/**
 * Process-wide rollout mode. `RYTEN_WORK_STATE_PROMPT` is the emergency override until the
 * setting is exposed in the UI; an unknown value falls back to the default.
 */
let currentMode: WorkStatePromptMode = resolveWorkStatePromptMode(
  typeof process === 'undefined' ? undefined : process.env.RYTEN_WORK_STATE_PROMPT
)

/** Read the current rollout mode. */
export function getWorkStatePromptMode(): WorkStatePromptMode {
  return currentMode
}

/**
 * Override the rollout mode (settings wiring or tests).
 * @param mode - one of the three accepted modes.
 */
export function setWorkStatePromptMode(mode: WorkStatePromptMode): void {
  currentMode = mode
}

/** Process-wide work-state prompt metrics (sizes per turn, L1 changes per topic). */
export interface WorkStateMetrics {
  /** Turns that rendered a work-state prompt decision. */
  turns: number
  /** Number of times a topic's L1 text changed (cache-invalidation signal). */
  sectionChanges: number
  /** Character length of the last rendered L1 section. */
  lastSectionChars: number
  /** Character length of the last rendered L2 snapshot. */
  lastSnapshotChars: number
}

const metrics: WorkStateMetrics = {
  turns: 0,
  sectionChanges: 0,
  lastSectionChars: 0,
  lastSnapshotChars: 0
}
const lastSectionByTopic = new Map<number, string>()

/**
 * Record one rendered decision (called once per turn from the runtime).
 * @param topicId - topic whose section was rendered.
 * @param section - rendered L1 text (empty when nothing applied).
 * @param snapshotChars - rendered L2 length (0 in tail mode, where L2 is built elsewhere).
 * @returns a snapshot of the cumulative metrics.
 */
export function recordWorkStateMetrics(
  topicId: number,
  section: string,
  snapshotChars: number
): WorkStateMetrics {
  metrics.turns += 1
  metrics.lastSectionChars = section.length
  metrics.lastSnapshotChars = snapshotChars
  if (lastSectionByTopic.get(topicId) !== section) {
    metrics.sectionChanges += 1
    lastSectionByTopic.set(topicId, section)
  }
  return { ...metrics }
}

/** Read the cumulative metrics (debug / tests). */
export function getWorkStateMetrics(): WorkStateMetrics {
  return { ...metrics }
}

/** Reset the cumulative metrics and the per-topic section cache (tests, account switch). */
export function resetWorkStateMetrics(): void {
  metrics.turns = 0
  metrics.sectionChanges = 0
  metrics.lastSectionChars = 0
  metrics.lastSnapshotChars = 0
  lastSectionByTopic.clear()
}

/**
 * Resolve a configured mode, falling back to the default for missing or unknown values.
 * @param raw - raw configuration value (environment or settings).
 * @returns a valid mode.
 */
export function resolveWorkStatePromptMode(raw: string | undefined): WorkStatePromptMode {
  const value = (raw ?? '').trim().toLowerCase()
  return value === 'off' || value === 'system' || value === 'tail'
    ? value
    : DEFAULT_WORK_STATE_PROMPT_MODE
}

/** Maximum characters of the L1 section (see the design doc budget table). */
export const MAX_SECTION_CHARS = 900
/** Maximum characters of the L2 snapshot. */
export const MAX_SNAPSHOT_CHARS = 700
/** Maximum characters of a quoted goal objective. */
export const MAX_OBJECTIVE_CHARS = 160
/** Maximum characters of the "next" todo item quoted in a snapshot. */
export const MAX_NEXT_TODO_CHARS = 120

const TODO_TOOLS = ['read_todos', 'write_todos'] as const
const GOAL_TOOLS = ['get_goal', 'update_goal'] as const
const PLAN_TOOL = 'exit_plan_mode'

const SECTION_INTRO =
  'This topic can carry work state that outlives a single turn. Check it before planning and keep it current.'

const TODO_BULLET =
  '- Task list: read it with `read_todos`; replace the whole list with `write_todos` (never a partial update). Leave no item `in_progress` when you finish a turn.'

const GOAL_BULLET =
  '- Goal: read it with `get_goal`; change it with `update_goal` and pass the exact `goal_id` and `revision`. Only a direct user request may edit, pause, or resume a goal.'

const PLAN_BULLET =
  '- Plan mode is active: present the complete plan with `exit_plan_mode` and wait for approval before implementing.'

const SECTION_CLOSING =
  'If the state is missing or stale, fix it with the tool instead of assuming it is gone.'

const SNAPSHOT_HEADING = '## Current work state'
const LIST_TRUNCATION_MARKER =
  '[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]'

/** Named parts a caller can request from {@link buildWorkStateSnapshot}. */
export interface WorkStateSnapshotParts {
  goal?: boolean
  plan?: boolean
  todos?: boolean
}

/** Input of the L1 section decision. */
export interface WorkStateSectionInput {
  /** Current goal of the topic, `null` when none. */
  goal: GoalView | null
  /** Whether plan mode is active for the topic. */
  planActive: boolean
  /** Current writer-authored task list (may be empty). */
  todos: readonly TodoItem[]
  /** Exact tool names assembled for this turn. */
  visibleTools: ReadonlySet<string>
  /** Unattended turn: nobody can approve a plan, so plan guidance is suppressed. */
  nonInteractive: boolean
}

/** Input of the L2/L3 snapshot decision. */
export interface WorkStateSnapshotInput {
  goal: GoalView | null
  planActive: boolean
  todos: readonly TodoItem[]
}

/** Options of {@link buildWorkStateSnapshot}. */
export interface WorkStateSnapshotOptions {
  /** Character cap of the complete snapshot; defaults to {@link MAX_SNAPSHOT_CHARS}. */
  maxChars?: number
  /** Include the clipped todo list instead of counts only (compaction re-injection). */
  includeTodoItems?: boolean
  /** Restrict which parts are emitted; defaults to all parts. */
  parts?: WorkStateSnapshotParts
}

/**
 * Whether this goal still needs the model's attention (active or paused).
 * @param goal - current goal or null.
 * @returns true for an open goal.
 */
function isOpenGoal(goal: GoalView | null): goal is GoalView {
  return goal !== null && (goal.phase === 'active' || goal.phase === 'paused')
}

/**
 * Whether every named tool is visible this turn.
 * @param visibleTools - assembled tool names.
 * @param names - required tool names.
 * @returns true when all are present.
 */
function hasAll(visibleTools: ReadonlySet<string>, names: readonly string[]): boolean {
  return names.every((name) => visibleTools.has(name))
}

/**
 * Clip text to a character budget without splitting a surrogate pair.
 * @param text - source text.
 * @param maxChars - maximum length (including the ellipsis).
 * @returns the original text or a clipped version ending in `…`.
 */
function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const points = Array.from(text)
  if (points.length <= maxChars) return text
  return `${points.slice(0, Math.max(0, maxChars - 1)).join('')}…`
}

/**
 * Build the stable L1 section for the system prompt.
 *
 * The section exists only when at least one work-state tool is mounted. Plan guidance is gated on
 * the mode actually being active (and on an interactive turn); goal guidance is gated on an open
 * goal; the task-list bullet follows tool visibility because the model may create a list at any
 * time.
 *
 * @param input - resolved state and tool visibility.
 * @returns the section text, or `''` when nothing applies.
 */
export function buildWorkStateSection(input: WorkStateSectionInput): string {
  const todoTools = hasAll(input.visibleTools, TODO_TOOLS)
  const goalTools = hasAll(input.visibleTools, GOAL_TOOLS)
  const planTool = !input.nonInteractive && input.visibleTools.has(PLAN_TOOL)
  const showGoal = goalTools && isOpenGoal(input.goal)
  const showPlan = planTool && input.planActive
  if (!todoTools && !showGoal && !showPlan) return ''

  const bullets: string[] = []
  if (todoTools) bullets.push(TODO_BULLET)
  if (showGoal) bullets.push(GOAL_BULLET)
  if (showPlan) bullets.push(PLAN_BULLET)
  const section = ['## Work state', '', SECTION_INTRO, '', ...bullets, '', SECTION_CLOSING].join(
    '\n'
  )
  return clip(section, MAX_SECTION_CHARS)
}

/**
 * Render the goal line of a snapshot.
 * @param goal - current goal.
 * @returns one bullet, or `''` when the goal is absent, blocked, or complete.
 */
function goalLine(goal: GoalView | null): string {
  if (!isOpenGoal(goal)) return ''
  const objective = clip(goal.objective, MAX_OBJECTIVE_CHARS)
  if (goal.phase === 'paused') {
    return `- Goal: paused at round ${goal.roundsStarted}/${goal.maxGoalRounds} — "${objective}". The user must resume it before any further automatic round; do not claim you resumed it yourself.`
  }
  const continuation =
    goal.activation === 'disarmed'
      ? 'automatic continuation is stopped'
      : 'automatic continuation is armed'
  return `- Goal: active (${continuation}), round ${goal.roundsStarted}/${goal.maxGoalRounds} — "${objective}".`
}

/**
 * Render the counts-and-next-item line of a snapshot.
 * @param todos - current list.
 * @returns one bullet, or `''` for an empty list.
 */
function todoSummaryLine(todos: readonly TodoItem[]): string {
  if (todos.length === 0) return ''
  const completed = todos.filter((todo) => todo.status === 'completed').length
  const inProgress = todos.filter((todo) => todo.status === 'in_progress').length
  const pending = todos.length - completed - inProgress
  const counts = [`${completed} completed`]
  if (inProgress > 0) counts.push(`${inProgress} in progress`)
  if (pending > 0) counts.push(`${pending} pending`)
  const next = todos.find((todo) => todo.status !== 'completed')
  const nextText = next
    ? ` Next: "${clip(next.content, MAX_NEXT_TODO_CHARS)}".`
    : ' All items are completed.'
  return `- Task list: ${todos.length} item${todos.length === 1 ? '' : 's'} — ${counts.join(', ')}.${nextText}`
}

/**
 * Render the complete todo list for compaction re-injection.
 * @param todos - current list.
 * @returns heading and numbered items, or an empty array.
 */
function todoListLines(todos: readonly TodoItem[]): string[] {
  if (todos.length === 0) return []
  const completed = todos.filter((todo) => todo.status === 'completed').length
  const lines = [
    `- Task list (${todos.length} items — ${completed} completed, ${todos.length - completed} unfinished):`
  ]
  todos.forEach((todo, index) => {
    lines.push(`  ${index + 1}. [${todo.status}] ${JSON.stringify(todo.content)}`)
  })
  return lines
}

/**
 * Build the per-turn snapshot (L2) or the compaction note (L3).
 *
 * @param input - resolved goal, plan flag, and todo list.
 * @param options - cap, detail level, and selected parts.
 * @returns the snapshot text, or `''` when no selected part exists.
 */
export function buildWorkStateSnapshot(
  input: WorkStateSnapshotInput,
  options: WorkStateSnapshotOptions = {}
): string {
  const maxChars = options.maxChars ?? MAX_SNAPSHOT_CHARS
  const selected = options.parts
  const wantGoal = selected ? selected.goal === true : true
  const wantPlan = selected ? selected.plan === true : true
  const wantTodos = selected ? selected.todos === true : true

  const lines: string[] = []
  if (wantTodos) {
    if (options.includeTodoItems === true) {
      lines.push(...todoListLines(input.todos))
    } else {
      const summary = todoSummaryLine(input.todos)
      if (summary) lines.push(summary)
    }
  }
  if (wantGoal) {
    const goal = goalLine(input.goal)
    if (goal) lines.push(goal)
  }
  if (wantPlan && input.planActive) {
    lines.push('- Plan mode: active — approval is required before implementation.')
  }
  if (lines.length === 0) return ''
  const text = [SNAPSHOT_HEADING, '', ...lines].join('\n')
  if (text.length <= maxChars) return text
  const body = clip(text, Math.max(0, maxChars - LIST_TRUNCATION_MARKER.length - 1))
  return `${body}\n${LIST_TRUNCATION_MARKER}`
}
