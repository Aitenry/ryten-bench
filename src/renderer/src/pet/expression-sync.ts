/**
 * Host ↔ model expression reconciliation.
 *
 * Model packages may change the face while an action plays and restore "the expression that was
 * active when the action started" when it ends (the package contract). That captured value can be
 * older than the host's current one: an idle action that started during the 2.4 s completion
 * `sparkle` restores `sparkle` **after** the host has gone back to `neutral`, leaving the face
 * sparkly until the next expression change (production report 2026-12-07: "sparkle appears once and
 * never ends until I click the pet").
 *
 * The host therefore re-asserts its own expression once the adapter has disagreed for a while and
 * no host action is running; the short tolerance lets a live action's beats finish without being
 * fought.
 */

export interface ExpressionSyncState {
  /** True when the host should call `setExpression(hostExpression)` now. */
  reassert: boolean
  /** Next value of the "mismatch started at" marker (0 = currently in sync). */
  mismatchSince: number
}

/**
 * One reconciliation tick.
 *
 * @param hostExpression      expression the pet state machine currently wants
 * @param adapterExpression   expression the model reports (`PetModelAdapter.expression`)
 * @param hostActionActive    whether the host is currently playing an action (the action owns the face)
 * @param mismatchSince       marker from the previous tick (0 when in sync)
 * @param now                 current timestamp in milliseconds
 * @param toleranceMs         how long a mismatch must persist before the host re-asserts
 */
export function nextExpressionSync(
  hostExpression: string,
  adapterExpression: string | null,
  hostActionActive: boolean,
  mismatchSince: number,
  now: number,
  toleranceMs: number
): ExpressionSyncState {
  // An action owns the face while it plays; also covers adapters that do not expose `expression`.
  if (hostActionActive || adapterExpression === null || adapterExpression === hostExpression) {
    return { reassert: false, mismatchSince: 0 }
  }
  if (mismatchSince === 0) return { reassert: false, mismatchSince: now }
  if (now - mismatchSince < toleranceMs) return { reassert: false, mismatchSince }
  return { reassert: true, mismatchSince: 0 }
}
