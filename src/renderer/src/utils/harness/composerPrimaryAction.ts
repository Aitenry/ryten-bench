import type { GoalView } from '../../../../shared/harness/types'
import type { ComposerAction } from '../../../../shared/harness/interaction/types'
import {
  resolveComposerAction,
  resolveInteractionPolicy
} from '../../../../shared/harness/interaction/policy'

/**
 * Composer primary-action adapter.
 *
 * The decision itself lives in the shared interaction policy (`shared/harness/interaction`), where
 * Plan and Goal precedence is defined once. This module keeps the renderer-facing name/signature
 * and projects `GoalView` into the minimal interaction goal.
 */
export type ComposerPrimaryAction = ComposerAction

export function resolveComposerPrimaryAction(input: {
  hasContent: boolean
  loading: boolean
  goal: Pick<GoalView, 'phase' | 'activation'> | null
  /** Plan mode is active for the current topic. */
  planActive?: boolean
  /** Plan review is waiting for the user (composer locked). */
  planReviewPending?: boolean
}): ComposerPrimaryAction {
  const state = {
    planActive: input.planActive === true,
    planReviewPending: input.planReviewPending === true,
    goal: input.goal
  }
  return resolveComposerAction({
    state,
    policy: resolveInteractionPolicy(state),
    hasContent: input.hasContent,
    loading: input.loading
  })
}
