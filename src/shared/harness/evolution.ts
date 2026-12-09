/**
 * Self-evolution settings shared by the main process, the renderer settings page and the runtime.
 *
 * Kept free of Node/Electron imports so both sides (and the offline test suite) can load it.
 *
 * Defaults are deliberately conservative: a background review costs one model call and must not
 * run on every turn. Ten turns / ten tool iterations mirror the reference design (Hermes Agent);
 * the cooldown and the daily cap protect the user's budget when several conversations run at once.
 */
export interface EvolutionConfig {
  /** Master switch. Off = no signal capture, no review, no automatic memory/skill writes. */
  enabled: boolean
  /** Review hot memory after this many settled turns (a user correction short-circuits it). */
  memoryNudgeTurns: number
  /** Review skills after this many accumulated tool iterations. */
  skillNudgeIterations: number
  /** Minimum gap between two reviews in one memory scope. */
  reviewCooldownMinutes: number
  /** Hard daily ceiling per memory scope (all sessions of that workspace). */
  maxReviewsPerDay: number
  /** Allow the reviewer to write hot memory. */
  writeMemory: boolean
  /** Allow the reviewer (and the main agent tool) to create or patch skills. */
  writeSkills: boolean
  /** Inject a compact `## Experience` digest from enabled skills into the system prompt. */
  injectSkillExperience: boolean
  /** Hard UTF-8 byte budget for the learned-experience digest (independent of hot-memory caps). */
  skillExperienceMaxBytes: number
}

export const DEFAULT_EVOLUTION_CONFIG: EvolutionConfig = {
  enabled: true,
  memoryNudgeTurns: 10,
  skillNudgeIterations: 10,
  reviewCooldownMinutes: 15,
  maxReviewsPerDay: 12,
  writeMemory: true,
  writeSkills: true,
  injectSkillExperience: true,
  skillExperienceMaxBytes: 2048
}

/** Bounds used by both the normalizer and the settings inputs. */
export const EVOLUTION_LIMITS = {
  memoryNudgeTurns: { min: 1, max: 200 },
  skillNudgeIterations: { min: 1, max: 200 },
  reviewCooldownMinutes: { min: 1, max: 1440 },
  maxReviewsPerDay: { min: 1, max: 200 },
  skillExperienceMaxBytes: { min: 256, max: 8192 }
} as const

function positiveInt(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? Math.floor(value) : Number.NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * Normalizes a persisted (possibly partial / hand-edited) config.
 * Unknown keys are dropped on purpose: the settings surface is the contract, not the JSON file.
 */
export function normalizeEvolutionConfig(raw: unknown): EvolutionConfig {
  const value = (raw ?? {}) as Partial<EvolutionConfig>
  return {
    enabled: booleanOr(value.enabled, DEFAULT_EVOLUTION_CONFIG.enabled),
    memoryNudgeTurns: positiveInt(
      value.memoryNudgeTurns,
      DEFAULT_EVOLUTION_CONFIG.memoryNudgeTurns
    ),
    skillNudgeIterations: positiveInt(
      value.skillNudgeIterations,
      DEFAULT_EVOLUTION_CONFIG.skillNudgeIterations
    ),
    reviewCooldownMinutes: positiveInt(
      value.reviewCooldownMinutes,
      DEFAULT_EVOLUTION_CONFIG.reviewCooldownMinutes
    ),
    maxReviewsPerDay: positiveInt(
      value.maxReviewsPerDay,
      DEFAULT_EVOLUTION_CONFIG.maxReviewsPerDay
    ),
    writeMemory: booleanOr(value.writeMemory, DEFAULT_EVOLUTION_CONFIG.writeMemory),
    writeSkills: booleanOr(value.writeSkills, DEFAULT_EVOLUTION_CONFIG.writeSkills),
    injectSkillExperience: booleanOr(
      value.injectSkillExperience,
      DEFAULT_EVOLUTION_CONFIG.injectSkillExperience
    ),
    skillExperienceMaxBytes: positiveInt(
      value.skillExperienceMaxBytes,
      DEFAULT_EVOLUTION_CONFIG.skillExperienceMaxBytes
    )
  }
}
