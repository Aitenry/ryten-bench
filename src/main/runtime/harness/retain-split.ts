/**
 * Split a history list from the tail by a character budget: the newest items are "recent" (kept
 * verbatim), everything older is "old" (candidates for compaction).
 *
 * Why this is a separate pure function: the previous inline implementation added an item to the
 * retained suffix **before** checking the budget. A single oversized dialogue at the head of the
 * history (a pasted file, a base64 image) therefore made the retained suffix contain every item and
 * `old` stay empty — compaction silently did nothing, every turn, forever. Keeping the rule here
 * makes that edge case directly testable.
 *
 * Invariants:
 *  - never split inside an item;
 *  - the newest item is always retained (even when it alone exceeds the budget);
 *  - `recent` is at most `budget` characters unless it is the single newest item;
 *  - everything older than the first retained item goes to `old`.
 */
export function splitTailByBudget<T>(
  items: readonly T[],
  charsOf: (item: T) => number,
  budget: number
): { old: T[]; recent: T[] } {
  const safeBudget = Math.max(1, budget)
  let retainStart = items.length
  let retained = 0
  for (let i = items.length - 1; i >= 0; i--) {
    const size = Math.max(0, charsOf(items[i]))
    // Stop before an older item that would exceed the budget; the already-retained suffix is what
    // we keep verbatim. `retained > 0` guarantees the newest item is never dropped.
    if (retained > 0 && retained + size > safeBudget) break
    retained += size
    retainStart = i
  }
  return { old: items.slice(0, retainStart), recent: items.slice(retainStart) }
}
