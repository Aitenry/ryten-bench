/**
 * Pure showcase-cycle model for the desktop pet.
 *
 * The pet's "Showcase" command (native context menu) cycles through `PET_EXPRESSION_ORDER` every
 * tick and plays a body action every third tick. The arithmetic used to live inline in
 * `usePetMood`; a fractional array index (`index / 3`) made every action step resolve to
 * `undefined`, so the showcase never played its body actions. Keeping the step computation here
 * makes it unit-testable without driving the React hook.
 *
 * Contract: `step` is always advanced by one per tick because the caller uses
 * `(index + 1) % PET_EXPRESSION_ORDER.length`; the action slot is therefore an integer.
 */
import {
  PET_ACTION_ORDER,
  PET_EXPRESSION_ORDER,
  type PetAction,
  type PetExpression
} from '@shared/pet'

/** Number of expression ticks between body actions during the showcase cycle. */
export const SHOWCASE_ACTION_EVERY = 3

/** Body actions used by the showcase (a calm, expressive subset of `PET_ACTION_ORDER`). */
export const SHOWCASE_ACTIONS: readonly PetAction[] = ['bounce', 'flare', 'spin', 'hug']

export interface ShowcaseStep {
  expression: PetExpression
  /** Action to trigger on this tick, or null when the tick is expression-only. */
  action: PetAction | null
}

/**
 * Resolve one showcase tick.
 *
 * @param index zero-based tick index (an integer, advanced once per interval)
 * @throws RangeError when the index is not a non-negative integer (a programming error)
 */
export function showcaseStep(index: number): ShowcaseStep {
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError(`showcase tick index must be a non-negative integer, got ${index}`)
  }
  const expression = PET_EXPRESSION_ORDER[index % PET_EXPRESSION_ORDER.length]
  if (index % SHOWCASE_ACTION_EVERY !== 1) return { expression, action: null }
  const actionIndex = Math.floor(index / SHOWCASE_ACTION_EVERY) % SHOWCASE_ACTIONS.length
  return { expression, action: SHOWCASE_ACTIONS[actionIndex] }
}

/** Whether a runtime value is a known pet action (guards `triggerAction` against stray values). */
export function isPetAction(value: unknown): value is PetAction {
  return typeof value === 'string' && (PET_ACTION_ORDER as readonly string[]).includes(value)
}
