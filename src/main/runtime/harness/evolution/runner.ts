import { decideEvolution, type EvolutionDecision } from './policy.ts'
import { extractTurnSignals, summarizeSignal, type EvolutionBlock } from './signals.ts'
import type { EvolutionReviewInput, EvolutionReviewResult } from './review'
import type { TurnSignal } from './types'
import {
  normalizeEvolutionConfig,
  type EvolutionConfig
} from '../../../../shared/harness/evolution.ts'

export type { EvolutionReviewInput, EvolutionReviewResult } from './review'

/**
 * Post-turn orchestration, with every side effect injected.
 *
 * Why the indirection: this is the code path the IPC layer calls after every turn, and it must be
 * provable offline. The driver below has no Electron/DB/model imports, so the test suite can run
 * the real decision/ledger logic with a fake reviewer and assert exactly when a review is spawned,
 * when it is skipped, and what the ledger records on failure.
 *
 * Order matters:
 *   1. sense   — extract signals from the blocks the turn already produced;
 *   2. decide  — pure nudge policy over persisted counters;
 *   3. record  — update counters even when no review runs (agent-write resets included);
 *   4. reflect — spawn the reviewer only when due, then record the attempt.
 *
 * Machine-driven turns (goal continuation, scheduled runs) never count: they repeat without new
 * user input and would otherwise fill the ledger and the review budget.
 */

/** Turn sources that never count as learning opportunities. */
export const SKIPPED_TURN_SOURCES = new Set(['goal-round', 'schedule'])

export interface EvolutionAfterTurnInput {
  topicId: number
  turnId: string
  workspaceId: number
  memoryScope?: string | null
  memoryPath?: string
  skillsPath?: string
  providerId?: number
  question: string
  answer: string
  blocks: EvolutionBlock[]
  settled: boolean
  source?: string
  /** Already-normalized config from settings; defaults are used when omitted. */
  config?: EvolutionConfig
}

export interface EvolutionAfterTurnResult {
  /** A review was requested and accepted by the subagent runtime. */
  started: boolean
  /** Human-readable outcome for diagnostics/tests. */
  reason: string
}

/** Minimal mnemon handle the driver needs. */
export interface EvolutionMnemonHandle {
  storageRoot: string
}

/** Ledger surface used by the driver (the real implementation is EvolutionStateStore). */
export interface EvolutionLedger {
  counters(): {
    turnsSinceMemoryReview: number
    iterationsSinceSkillReview: number
    lastReviewAt: string | null
  }
  reviewsToday(now: Date): number
  recordTurn(signal: TurnSignal, decision: EvolutionDecision): unknown
  recordReview(record: {
    at: string
    topicId: number
    focus: 'memory' | 'skill' | 'both'
    reasons: string[]
    toolCalls: number
    toolErrors: number
    agentId?: string
  }): unknown
}

export interface EvolutionRunnerDeps {
  /** Resolve the memory component for this turn's scope (undefined = memory disabled). */
  resolveMnemon: (input: EvolutionAfterTurnInput) => EvolutionMnemonHandle | undefined
  /** Ledger for a memory scope root (process-level cache in production). */
  getLedger: (storageRoot: string) => EvolutionLedger
  startReview: (input: EvolutionReviewInput) => Promise<EvolutionReviewResult>
  now: () => Date
  log: {
    info: (message: string) => void
    warn: (message: string, error?: unknown) => void
  }
}

export type EvolutionRunner = (input: EvolutionAfterTurnInput) => Promise<EvolutionAfterTurnResult>

export function createEvolutionRunner(deps: EvolutionRunnerDeps): EvolutionRunner {
  return async (input) => {
    try {
      const base = normalizeEvolutionConfig(input.config)
      if (!base.enabled) return { started: false, reason: 'disabled' }
      if (input.topicId <= 0) return { started: false, reason: 'no-topic' }
      if (SKIPPED_TURN_SOURCES.has(input.source ?? 'user')) {
        return { started: false, reason: `skipped-source:${input.source}` }
      }

      const mnemon = deps.resolveMnemon(input)
      if (!mnemon) return { started: false, reason: 'memory-disabled' }

      // The policy decides from capabilities too: without a skills root there is nothing to review,
      // so the skill loop is treated as disabled instead of consuming a nudge and failing.
      const config = input.skillsPath ? base : { ...base, writeSkills: false }
      const ledger = deps.getLedger(mnemon.storageRoot)

      const signal = extractTurnSignals({
        topicId: input.topicId,
        turnId: input.turnId,
        question: input.question,
        answer: input.answer,
        blocks: input.blocks,
        settled: input.settled,
        source: input.source
      })
      const now = deps.now()
      const decision = decideEvolution({
        counters: ledger.counters(),
        signal,
        config,
        reviewsToday: ledger.reviewsToday(now),
        now
      })
      ledger.recordTurn(signal, decision)
      if (!decision.run || !decision.focus) {
        return { started: false, reason: decision.reasons.join(',') || 'not-due' }
      }

      deps.log.info(
        `[Evolution] Review due: focus=${decision.focus} reasons=${decision.reasons.join(',')} signal=[${summarizeSignal(signal)}]`
      )
      const review = await deps.startReview({
        topicId: input.topicId,
        workspaceId: input.workspaceId,
        memoryScope: input.memoryScope,
        memoryPath: input.memoryPath,
        skillsPath: input.skillsPath,
        providerId: input.providerId,
        config,
        focus: decision.focus,
        signal,
        question: input.question,
        answer: input.answer
      })

      // Record the attempt either way: a failing model must not retry on every single turn.
      ledger.recordReview({
        at: now.toISOString(),
        topicId: input.topicId,
        focus: review.ok ? review.focus : decision.focus,
        reasons: review.ok ? decision.reasons : [...decision.reasons, `failed:${review.reason}`],
        toolCalls: signal.toolCalls,
        toolErrors: signal.toolErrors,
        agentId: review.ok ? review.agentId : undefined
      })

      if (!review.ok) {
        deps.log.warn(
          `[Evolution] Review not started (${review.reason})${review.message ? `: ${review.message}` : ''}`
        )
        return { started: false, reason: review.reason }
      }
      deps.log.info(`[Evolution] Review started as ${review.agentId} (${review.label})`)
      return { started: true, reason: 'started' }
    } catch (err) {
      deps.log.warn('[Evolution] Post-turn learning failed (turn unaffected):', err)
      return { started: false, reason: 'error' }
    }
  }
}
