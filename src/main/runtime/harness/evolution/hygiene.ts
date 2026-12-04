/**
 * Hot-memory hygiene — the "maintain" stage of the evolution loop.
 *
 * The hot layer is injected into every turn, so its quality is a per-turn cost. Unbounded growth
 * and near-duplicates are the two failure modes of every memory system: the model starts seeing
 * four paraphrases of the same preference and stops trusting any of them.
 *
 * This module is a deterministic audit (no model call): it finds duplicate / near-duplicate /
 * stale entries and produces a health score plus concrete suggestions. The background reviewer
 * turns the suggestions into `replace` / `remove` calls; the status tool shows them to the model and
 * the user. Automatic silent deletion is deliberately NOT done here — capacity overflow is handled
 * by the existing archive hook, and merging needs judgment.
 */

export type HygieneTarget = 'user' | 'memory'
export type HygieneImportance = 'critical' | 'normal' | 'low'

/** The subset of a runtime-memory entry this audit needs. */
export interface HygieneEntry {
  content: string
  target: HygieneTarget
  importance: HygieneImportance
  created_at: string
  updated_at: string
}

export interface HygieneCapacity {
  used: number
  limit: number
  percent: number
}

export interface HygieneGroup {
  target: HygieneTarget
  contents: string[]
  /** Highest pairwise similarity inside the group (1 = identical). */
  similarity: number
  reason: 'identical' | 'subset' | 'similar'
}

export type HygieneSuggestionKind = 'merge' | 'archive' | 'compact'

export interface HygieneSuggestion {
  kind: HygieneSuggestionKind
  target?: HygieneTarget
  contents: string[]
  reason: string
}

export interface MemoryHygieneReport {
  totalEntries: number
  byTarget: { user: number; memory: number }
  capacity: { user: HygieneCapacity; memory: HygieneCapacity }
  duplicateGroups: HygieneGroup[]
  nearDuplicateGroups: HygieneGroup[]
  staleEntries: string[]
  /** 0-100; 100 = small, unique, recently touched. */
  score: number
  suggestions: HygieneSuggestion[]
}

/** Similarity at or above this counts as a near-duplicate worth merging. */
export const NEAR_DUPLICATE_THRESHOLD = 0.85

/** A low-importance entry untouched for this long is an archive candidate. */
export const STALE_AFTER_DAYS = 90

