/**
 * Pure text-analysis and scoring helpers shared by the document search, the graph entity search and
 * their tests. No Electron / database imports: everything here is deterministic and unit-testable.
 */

/** One analyzed query term. Bigrams derived from a CJK run carry a lower weight than the full run. */
export interface QueryTerm {
  text: string
  weight: number
  kind: 'word' | 'cjk' | 'bigram'
}

export interface QueryAnalysis {
  /** Original query, trimmed. */
  raw: string
  /** NFKC + lowercase + collapsed whitespace. */
  normalized: string
  /** Query with whitespace removed, used for the phrase bonus. */
  phrase: string
  terms: QueryTerm[]
}

const ENGLISH_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'has',
  'have',
  'in',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'will',
  'with'
])

/**
 * Single characters and particles ignored by the Chinese query analyzer. They are written as
 * `\uXXXX` escapes so this source stays ASCII; the decoded strings are the same stop words the
 * analyzer has always used.
 */
const CHINESE_STOP_WORDS = new Set([
  '\u7684',
  '\u4E86',
  '\u662F',
  '\u5728',
  '\u548C',
  '\u4E0E',
  '\u53CA',
  '\u6211',
  '\u4F60',
  '\u4ED6',
  '\u5979',
  '\u5B83',
  '\u8FD9',
  '\u90A3',
  '\u6709',
  '\u65E0',
  '\u5417',
  '\u5462',
  '\u5427',
  '\u554A',
  '\u600E\u4E48',
  '\u5982\u4F55',
  '\u54EA\u4E9B',
  '\u4EC0\u4E48',
  '\u4E3A\u4EC0\u4E48'
])

/** Field weights: a title hit is much stronger evidence than a body hit. */
export const FIELD_WEIGHTS = {
  title: 8,
  tags: 6,
  summary: 4,
  content: 1.5
} as const

export type SearchFieldName = keyof typeof FIELD_WEIGHTS

export interface SearchField {
  field: SearchFieldName
  text: string | null | undefined
}

export interface DocumentLexicalScore {
  /** Unbounded raw score; callers normalize across the candidate set. */
  score: number
  matchedFields: SearchFieldName[]
  matchedTerms: string[]
  phraseHit: boolean
  /** Best Dice similarity between an unmatched query term and a title token (0 when none). */
  fuzzyTitle: number
}

/** NFKC + lowercase + punctuation-to-space, keeping CJK and alphanumeric runs intact. */
export function normalizeSearchText(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{Script=Han}\p{L}\p{N}_]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function addTerm(
  map: Map<string, QueryTerm>,
  term: string,
  weight: number,
  kind: QueryTerm['kind']
): void {
  const text = term.trim()
  if (!text) return
  const existing = map.get(text)
  if (existing) {
    if (weight > existing.weight) existing.weight = weight
    return
  }
  map.set(text, { text, weight, kind })
}

/**
 * Tokenize a query for mixed Chinese/English search.
 *
 * Chinese has no spaces, so a Han run contributes the full run plus all adjacent bigrams. The
 * bigrams let a document match when the same characters appear in a different order without
 * diluting the exact-run bonus.
 */
export function analyzeQuery(query: string): QueryAnalysis {
  const raw = query.trim()
  const normalized = normalizeSearchText(raw)
  const terms = new Map<string, QueryTerm>()

  const tokens = normalized.match(/[\p{Script=Han}]+|[\p{L}\p{N}_]+/gu) ?? []
  for (const token of tokens) {
    if (/^[\p{Script=Han}]+$/u.test(token)) {
      if (token.length === 1) {
        if (!CHINESE_STOP_WORDS.has(token)) addTerm(terms, token, 0.8, 'cjk')
        continue
      }
      addTerm(terms, token, 1, 'cjk')
      for (let i = 0; i < token.length - 1; i++) {
        addTerm(terms, token.slice(i, i + 2), 0.55, 'bigram')
      }
      continue
    }
    if (token.length < 2 && !/^\d+$/.test(token)) continue
    if (ENGLISH_STOP_WORDS.has(token) || CHINESE_STOP_WORDS.has(token)) continue
    addTerm(terms, token, 1, 'word')
  }

  const sorted = [...terms.values()]
    .sort((a, b) => b.weight - a.weight || b.text.length - a.text.length)
    .slice(0, 24)

  return {
    raw,
    normalized,
    phrase: normalized.replace(/\s+/g, ''),
    terms: sorted
  }
}

