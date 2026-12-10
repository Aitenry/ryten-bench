/**
 * Cross-process interaction model for the two long-lived modes: Plan and Goal.
 *
 * These types are pure data: they contain no Electron/store/React dependency, so the main process
 * (prompt assembly, tool gating, goal driver) and the renderer (composer primary action) can share
 * one source of truth. `GoalView` is structurally compatible with {@link InteractionGoal}.
 */

export type GoalPhase = 'active' | 'paused' | 'blocked' | 'complete'

/** Minimal goal projection needed by interaction policy decisions and prompt rendering. */
export interface InteractionGoal {
  phase: GoalPhase
  activation: 'armed' | 'disarmed'
  objective?: string
  roundsStarted?: number
  maxGoalRounds?: number
  blockedReason?: { code: string; message: string }
}

/** Resolved Plan/Goal state for one request. */
export interface InteractionState {
  /** Persisted plan-mode flag for the topic. */
  planActive: boolean
  /** Plan review question is currently waiting for the user. */
  planReviewPending: boolean
  /** Current goal, or null when the topic has none. */
  goal: InteractionGoal | null
}

/**
 * Why this turn was started.
 *
 * `source` on the stream layer describes transport (queue/schedule); this intent describes the
 * user-facing operation so prompt assembly and policy never have to infer it from message text.
 */
export type TurnIntent =
  | { kind: 'chat' }
  | { kind: 'plan-request' }
  | { kind: 'plan-approval' }
  | { kind: 'goal-start' }
  | { kind: 'goal-round' }
  | { kind: 'queue' }
  | { kind: 'schedule' }

/** What the model is allowed to do in the current interaction state. */
export type ToolCapability =
  | 'fs.read'
  | 'fs.write'
  | 'process.exec'
  | 'network'
  | 'state.todo'
  | 'question'
  | 'plan.review'
  | 'goal.lifecycle'
  | 'goal.round'
  /** Plugin/MCP tools whose read/write nature is unknown: denied while plan mode gates work. */
  | 'external'

/** Prompt fragments, assembled in this order by the main-process registry. */
export type PromptSectionId = 'plan' | 'goal' | 'interaction' | 'turn-intent'

/** What the composer's single primary button means. */
export type ComposerAction =
  | 'send'
  | 'stop'
  | 'pause-goal'
  | 'start-goal'
  | 'start-plan'
  | 'locked'

/** One row of the declarative policy matrix. */
export interface PolicyRule {
  id: string
  when: (state: InteractionState) => boolean
  capabilities: readonly ToolCapability[]
  prompt: (state: InteractionState) => readonly PromptSectionId[]
  canRequestPlan: boolean
}

export interface InteractionPolicy {
  allowedCapabilities: ReadonlySet<ToolCapability>
  promptSections: readonly PromptSectionId[]
  /** Goal may be started/resumed (goal lifecycle capability). */
  canStartGoal: boolean
  /** Goal auto-continuation rounds may be dispatched. */
  canRunGoalRound: boolean
  /** Goal lifecycle tools may be called at all (the tool layer still checks human authority). */
  canCallGoalLifecycle: boolean
  /** A planning turn may be requested from the composer. */
  canRequestPlan: boolean
}
