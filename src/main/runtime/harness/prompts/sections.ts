import type {
  InteractionState,
  PromptSectionId,
  TurnIntent
} from '../../../../shared/harness/interaction/types'
import { resolveInteractionPolicy } from '../../../../shared/harness/interaction/policy'

/**
 * Centralized model-facing prompts for Plan and Goal.
 *
 * Everything in this module is English (see AGENTS.md: prompts are code-facing text). UI copy is
 * localized separately in the renderer; model instructions must never be assembled from localized
 * chat messages.
 *
 * The section order is owned by the shared interaction policy. This file only renders each section.
 */

export interface PromptBuildInput {
  state: InteractionState
  intent: TurnIntent
}

/** Bump when a section's wording changes; prompt snapshot tests assert this version. */
export const INTERACTION_PROMPT_VERSION = 2

const MAX_OBJECTIVE_CHARS = 600

function clip(text: string, maxChars = MAX_OBJECTIVE_CHARS): string {
  if (text.length <= maxChars) return text
  return `${Array.from(text)
    .slice(0, maxChars - 1)
    .join('')}…`
}

const PLAN_PROMPT = `## Plan mode — approval required

Plan mode is active. This is a hard gate: it overrides any request to start, execute or continue work, including a goal start.

Allowed now:
- Read files, search, inspect the repository and reason about the design.

Forbidden now:
- Creating, editing, deleting or moving files; running mutating shell commands; installing packages; starting long-running work.
- Starting, resuming, arming, pausing, completing or blocking a goal; dispatching or continuing goal rounds.
- Treating a user request such as "start", "execute", "implement" or "start the goal" as plan approval.

Required:
- When the design is complete, call exit_plan_mode with the complete plan (Markdown, starting with a heading).
- If a goal exists, the plan must explain how that goal will be achieved.
- Wait for explicit approval. Only approval ends plan mode; after approval, implement the plan step by step.
- If the user asks for changes, revise the plan and call exit_plan_mode again.
- If the task needs no design, say so and ask the user to leave plan mode; do not implement.`

function goalPrompt(state: InteractionState): string {
  const goal = state.goal
  if (!goal || goal.phase === 'complete') return ''
  const objective = clip((goal.objective ?? '').trim() || '(objective unavailable)')
  const rounds =
    goal.roundsStarted != null && goal.maxGoalRounds != null
      ? `${goal.roundsStarted}/${goal.maxGoalRounds}`
      : 'unknown'
  const continuation =
    goal.activation === 'armed'
      ? 'automatic continuation is armed'
      : 'automatic continuation is stopped'
  const blocked =
    goal.phase === 'blocked' && goal.blockedReason
      ? `\n- Blocking reason: ${clip(goal.blockedReason.message, 300)}`
      : ''

  return `## Goal

Objective: "${objective}"
Phase: ${goal.phase}; ${continuation}; rounds: ${rounds}.${blocked}

Rules:
- Plan-mode gate: while plan mode is active, this goal is paused. Do not start or continue it, do not call update_goal lifecycle actions, and do not claim progress.
- After plan approval, execute the approved plan. Goal auto-continuation may resume only after the approval/implementation turn finishes; it must follow the approved plan.
- Automatic goal rounds are authorized only by a <goal_round> marker.
- create/edit/pause/resume require a direct human request; complete/block rules are in the tool contract. Never claim a lifecycle action succeeded unless update_goal returned ok.`
}

const INTERACTION_PROMPT = `## Plan and goal priority

When both plan mode and a goal exist:
1. Plan mode is the higher-priority gate. The goal stays paused; automatic goal rounds are disabled.
2. The user must first receive and approve a complete plan via exit_plan_mode.
3. Only after approval may the plan be implemented; goal auto-continuation starts after the approval/implementation turn, not before.
4. A "start goal" request, pause or resume does not bypass the plan gate.`

function turnIntentPrompt(input: PromptBuildInput): string {
  const { intent, state } = input
  switch (intent.kind) {
    case 'plan-request':
      return `## This turn

The user requested a plan. Explore and design first; submit the complete plan with exit_plan_mode. Do not implement anything in this turn unless the user approves the plan.`
    case 'plan-approval':
      return `## This turn

The user approved the plan. Implement the approved plan now, step by step. Do not re-submit the same plan unless the user asks for changes.`
    case 'goal-start':
      return state.planActive
        ? `## This turn

The user asked to start the goal. Plan mode still takes precedence: produce a plan with exit_plan_mode instead of executing the goal. A goal start is not plan approval.`
        : `## This turn

The user started the goal. Begin working toward the objective now; use the available tools and do not merely restate the goal.`
    default:
      return ''
  }
}

const SECTION_BUILDERS: Record<PromptSectionId, (input: PromptBuildInput) => string> = {
  plan: () => PLAN_PROMPT,
  goal: (input) => goalPrompt(input.state),
  interaction: () => INTERACTION_PROMPT,
  'turn-intent': (input) => turnIntentPrompt(input)
}

/** Render the ordered prompt sections selected by the shared interaction policy. */
export function buildInteractionPromptSections(input: PromptBuildInput): string[] {
  const policy = resolveInteractionPolicy(input.state, input.intent)
  return policy.promptSections
    .map((id) => SECTION_BUILDERS[id](input))
    .filter((section) => section.trim().length > 0)
}

/** Additional system-prompt text for this turn (empty when no section applies). */
export function buildInteractionSystemPrompt(input: PromptBuildInput): string {
  return buildInteractionPromptSections(input).join('\n\n')
}
