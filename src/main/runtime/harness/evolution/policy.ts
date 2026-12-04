import type { EvolutionConfig, EvolutionFocus, TurnSignal } from './types'

/**
 * The nudge policy — the "decide" stage of the evolution loop.
 *
 * Pure function: counters + signal + clock in, decision out. All the surprises live in the test
 * file, not in the IPC layer.
 *
 * Design notes
 * ------------
 * - The memory loop counts **turns** because memory facts come from the user's input; the skill
 *   loop counts **tool iterations** because procedures come from what the agent did. Different
 *   granularity is deliberate (Hermes makes the same split).
 * - A user correction short-circuits the memory interval: the most valuable memory is the one that
 *   stops the user from having to correct the agent twice.
 * - A complex turn with errors is a skill candidate immediately; waiting for ten turns would let
 *   the same pitfall be paid for again.
 * - Cooldown and the daily cap are checked after "due", so a blocked review keeps its counters and
 *   fires on the next eligible turn instead of being silently lost.
 * - If the agent already wrote memory/skills in this turn, that loop is not due and its counter is
 *   reset by the caller (`resetMemory` / `resetSkill`).
 */

export interface EvolutionCounters {
  turnsSinceMemoryReview: number
  iterationsSinceSkillReview: number
  /** ISO timestamp of the last review that actually started (null = never). */
  lastReviewAt: string | null
}

export interface EvolutionDecision {
  /** Start a background review now. */
  run: boolean
  focus: EvolutionFocus | null
  /** Machine-readable reasons (also shown in the status tool and logs). */
  reasons: string[]
  /** Reset the memory counter after this turn (the agent already wrote memory). */
  resetMemory: boolean
  /** Reset the skill counter after this turn (the agent already wrote a skill). */
  resetSkill: boolean
}

export interface DecideEvolutionInput {
  counters: EvolutionCounters
  signal: TurnSignal
  config: EvolutionConfig
  /** Reviews already started today in this memory scope. */
  reviewsToday: number
  now?: Date
}

/** Human-facing reason codes kept stable for logs/tests. */
export const NUDGE_REASONS = {
  correction: 'memory:user-correction',
  memoryInterval: 'memory:interval',
  skillInterval: 'skill:interval',
  skillCandidate: 'skill:complex-with-errors',
  cooldown: 'blocked:cooldown',
  dailyCap: 'blocked:daily-cap',
  disabled: 'blocked:disabled',
  unsettled: 'blocked:unsettled',
  alreadyWroteMemory: 'reset:memory-written',
  alreadyWroteSkill: 'reset:skill-written'
} as const

function cooldownActive(lastReviewAt: string | null, config: EvolutionConfig, now: Date): boolean {
  if (!lastReviewAt) return false
  const last = Date.parse(lastReviewAt)
  if (!Number.isFinite(last)) return false
  return now.getTime() - last < config.reviewCooldownMinutes * 60_000
}

export function decideEvolution(input: DecideEvolutionInput): EvolutionDecision {
  const { counters, signal, config } = input
  const now = input.now ?? new Date()
  const reasons: string[] = []
  const resetMemory = signal.memoryWrites > 0
  const resetSkill = signal.skillWrites > 0

  if (resetMemory) reasons.push(NUDGE_REASONS.alreadyWroteMemory)
  if (resetSkill) reasons.push(NUDGE_REASONS.alreadyWroteSkill)

  const blocked = (reason: string): EvolutionDecision => ({
    run: false,
    focus: null,
    reasons: [...reasons, reason],
    resetMemory,
    resetSkill
  })

  if (!config.enabled) return blocked(NUDGE_REASONS.disabled)
  if (!signal.settled) return blocked(NUDGE_REASONS.unsettled)

  const memoryDue =
    config.writeMemory &&
    !resetMemory &&
    (signal.correction || counters.turnsSinceMemoryReview + 1 >= config.memoryNudgeTurns)
  if (memoryDue) {
    reasons.push(signal.correction ? NUDGE_REASONS.correction : NUDGE_REASONS.memoryInterval)
  }

  const skillDue =
    config.writeSkills &&
    !resetSkill &&
    (counters.iterationsSinceSkillReview + signal.iterations >= config.skillNudgeIterations ||
      (signal.toolCalls >= 5 && (signal.toolErrors > 0 || signal.correction)))
  if (skillDue) {
    reasons.push(
      signal.toolCalls >= 5 && (signal.toolErrors > 0 || signal.correction)
        ? NUDGE_REASONS.skillCandidate
        : NUDGE_REASONS.skillInterval
    )
  }

  if (!memoryDue && !skillDue) {
    return { run: false, focus: null, reasons, resetMemory, resetSkill }
  }
  if (cooldownActive(counters.lastReviewAt, config, now)) {
    return blocked(NUDGE_REASONS.cooldown)
  }
  if (input.reviewsToday >= config.maxReviewsPerDay) {
    return blocked(NUDGE_REASONS.dailyCap)
  }

  const focus: EvolutionFocus = memoryDue && skillDue ? 'both' : memoryDue ? 'memory' : 'skill'
  return { run: true, focus, reasons, resetMemory, resetSkill }
}