/** Single character of a word: Unicode letter/number or underscore (CJK ideographs are letters). */
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u

/**
 * A CJK/spaceless-script letter (Han, Hiragana, Katakana, Hangul).
 *
 * These scripts do not separate words with spaces, so a word-like Latin/alphanumeric term directly
 * adjacent to one of them is still a whole term: `React` in `使用React框架` and `第5章` in
 * `第5章说明` are matches, not fragments of a longer word. Before this rule only pure-Han names were
 * matched as substrings, so Japanese kana, Hangul and mixed-script names (`トヨタ` / `3D打印` /
 * `A股`) silently stopped matching in no-space text (N1 regression of NOTES-06).
 */
const CJK_LETTER_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/** Same CJK letter set as a regex source fragment for the boundary-aware occurrence counter. */
const CJK_LETTER_REGEX_SOURCE = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}'

/**
 * True when a term should be matched on word boundaries.
 *
 * Latin/alphanumeric terms are word-like; CJK-only terms and terms containing punctuation or spaces
 * are matched as plain substrings (Chinese has no spaces, so boundary rules do not apply).
 */
export function isWordLike(term: string): boolean {
  return /^[\p{L}\p{N}_]+$/u.test(term) && !/^[\p{Script=Han}]+$/u.test(term)
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * True when the character next to a word-like term ends the term instead of extending it.
 * Start/end of the text is a boundary, any non-word character is a boundary, and so is a CJK letter
 * (those scripts have no spaces, so they cannot extend a Latin/alphanumeric term).
 */
function isTermBoundary(char: string): boolean {
  if (char === '') return true
  return CJK_LETTER_RE.test(char) || !WORD_CHAR_RE.test(char)
}

/**
 * True when `needle` occurs in `haystack` (already lowercased by the caller) on term boundaries.
 *
 * Word-like terms require a term boundary on both sides (start/end of the text counts), so "cat"
 * does not match inside "concatenate" and "React" does not match inside "Reaction". CJK letters
 * count as boundaries, so a Latin or mixed-script name still matches inside no-space CJK text
 * ("React" in "使用React框架", "第5章" in "第5章说明"). Other terms use a plain substring test.
 * Shared by the document search and the knowledge-graph entity filter (NOTES-06/N1).
 */
export function containsTerm(
  haystack: string,
  needle: string,
  wordLike = isWordLike(needle)
): boolean {
  if (!needle) return false
  if (!wordLike) return haystack.includes(needle)
  for (
    let index = haystack.indexOf(needle);
    index !== -1;
    index = haystack.indexOf(needle, index + 1)
  ) {
    const before = index > 0 ? haystack[index - 1] : ''
    const after = index + needle.length < haystack.length ? haystack[index + needle.length] : ''
    if (isTermBoundary(before) && isTermBoundary(after)) return true
  }
  return false
}

/** Count non-overlapping occurrences; Latin terms use term boundaries to avoid "cat" in "concatenate". */
export function countOccurrences(
  haystack: string,
  needle: string,
  wordLike = isWordLike(needle)
): number {
  if (!needle) return 0
  if (!wordLike) {
    let count = 0
    let index = 0
    while ((index = haystack.indexOf(needle, index)) !== -1) {
      count++
      index += needle.length
    }
    return count
  }
  // Boundaries match the containsTerm rule: non-word characters and CJK letters end a term.
  const regex = new RegExp(
    `(^|[^\\p{L}\\p{N}_]|[${CJK_LETTER_REGEX_SOURCE}])${escapeRegExp(needle)}` +
      `(?=$|[^\\p{L}\\p{N}_]|[${CJK_LETTER_REGEX_SOURCE}])`,
    'gu'
  )
  return [...haystack.matchAll(regex)].length
}

/** Dice coefficient over character bigrams (0..1). */
export function diceCoefficient(a: string, b: string): number {
  if (a === b) return 1
  if (a.length < 2 || b.length < 2) return 0
  const bigrams = (text: string): Map<string, number> => {
    const map = new Map<string, number>()
    for (let i = 0; i < text.length - 1; i++) {
      const gram = text.slice(i, i + 2)
      map.set(gram, (map.get(gram) ?? 0) + 1)
    }
    return map
  }
  const left = bigrams(a)
  const right = bigrams(b)
  let intersection = 0
  for (const [gram, count] of left) {
    const other = right.get(gram)
    if (other) intersection += Math.min(count, other)
  }
  return (2 * intersection) / (a.length - 1 + b.length - 1)
}

/**
 * Score one document against an analyzed query.
 *
 * The raw score uses logarithmic term frequency and weighted fields, plus bonuses for the exact
 * phrase, term coverage and a fuzzy title match. Callers normalize it across candidates.
 */
export function scoreDocument(
  analysis: QueryAnalysis,
  fields: SearchField[]
): DocumentLexicalScore {
  const normalizedFields = fields.map((field) => ({
    field: field.field,
    weight: FIELD_WEIGHTS[field.field],
    text: normalizeSearchText(field.text ?? ''),
    raw: `${field.text ?? ''}`.normalize('NFKC').toLowerCase()
  }))

  let score = 0
  const matchedFields = new Set<SearchFieldName>()
  const matchedTerms = new Set<string>()

  for (const term of analysis.terms) {
    for (const field of normalizedFields) {
      const count = countOccurrences(field.text, term.text)
      if (count === 0) continue
      score += field.weight * term.weight * (1 + Math.log2(1 + count))
      matchedFields.add(field.field)
      matchedTerms.add(term.text)
    }
  }

  let phraseHit = false
  if (analysis.normalized.length >= 2) {
    for (const field of normalizedFields) {
      if (countOccurrences(field.text, analysis.normalized) > 0) {
        phraseHit = true
        score += field.weight * 2.5
      }
    }
  }

  const coverage = analysis.terms.length > 0 ? matchedTerms.size / analysis.terms.length : 0
  score += coverage * 6

  // Fuzzy title match: catches typos and inflections without turning every body token into a
  // candidate. Only terms that did not match anywhere are considered.
  let fuzzyTitle = 0
  const titleField = normalizedFields.find((field) => field.field === 'title')
  if (titleField && titleField.text) {
    const titleTokens = titleField.text.split(' ').filter((token) => token.length >= 3)
    for (const term of analysis.terms) {
      if (matchedTerms.has(term.text) || term.text.length < 3) continue
      let best = 0
      for (const token of titleTokens) {
        const similarity = diceCoefficient(term.text, token)
        if (similarity > best) best = similarity
      }
      if (best >= 0.55) {
        score += FIELD_WEIGHTS.title * term.weight * best * 0.5
        matchedFields.add('title')
        fuzzyTitle = Math.max(fuzzyTitle, best)
      }
    }
  }

  return {
    score,
    matchedFields: [...matchedFields],
    matchedTerms: [...matchedTerms],
    phraseHit,
    fuzzyTitle
  }
}

/** Strip Markdown/HTML noise and base64 payloads so a snippet is readable in a tool result. */
export function plainTextForSnippet(input: string): string {
  return input
    .replace(/data:[^\s)"']+/gi, '[media]')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[`*_>#~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Build a compact window around the first matching term.
 * The result is plain text (no Markdown markers) and is safe to put on one line of a tool result.
 */
export function snippetFor(content: string, analysis: QueryAnalysis, maxLength = 200): string {
  const plain = plainTextForSnippet(content)
  if (!plain) return ''
  const lower = plain.toLowerCase()
  let bestIndex = -1
  let bestTerm = ''
  for (const term of analysis.terms) {
    const index = lower.indexOf(term.text)
    if (index === -1) continue
    if (
      bestIndex === -1 ||
      index < bestIndex ||
      (index === bestIndex && term.text.length > bestTerm.length)
    ) {
      bestIndex = index
      bestTerm = term.text
    }
  }
  if (bestIndex === -1) {
    return plain.length > maxLength ? `${plain.slice(0, maxLength).trimEnd()}…` : plain
  }
  const before = Math.min(48, Math.floor(maxLength / 4))
  const start = Math.max(0, bestIndex - before)
  const end = Math.min(plain.length, start + maxLength)
  const slice = plain.slice(start, end).trim()
  const prefix = start > 0 ? '…' : ''
  const suffix = end < plain.length ? '…' : ''
  return `${prefix}${slice}${suffix}`
}

/** L2-normalize a vector; returns a zero vector when the input has no magnitude. */
export function normalizeVector(vector: ArrayLike<number>): Float32Array {
  const result = new Float32Array(vector.length)
  let sum = 0
  for (let i = 0; i < vector.length; i++) {
    const value = Number(vector[i]) || 0
    result[i] = value
    sum += value * value
  }
  const norm = Math.sqrt(sum)
  if (norm === 0) return result
  for (let i = 0; i < result.length; i++) result[i] /= norm
  return result
}

/** Cosine similarity; dimension mismatch returns 0 instead of NaN. */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const left = Number(a[i]) || 0
    const right = Number(b[i]) || 0
    dot += left * right
    normA += left * left
    normB += right * right
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}

/** Weighted mean of equal-length vectors (used to pool chunk vectors into a document vector). */
export function meanVector(vectors: ArrayLike<number>[], weights?: number[]): Float32Array {
  if (vectors.length === 0) return new Float32Array(0)
  const dim = vectors[0].length
  const result = new Float32Array(dim)
  let totalWeight = 0
  for (let v = 0; v < vectors.length; v++) {
    const vector = vectors[v]
    if (vector.length !== dim) continue
    const weight = weights?.[v] ?? 1
    if (!(weight > 0)) continue
    totalWeight += weight
    for (let i = 0; i < dim; i++) result[i] += (Number(vector[i]) || 0) * weight
  }
  if (totalWeight > 0) {
    for (let i = 0; i < dim; i++) result[i] /= totalWeight
  }
  return result
}

/* ────────────────────────────────────────────────────────────────────────────
   Markdown chunking
   ──────────────────────────────────────────────────────────────────────────── */

export interface MarkdownChunk {
  index: number
  /** Nearest heading of the chunk (null for text before the first heading). */
  heading: string | null
  /** Full heading path, root first. */
  headingPath: string[]
  /** Chunk body as it appears in the document (base64 payloads are kept; embedding text strips them). */
  content: string
  /** Approximate token count (CJK characters count as 1, Latin runs as length / 4). */
  tokenCount: number
}

export interface ChunkOptions {
  /** Soft maximum characters per chunk (an overlap prefix may exceed it by `overlapChars`). */
  maxChars?: number
  /**
   * Characters of the previous chunk repeated at the start of the next one. Applies both when one
   * long buffer is hard-split and across paragraph chunk boundaries inside a section.
   */
  overlapChars?: number
  /** A trailing fragment shorter than this is merged into the previous chunk when it fits. */
  minChars?: number
}

/** Rough token estimate used only for display/limits. */
export function estimateTokens(text: string): number {
  const cjk = (text.match(/[\p{Script=Han}]/gu) ?? []).length
  const rest = text.replace(/[\p{Script=Han}]/gu, '')
  return Math.ceil(cjk + rest.length / 4)
}

/** Text sent to the embedding model: heading path + body, base64 media replaced by a marker. */
export function chunkEmbeddingText(chunk: MarkdownChunk): string {
  const body = chunk.content
    .replace(/data:[^\s)"']+/gi, '[media]')
    .replace(/\s+/g, ' ')
    .trim()
  const heading = chunk.headingPath.length > 0 ? `${chunk.headingPath.join(' > ')}\n` : ''
  return `${heading}${body}`
}

function splitLongText(text: string, maxChars: number, overlapChars: number): string[] {
  if (text.length <= maxChars) return [text]
  const parts: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars)
    if (end < text.length) {
      const boundary = Math.max(
        text.lastIndexOf('\n', end),
        text.lastIndexOf('\u3002', end),
        text.lastIndexOf('. ', end),
        text.lastIndexOf('\uFF1B', end)
      )
      if (boundary > start + Math.floor(maxChars * 0.5)) end = boundary + 1
    }
    parts.push(text.slice(start, end))
    if (end >= text.length) break
    start = Math.max(start + 1, end - overlapChars)
  }
  return parts
}

/**
 * Split a Markdown document into heading-aware chunks.
 *
 * The function keeps every input character (minus the separators it introduces) so snippets remain
 * meaningful. Headings are recorded on the chunk rather than repeated in `content`.
 *
 * Overlap lifecycle (NOTES-03/NOTES-05): when a paragraph buffer is flushed, its tail becomes the
 * `overlapChars` prefix of the next chunk inside the same section, so `overlapChars` behaves as
 * documented across paragraph boundaries. A short trailing fragment is merged into the previous
 * chunk when it fits or emitted as its own chunk — it is never folded into the carry and discarded.
 * Overlap never crosses a heading boundary (the next heading would be attached to the wrong text).
 */
export function chunkMarkdown(content: string, options: ChunkOptions = {}): MarkdownChunk[] {
  const maxChars = Math.max(200, options.maxChars ?? 1200)
  const overlapChars = Math.max(0, Math.min(options.overlapChars ?? 120, Math.floor(maxChars / 4)))
  const minChars = Math.max(0, options.minChars ?? 40)
  // A chunk may exceed maxChars by at most the overlap prefix plus the paragraph separator.
  const softCap = maxChars + overlapChars + 2

  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (!normalized) return []

  const lines = normalized.split('\n')
  const sections: Array<{ heading: string | null; headingPath: string[]; lines: string[] }> = []
  const headingStack: Array<{ level: number; title: string }> = []
  let current: { heading: string | null; headingPath: string[]; lines: string[] } = {
    heading: null,
    headingPath: [],
    lines: []
  }
  let inFence = false

  const flushSection = (): void => {
    if (current.lines.some((line) => line.trim() !== '')) {
      sections.push(current)
    }
  }

  for (const line of lines) {
    // A `# comment` inside a fenced code block is code, not a heading (the graph chunker already
    // skipped fences; the retrieval chunker must do the same or snippets split mid-code).
    if (/^\s*(```|~~~)/.test(line)) {
      current.lines.push(line)
      inFence = !inFence
      continue
    }
    const match = inFence ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (match) {
      flushSection()
      const level = match[1].length
      const title = match[2].trim()
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop()
      }
      headingStack.push({ level, title })
      current = {
        heading: title,
        headingPath: headingStack.map((entry) => entry.title),
        lines: []
      }
      continue
    }
    current.lines.push(line)
  }
  flushSection()

  const chunks: MarkdownChunk[] = []
  for (const section of sections) {
    const paragraphs = section.lines.join('\n').split(/\n{2,}/)
    const firstChunkOfSection = chunks.length
    let buffer = ''
    let carry = ''

    const pushChunk = (text: string): void => {
      const chunkText = text.trim()
      if (!chunkText) return
      chunks.push({
        index: chunks.length,
        heading: section.heading,
        headingPath: section.headingPath,
        content: chunkText,
        tokenCount: estimateTokens(chunkText)
      })
    }

    const pushBuffer = (allowCarry: boolean): void => {
      const text = buffer.trim()
      buffer = ''
      if (!text) return
      const pieces = text.length > maxChars ? splitLongText(text, maxChars, overlapChars) : [text]
      for (const piece of pieces) pushChunk(piece)
      // The tail is the overlap prefix of the next chunk; only produce it when overlap is enabled.
      carry = allowCarry && overlapChars > 0 ? text.slice(-overlapChars).trim() : ''
    }

    for (const paragraph of paragraphs) {
      const text = paragraph.trim()
      if (!text) continue
      if (buffer && buffer.length + text.length + 2 > maxChars) {
        pushBuffer(true)
        // Start the next chunk with the flushed chunk's tail (NOTES-05), so a sentence that spans
        // the paragraph boundary is not duplicated without context.
        buffer = carry
      }
      buffer = buffer ? `${buffer}\n\n${text}` : text
    }

    const tail = buffer.trim()
    if (tail) {
      // NOTES-03: a tiny trailing fragment used to be folded into the carry and thrown away with
      // it. Strip the overlap prefix (already present in the previous chunk) and merge the fragment
      // into that chunk when it is short and still fits; otherwise emit it as its own chunk.
      let mergeText = tail
      if (carry && mergeText.startsWith(carry)) mergeText = mergeText.slice(carry.length).trim()
      const previous = chunks.length > firstChunkOfSection ? chunks[chunks.length - 1] : undefined
      if (
        previous &&
        mergeText.length > 0 &&
        mergeText.length < minChars &&
        previous.content.length + mergeText.length + 2 <= softCap
      ) {
        previous.content = `${previous.content}\n\n${mergeText}`.trim()
        previous.tokenCount = estimateTokens(previous.content)
      } else {
        buffer = tail
        pushBuffer(false)
      }
    }
  }

  return chunks.map((chunk, index) => ({ ...chunk, index }))
}
