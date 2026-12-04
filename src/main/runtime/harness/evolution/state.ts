import * as fs from 'fs'
import * as path from 'path'
import type { EvolutionDecision } from './policy'
import type { EvolutionFocus, TurnSignal } from './types'

/**
 * Persistent evolution ledger.
 *
 * One JSON file per memory scope (`<mnemon>/evolution/state.json`), because hot memory, skills and
 * review budgets are scoped the same way: a plugin session's learning must not spend a workspace
 * session's budget.
 *
 * The file stores only numbers and short review records — never conversation text. That keeps it
 * cheap to write after every turn and safe to leave on disk.
 */

export interface EvolutionReviewRecord {
  at: string
  topicId: number
  focus: EvolutionFocus
  reasons: string[]
  toolCalls: number
  toolErrors: number
  /** Subagent session id when the review was actually spawned. */
  agentId?: string
}

export interface SkillStat {
  uses: number
  createdAt: string
  lastUsedAt?: string
  patchedAt?: string
}

export interface EvolutionStats {
  memoryReviews: number
  skillReviews: number
  skillsCreated: number
  skillsPatched: number
}

export interface EvolutionState {
  version: number
  turnsSinceMemoryReview: number
  iterationsSinceSkillReview: number
  lastReviewAt: string | null
  totalTurns: number
  totalToolCalls: number
  totalToolErrors: number
  reviews: EvolutionReviewRecord[]
  skills: Record<string, SkillStat>
  stats: EvolutionStats
  updatedAt: string
}

export const EVOLUTION_STATE_VERSION = 1

/** Keep the ledger bounded: it is observability, not an audit database. */
const MAX_REVIEW_RECORDS = 100

export function createEmptyEvolutionState(now: Date = new Date()): EvolutionState {
  return {
    version: EVOLUTION_STATE_VERSION,
    turnsSinceMemoryReview: 0,
    iterationsSinceSkillReview: 0,
    lastReviewAt: null,
    totalTurns: 0,
    totalToolCalls: 0,
    totalToolErrors: 0,
    reviews: [],
    skills: {},
    stats: {
      memoryReviews: 0,
      skillReviews: 0,
      skillsCreated: 0,
      skillsPatched: 0
    },
    updatedAt: now.toISOString()
  }
}

function asCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

/** Review records come from a JSON file too: keep only well-formed rows. */
function sanitizeReviewRecords(raw: unknown): EvolutionReviewRecord[] {
  if (!Array.isArray(raw)) return []
  const records: EvolutionReviewRecord[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Partial<EvolutionReviewRecord>
    if (typeof record.at !== 'string' || !Number.isFinite(Date.parse(record.at))) continue
    const focus = record.focus
    if (focus !== 'memory' && focus !== 'skill' && focus !== 'both') continue
    records.push({
      at: record.at,
      topicId: asCount(record.topicId),
      focus,
      reasons: Array.isArray(record.reasons)
        ? record.reasons.filter((reason): reason is string => typeof reason === 'string')
        : [],
      toolCalls: asCount(record.toolCalls),
      toolErrors: asCount(record.toolErrors),
      agentId: typeof record.agentId === 'string' ? record.agentId : undefined
    })
  }
  return records.slice(-MAX_REVIEW_RECORDS)
}

/** Defensive load: a hand-edited/corrupt file degrades to a fresh state, never crashes a turn. */
function sanitizeState(raw: unknown): EvolutionState {
  const value = (raw ?? {}) as Partial<EvolutionState>
  if (value.version !== EVOLUTION_STATE_VERSION) return createEmptyEvolutionState()
  const skills: Record<string, SkillStat> = {}
  if (value.skills && typeof value.skills === 'object') {
    for (const [name, stat] of Object.entries(value.skills)) {
      if (!stat || typeof stat !== 'object') continue
      skills[name] = {
        uses: asCount((stat as SkillStat).uses),
        createdAt: String((stat as SkillStat).createdAt ?? ''),
        lastUsedAt: (stat as SkillStat).lastUsedAt
          ? String((stat as SkillStat).lastUsedAt)
          : undefined,
        patchedAt: (stat as SkillStat).patchedAt ? String((stat as SkillStat).patchedAt) : undefined
      }
    }
  }
  return {
    version: EVOLUTION_STATE_VERSION,
    turnsSinceMemoryReview: asCount(value.turnsSinceMemoryReview),
    iterationsSinceSkillReview: asCount(value.iterationsSinceSkillReview),
    lastReviewAt: typeof value.lastReviewAt === 'string' ? value.lastReviewAt : null,
    totalTurns: asCount(value.totalTurns),
    totalToolCalls: asCount(value.totalToolCalls),
    totalToolErrors: asCount(value.totalToolErrors),
    reviews: sanitizeReviewRecords(value.reviews),
    skills,
    stats: {
      memoryReviews: asCount(value.stats?.memoryReviews),
      skillReviews: asCount(value.stats?.skillReviews),
      skillsCreated: asCount(value.stats?.skillsCreated),
      skillsPatched: asCount(value.stats?.skillsPatched)
    },
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date(0).toISOString()
  }
}

export class EvolutionStateStore {
  readonly directory: string
  readonly filePath: string
  private cached: EvolutionState | null = null