/** Normalizes text for comparison: lower case, letters/digits/CJK only. */
export function normalizeForComparison(text: string): string {
  return (text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Character bigrams: language-agnostic (works for English words and Chinese without spaces). */
function bigrams(normalized: string): Set<string> {
  const grams = new Set<string>()
  if (normalized.length <= 2) {
    if (normalized) grams.add(normalized)
    return grams
  }
  for (let i = 0; i < normalized.length - 1; i += 1) {
    grams.add(normalized.slice(i, i + 2))
  }
  return grams
}

/** Jaccard similarity of character bigrams, 0..1. */
export function similarity(left: string, right: string): number {
  const a = normalizeForComparison(left)
  const b = normalizeForComparison(right)
  if (!a || !b) return 0
  if (a === b) return 1
  const setA = bigrams(a)
  const setB = bigrams(b)
  let intersection = 0
  for (const gram of setA) if (setB.has(gram)) intersection += 1
  const union = setA.size + setB.size - intersection
  return union === 0 ? 0 : intersection / union
}

function ageInDays(iso: string, now: Date): number {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return 0
  return Math.max(0, (now.getTime() - at) / 86_400_000)
}

/**
 * Groups related entries without emitting one group per pair.
 *
 * Two passes on purpose: exact duplicates (normalized equality) are grouped first, then the
 * remaining entries are clustered by containment/near-similarity. A single greedy pass would let a
 * merely similar neighbour absorb an exact duplicate into a "near" group and hide the real
 * duplicate — this happened with entries that differ only by a trailing period.
 *
 * Reason precedence: `identical` for an exact group, `subset` when one entry contains another,
 * otherwise `similar`.
 */
function collectGroups(entries: Array<{ entry: HygieneEntry; index: number }>): {
  duplicates: HygieneGroup[]
  near: HygieneGroup[]
} {
  const duplicates: HygieneGroup[] = []
  const near: HygieneGroup[] = []
  const consumed = new Set<number>()

  // Pass 1: exact duplicates, bucketed by normalized text within one target.
  const exactBuckets = new Map<string, Array<{ entry: HygieneEntry; index: number }>>()
  for (const item of entries) {
    const normalized = normalizeForComparison(item.entry.content)
    if (!normalized) continue
    const key = `${item.entry.target}\u0000${normalized}`
    const bucket = exactBuckets.get(key)
    if (bucket) bucket.push(item)
    else exactBuckets.set(key, [item])
  }
  for (const bucket of exactBuckets.values()) {
    if (bucket.length < 2) continue
    duplicates.push({
      target: bucket[0].entry.target,
      contents: bucket.map((item) => item.entry.content),
      similarity: 1,
      reason: 'identical'
    })
    for (const item of bucket) consumed.add(item.index)
  }

  // Pass 2: containment / near-duplicates among the rest.
  for (const item of entries) {
    if (consumed.has(item.index)) continue
    const contents = [item.entry.content]
    let worstScore = 1
    let hasSubset = false

    for (const other of entries) {
      if (other.index <= item.index || consumed.has(other.index)) continue
      if (other.entry.target !== item.entry.target) continue
      const a = normalizeForComparison(item.entry.content)
      const b = normalizeForComparison(other.entry.content)
      if (!a || !b) continue
      const score = similarity(item.entry.content, other.entry.content)
      const subset = a.includes(b) || b.includes(a)
      if (!subset && score < NEAR_DUPLICATE_THRESHOLD) continue
      contents.push(other.entry.content)
      worstScore = Math.min(worstScore, score)
      if (subset) hasSubset = true
      consumed.add(other.index)
    }

    if (contents.length < 2) continue
    consumed.add(item.index)
    const group: HygieneGroup = {
      target: item.entry.target,
      contents,
      similarity: worstScore,
      reason: hasSubset ? 'subset' : 'similar'
    }
    if (hasSubset) duplicates.push(group)
    else near.push(group)
  }
  return { duplicates, near }
}

export function analyzeRuntimeMemory(
  entries: HygieneEntry[],
  limits: { user: number; memory: number },
  now: Date = new Date()
): MemoryHygieneReport {
  const safeEntries = Array.isArray(entries) ? entries : []
  const indexed = safeEntries.map((entry, index) => ({ entry, index }))
  const { duplicates, near } = collectGroups(indexed)

  const usage = (target: HygieneTarget): HygieneCapacity => {
    const used = safeEntries
      .filter((entry) => entry.target === target)
      .reduce((sum, entry) => sum + Buffer.byteLength(entry.content, 'utf-8'), 0)
    const limit = limits[target]
    return { used, limit, percent: limit > 0 ? Math.round((used / limit) * 100) : 0 }
  }

  const staleEntries = safeEntries
    .filter(
      (entry) =>
        entry.importance === 'low' &&
        ageInDays(entry.updated_at || entry.created_at, now) > STALE_AFTER_DAYS
    )
    .map((entry) => entry.content)

  const suggestions: HygieneSuggestion[] = []
  for (const group of [...duplicates, ...near]) {
    suggestions.push({
      kind: 'merge',
      target: group.target,
      contents: group.contents,
      reason:
        group.reason === 'similar'
          ? `near-duplicate entries (similarity ${group.similarity.toFixed(2)}); merge into one precise entry`
          : 'one entry is contained in another; keep the more specific one'
    })
  }
  if (staleEntries.length > 0) {
    suggestions.push({
      kind: 'archive',
      contents: staleEntries,
      reason: `low-importance entries untouched for over ${STALE_AFTER_DAYS} days`
    })
  }
  const userCapacity = usage('user')
  const memoryCapacity = usage('memory')
  if (userCapacity.percent >= 90 || memoryCapacity.percent >= 90) {
    suggestions.push({
      kind: 'compact',
      contents: [],
      reason: 'hot memory is above 90% of its cap; consolidate before the next write overflows'
    })
  }

  let score = 100
  score -= Math.min(40, duplicates.length * 15)
  score -= Math.min(25, near.length * 8)
  score -=
    userCapacity.percent >= 95 || memoryCapacity.percent >= 95
      ? 20
      : userCapacity.percent >= 80 || memoryCapacity.percent >= 80
        ? 10
        : 0
  score -= Math.min(15, staleEntries.length * 3)
  score = Math.max(0, Math.min(100, score))

  return {
    totalEntries: safeEntries.length,
    byTarget: {
      user: safeEntries.filter((entry) => entry.target === 'user').length,
      memory: safeEntries.filter((entry) => entry.target === 'memory').length
    },
    capacity: { user: userCapacity, memory: memoryCapacity },
    duplicateGroups: duplicates,
    nearDuplicateGroups: near,
    staleEntries,
    score,
    suggestions
  }
}

/** Compact multi-line rendering used by the review prompt and the status tool. */
export function formatHygieneReport(report: MemoryHygieneReport): string {
  const lines = [
    `- entries: ${report.totalEntries} (USER ${report.byTarget.user}, MEMORY ${report.byTarget.memory})`,
    `- capacity: USER ${report.capacity.user.used}/${report.capacity.user.limit} (${report.capacity.user.percent}%), MEMORY ${report.capacity.memory.used}/${report.capacity.memory.limit} (${report.capacity.memory.percent}%)`,
    `- health score: ${report.score}/100`,
    `- duplicate groups: ${report.duplicateGroups.length}, near-duplicate groups: ${report.nearDuplicateGroups.length}, stale entries: ${report.staleEntries.length}`
  ]
  for (const suggestion of report.suggestions.slice(0, 8)) {
    lines.push(`- suggestion (${suggestion.kind}): ${suggestion.reason}`)
    for (const content of suggestion.contents.slice(0, 4)) {
      lines.push(`  - ${content.length > 160 ? `${content.slice(0, 157)}...` : content}`)
    }
  }
  return lines.join('\n')
}
