import type { InteractionState, PolicyRule, ToolCapability } from './types'

/**
 * Declarative capability matrix.
 *
 * Rules are evaluated in order; the first match wins. This is the only place where "Plan blocks
 * Goal" is expressed for capability decisions — runtime tool filtering, goal-tool guards, the goal
 * driver and the renderer all consume the resulting policy instead of re-checking stores.
 */

const BASE_CAPABILITIES: readonly ToolCapability[] = [
  'fs.read',
  'fs.write',
  'process.exec',
  'network',
  'state.todo',
  'question',
  // Goal tools stay available outside plan mode, including `create_goal` when no goal exists yet.
  'goal.lifecycle',
  'external'
]

/** Plan mode: exploration only, plus the review tool. */
const PLAN_CAPABILITIES: readonly ToolCapability[] = [
  'fs.read',
  'network',
  'state.todo',
  'question',
  'plan.review'
]

const GOAL_CAPABILITIES: readonly ToolCapability[] = BASE_CAPABILITIES

export const POLICY_MATRIX: readonly PolicyRule[] = [
  {
    id: 'plan',
    when: (state) => state.planActive,
    capabilities: PLAN_CAPABILITIES,
    prompt: (state) =>
      state.goal && state.goal.phase !== 'complete'
        ? ['plan', 'goal', 'interaction']
        : ['plan'],
    canRequestPlan: true
  },
  {
    id: 'goal-active-armed',
    when: (state) => state.goal?.phase === 'active' && state.goal.activation === 'armed',
    capabilities: [...GOAL_CAPABILITIES, 'goal.round'],
    prompt: () => ['goal'],
    canRequestPlan: false
  },
  {
    id: 'goal-open',
    // paused / blocked / active-but-disarmed: the goal exists but no automatic round may run
    when: (state) => state.goal !== null && state.goal.phase !== 'complete',
    capabilities: GOAL_CAPABILITIES,
    prompt: () => ['goal'],
    canRequestPlan: false
  },
  {
    id: 'default',
    when: () => true,
    capabilities: BASE_CAPABILITIES,
    prompt: () => [],
    canRequestPlan: false
  }
]

/** First matching rule. Always returns the final `default` rule. */
export function matchPolicyRule(state: InteractionState): PolicyRule {
  return POLICY_MATRIX.find((rule) => rule.when(state)) ?? POLICY_MATRIX[POLICY_MATRIX.length - 1]
}