  constructor(storageRoot: string) {
    this.directory = path.join(storageRoot, 'evolution')
    this.filePath = path.join(this.directory, 'state.json')
  }

  read(): EvolutionState {
    if (this.cached) return this.cached
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown
        this.cached = sanitizeState(parsed)
        return this.cached
      }
    } catch {
      // Corrupt ledger: start fresh rather than fail the turn.
    }
    this.cached = createEmptyEvolutionState()
    return this.cached
  }

  snapshot(): EvolutionState {
    return JSON.parse(JSON.stringify(this.read())) as EvolutionState
  }

  counters(): {
    turnsSinceMemoryReview: number
    iterationsSinceSkillReview: number
    lastReviewAt: string | null
  } {
    const state = this.read()
    return {
      turnsSinceMemoryReview: state.turnsSinceMemoryReview,
      iterationsSinceSkillReview: state.iterationsSinceSkillReview,
      lastReviewAt: state.lastReviewAt
    }
  }

  /** How many reviews already started on `now`'s UTC day (cap source for the nudge policy). */
  reviewsToday(now: Date = new Date()): number {
    const day = now.toISOString().slice(0, 10)
    return this.read().reviews.filter((record) => record.at.slice(0, 10) === day).length
  }

  /**
   * Applies one finished turn to the counters.
   * A loop whose counter is reset by the decision (the agent already wrote that layer) restarts at
   * zero; the other loop keeps accumulating.
   */
  recordTurn(signal: TurnSignal, decision: EvolutionDecision): EvolutionState {
    const state = this.read()
    state.totalTurns += 1
    state.totalToolCalls += signal.toolCalls
    state.totalToolErrors += signal.toolErrors
    state.turnsSinceMemoryReview = decision.resetMemory ? 0 : state.turnsSinceMemoryReview + 1
    state.iterationsSinceSkillReview = decision.resetSkill
      ? 0
      : state.iterationsSinceSkillReview + signal.iterations
    state.updatedAt = new Date().toISOString()
    return this.persist(state)
  }

  /** Records a started review and resets the reviewed loop(s) so the interval starts over. */
  recordReview(record: EvolutionReviewRecord): EvolutionState {
    const state = this.read()
    state.reviews.push(record)
    if (state.reviews.length > MAX_REVIEW_RECORDS) {
      state.reviews = state.reviews.slice(-MAX_REVIEW_RECORDS)
    }
    state.lastReviewAt = record.at
    // Only a review that actually started counts as a review in the stats. Failed attempts are
    // recorded (lastReviewAt/reviews hold the failure reason) so the cooldown applies and the UI can
    // explain what happened, but they must not inflate the "reviews so far" numbers.
    const started = !!record.agentId
    if (started && (record.focus === 'memory' || record.focus === 'both')) {
      state.stats.memoryReviews += 1
    }
    if (started && (record.focus === 'skill' || record.focus === 'both')) {
      state.stats.skillReviews += 1
    }
    if (record.focus === 'memory' || record.focus === 'both') {
      state.turnsSinceMemoryReview = 0
    }
    if (record.focus === 'skill' || record.focus === 'both') {
      state.iterationsSinceSkillReview = 0
    }
    state.updatedAt = record.at
    return this.persist(state)
  }

  /** Called by the `skill` loader: a used skill is becoming procedural memory the agent trusts. */
  recordSkillUse(name: string, now: Date = new Date()): EvolutionState {
    const state = this.read()
    const at = now.toISOString()
    const existing = state.skills[name] ?? { uses: 0, createdAt: at }
    state.skills[name] = { ...existing, uses: existing.uses + 1, lastUsedAt: at }
    state.updatedAt = at
    return this.persist(state)
  }

  recordSkillWrite(
    name: string,
    kind: 'created' | 'patched',
    now: Date = new Date()
  ): EvolutionState {
    const state = this.read()
    const at = now.toISOString()
    const existing = state.skills[name] ?? { uses: 0, createdAt: at }
    state.skills[name] = {
      ...existing,
      createdAt: existing.createdAt || at,
      patchedAt: kind === 'patched' ? at : existing.patchedAt
    }
    if (kind === 'created') state.stats.skillsCreated += 1
    else state.stats.skillsPatched += 1
    state.updatedAt = at
    return this.persist(state)
  }

  private persist(state: EvolutionState): EvolutionState {
    this.cached = state
    try {
      fs.mkdirSync(this.directory, { recursive: true })
      const tmp = `${this.filePath}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf-8')
      fs.renameSync(tmp, this.filePath)
    } catch {
      // A ledger write failure must never fail the turn: the in-memory copy is still updated.
    }
    return state
  }
}

const stores = new Map<string, EvolutionStateStore>()

/** Process-level store cache, keyed by mnemon storage root (shared by Runtime and the IPC hook). */
export function getEvolutionStateStore(storageRoot: string): EvolutionStateStore {
  const existing = stores.get(storageRoot)
  if (existing) return existing
  const store = new EvolutionStateStore(storageRoot)
  stores.set(storageRoot, store)
  return store
}

/** Test/diagnostics helper: forget all cached stores. */
export function resetEvolutionStateStores(): void {
  stores.clear()
}
