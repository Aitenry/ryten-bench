/**
 * Evolution contracts: turn signals and the values they feed.
 *
 * The user-facing part of the configuration lives in `shared/harness/evolution.ts` (the settings
 * page and the runtime must agree on the same defaults), and is re-exported here so main-process
 * code keeps a single import site. The rest of this file is dependency-free so the offline test
 * suite can load it with plain Node type stripping.
 *
 * Background — why these shapes exist
 * -----------------------------------
 * The harness already had three memory layers (hot memory / project documents / long-term
 * spaces), but every write was user-triggered: the "save to memory" button, or the model calling
 * a mnemon_* tool. Nothing observed a finished turn, nothing decided that a lesson was worth
 * keeping, and nothing maintained the layers afterwards. The result was a memory system that
 * stores but does not learn.
 *
 * Hermes Agent closes that loop with three cooperating parts:
 *   1. memory  — small, curated, always-in-context facts (MEMORY.md / USER.md);
 *   2. skills  — procedural knowledge the agent writes and patches itself (SKILL.md);
 *   3. nudge   — counters that periodically fork a quiet review of the finished work.
 *
 * The types below model the same loop for this harness:
 *   turn signals -> nudge policy -> background review -> memory/skill writes -> ledger -> reuse.
 */

export type { EvolutionConfig } from '../../../../shared/harness/evolution'
export {
  DEFAULT_EVOLUTION_CONFIG,
  EVOLUTION_LIMITS,
  normalizeEvolutionConfig
} from '../../../../shared/harness/evolution'

/** What a review should look at. Both loops often fire together. */
export type EvolutionFocus = 'memory' | 'skill' | 'both'

/** Coarse task shape, used only to decide whether a turn is worth reviewing. */
export type TurnComplexity = 'trivial' | 'simple' | 'complex'

/**
 * What one finished turn looked like, as far as learning is concerned.
 *
 * Only facts that are already in memory at turn end are recorded: no extra DB reads, no answer
 * re-summarisation. The reviewer receives the raw question/answer separately; this signal is the
 * cheap numeric part that drives the nudge policy.
 */
export interface TurnSignal {
  topicId: number
  turnId: string
  /** A failed/aborted turn is never reviewed: partial output is not a lesson. */
  settled: boolean
  /** Turn source (`user` / `goal-round` / `schedule` / `queue`); machine turns are skipped. */
  source: string
  /** Tool calls executed in the turn. */
  toolCalls: number
  /** Tool calls whose card reported an error. */
  toolErrors: number
  /** Model iterations (tool calls + the final answer request). */
  iterations: number
  /** How many times the `skill` tool was used (evidence a skill exists and was consulted). */
  skillLoads: number
  /** How many memory writes already happened in the turn (no need to nudge what just ran). */
  memoryWrites: number
  /** How many skill_manage writes already happened in the turn. */
  skillWrites: number
  /** The user corrected / redirected the agent in this turn. */
  correction: boolean
  complexity: TurnComplexity
  /** Tool names, order preserved and deduplicated (review context, not control flow). */
  toolNames: string[]
  questionChars: number
  answerChars: number
  at: string
}
