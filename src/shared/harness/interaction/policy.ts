import { matchPolicyRule } from './matrix'
import type {
  ComposerAction,
  InteractionPolicy,
  InteractionState,
  PromptSectionId,
  ToolCapability,
  TurnIntent
} from './types'

/** Stable prompt order (the registry appends sections in this order). */
const PROMPT_ORDER: readonly PromptSectionId[] = ['plan', 'goal', 'interaction', 'turn-intent']

/**
 * Resolve the single policy used by main and renderer.
 *
 * The matrix supplies capabilities/prompt sections; this function adds two cross-cutting rules:
 *  - plan mode is an absolute gate (no write/exec/goal capability even if a rule forgets to deny it);
 *  - explicit plan/goal-start turn intents add the turn-intent prompt section.
 */
export function resolveInteractionPolicy(
  state: InteractionState,
  intent: TurnIntent = { kind: 'chat' }
): InteractionPolicy {
  const rule = matchPolicyRule(state)
  const capabilities = new Set<ToolCapability>(rule.capabilities)
  const sections = new Set<PromptSectionId>(rule.prompt(state))

  if (state.planActive) {
    // Hard invariant: plan mode is the higher-priority gate. Keep this in one place so a future
    // matrix edit cannot accidentally allow execution before the plan is approved.
    capabilities.delete('fs.write')
    capabilities.delete('process.exec')
    capabilities.delete('external')
    capabilities.delete('goal.lifecycle')
    capabilities.delete('goal.round')
  }

  if (
    intent.kind === 'plan-request' ||
    intent.kind === 'plan-approval' ||
    intent.kind === 'goal-start'
  ) {
    sections.add('turn-intent')
  }

  return {
    allowedCapabilities: capabilities,
    promptSections: PROMPT_ORDER.filter((id) => sections.has(id)),
    // Tool availability and composer semantics are different questions: `create_goal` must stay
    // available with no goal, while "start goal" only makes sense for an existing open goal.
    canStartGoal:
      capabilities.has('goal.lifecycle') &&
      !state.planActive &&
      state.goal != null &&
      state.goal.phase !== 'complete',
    canRunGoalRound: capabilities.has('goal.round') && !state.planActive,
    canCallGoalLifecycle: capabilities.has('goal.lifecycle') && !state.planActive,
    canRequestPlan: rule.canRequestPlan
  }
}

/** Whether a tool capability is allowed by the resolved policy. */
export function isCapabilityAllowed(
  policy: InteractionPolicy,
  capability: ToolCapability
): boolean {
  return policy.allowedCapabilities.has(capability)
}

/**
 * Composer primary action, derived from interaction policy plus the live composer/turn state.
 *
 * Plan mode with a paused goal offers **start-plan** (not a dead start-goal); plan review locks the
 * composer; an armed goal offers pause.
 */
export function resolveComposerAction(input: {
  state: InteractionState
  policy: InteractionPolicy
  hasContent: boolean
  loading: boolean
}): ComposerAction {
  const { state, policy, hasContent, loading } = input
  if (state.planReviewPending) return 'locked'
  if (hasContent) return 'send'
  // An armed goal owns the empty-composer button even while its round is running: pause must be
  // available at exactly that moment.
  if (policy.canRunGoalRound) return 'pause-goal'
  if (loading) return 'stop'
  if (state.planActive) {
    // A planning turn needs an open goal (its objective); with no goal the user should type a
    // request, and a completed goal cannot be planned again.
    return state.goal != null && state.goal.phase !== 'complete' && policy.canRequestPlan
      ? 'start-plan'
      : 'send'
  }
  if (policy.canStartGoal) return 'start-goal'
  return 'send'
}
