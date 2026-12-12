import type { ExtractedEntity, ExtractedRelation, EntityStats } from './types'
import { GRAPH_MAX_CHUNK_SIZE_DEFAULT } from './config'
import { containsTerm, isWordLike } from '../search/text-search'

// ==================== Text chunking helpers ====================

/**
 * Detect scene break markers (common in fiction and other narrative text).
 * Supports --- / *** / * * * / ___ and blank-line-wrapped short centered titles.
 * Returns the list of break positions (character indexes in the text).
 */
export function findSceneBreaks(text: string): number[] {
  const positions: number[] = []

  // 1. Markdown horizontal rules: ^---+$ | ^\*{3,}$ | ^_{3,}$ | ^\* \* \*$
  const hrPattern = /^(?:---+|\*{3,}|_{3,}|(?:\* ){2,}\*|(?:- ){2,}-)$/gm
  let hrMatch: RegExpExecArray | null
  while ((hrMatch = hrPattern.exec(text)) !== null) {
    positions.push(hrMatch.index)
  }

  // 2. Short title lines surrounded by blank lines
  const sceneTitlePattern = /(?:^|\n)\s*\n(?!\s*#)(\S[^\n]{0,30}\S)\s*\n\s*\n/gm
  let stMatch: RegExpExecArray | null
  while ((stMatch = sceneTitlePattern.exec(text)) !== null) {
    const titleText = stMatch[1].trim()
    const isVeryShort = titleText.length <= 6
    if (isVeryShort) {
      positions.push(stMatch.index + stMatch[0].indexOf(titleText))
    }
  }

  // Sort and deduplicate (merge positions within 50 characters of each other)
  positions.sort((a, b) => a - b)
  const merged: number[] = []
  for (const pos of positions) {
    if (merged.length === 0 || pos - merged[merged.length - 1] > 50) {
      merged.push(pos)
    }
  }
  return merged
}

/** Overlap kept between two paragraph chunks produced while splitting one overlong section. */
const SECTION_OVERLAP_CHARS = 100

/**
 * Minimum share of a chunk that must stay available for body text when a section is split.
 *
 * Without this floor a very deep heading path could leave a body budget of a few characters: the
 * hard splitter then produced one chunk per handful of characters (a 1 MB paragraph at a
 * 7-character budget is >125k pieces), which both multiplied the payload by the repeated heading
 * prefix and used to overflow the call stack through a spread push (N2). Below the floor the whole
 * section is char-split instead, which is bounded by `O(content / maxChunkSize)`.
 */
const MIN_BODY_BUDGET_RATIO = 0.5

/**
 * Resolves a caller-supplied chunk size. A finite positive value is used as-is (tests and callers
 * may split tiny strings); anything else falls back to the default so a bad setting cannot produce
 * zero/negative chunks.
 */
function resolveChunkSize(maxChunkSize: number | undefined): number {
  return typeof maxChunkSize === 'number' && Number.isFinite(maxChunkSize) && maxChunkSize >= 1
    ? Math.floor(maxChunkSize)
    : GRAPH_MAX_CHUNK_SIZE_DEFAULT
}

/**
 * Splits text into paragraph groups no longer than `maxSize`.
 *
 * Paragraphs that fit are grouped greedily; a single paragraph bigger than the budget is hard-split
 * with {@link splitByCharOverlap}, so no returned chunk can exceed `maxSize` (NOTES-07/PERF-03).
 * Each following chunk starts with up to {@link SECTION_OVERLAP_CHARS} characters of the previous
 * one so a sentence that spans a paragraph boundary keeps its context.
 */
function splitParagraphContent(content: string, maxSize: number): string[] {
  const size = Math.max(1, Math.floor(maxSize))
  if (content.length <= size) return [content]
  const overlap = Math.min(SECTION_OVERLAP_CHARS, Math.floor(size / 2))
  const paragraphs = content
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
  if (paragraphs.length === 0) return [content]

  const chunks: string[] = []
  let current = ''
  for (const paragraph of paragraphs) {
    if (paragraph.length > size) {
      if (current) {
        chunks.push(current)
        current = ''
      }
      // Push one by one: a spread push of a large piece list can overflow the call stack (N2).
      for (const piece of splitByCharOverlap(paragraph, size, overlap)) chunks.push(piece)
      continue
    }
    const candidate = current ? `${current}\n\n${paragraph}` : paragraph
    if (candidate.length > size && current) {
      chunks.push(current)
      const tail = overlap > 0 ? current.slice(-overlap) : ''
      // Keep the overlap only when the next chunk still fits the budget.
      current =
        tail.length > 0 && tail.length + 2 + paragraph.length <= size
          ? `${tail}\n\n${paragraph}`
          : paragraph
    } else {
      current = candidate
    }
  }
  if (current) chunks.push(current)
  return chunks.length > 0 ? chunks : [content]
}

/**
 * Split text by Markdown heading levels.
 * - Preserve the heading hierarchy as context (e.g. "# A > ## B > ### C") to improve the semantic
 *   accuracy of entity extraction
 * - Skip heading lines inside code blocks (so ```java # Title``` is not mistaken for a heading)
 * - Emit the text before the first heading as its own untitled chunk (NOTES-02: preambles used to be
 *   silently dropped from graph extraction)
 * - Fall back to paragraph chunking when a single section is too long, and hard-split a single
 *   oversized paragraph so every chunk respects `maxChunkSize` (NOTES-07/PERF-03)
 * - When headings are sparse, detect scene breaks as extra split points (for fiction and other
 *   narrative text)
 */
export function splitByMarkdownHeaders(
  text: string,
  maxChunkSize = GRAPH_MAX_CHUNK_SIZE_DEFAULT
): string[] {
  const chunkSize = resolveChunkSize(maxChunkSize)
  // 1. Locate all code blocks so heading detection can skip them
  const codeBlockPattern = /```[\s\S]*?```/g
  const codeBlockRanges: Array<[number, number]> = []
  let codeMatch: RegExpExecArray | null
  while ((codeMatch = codeBlockPattern.exec(text)) !== null) {
    codeBlockRanges.push([codeMatch.index, codeMatch.index + codeMatch[0].length])
  }

  const isInCodeBlock = (pos: number): boolean =>
    codeBlockRanges.some(([start, end]) => pos >= start && pos < end)

  // 2. Locate all heading lines
  const headerPattern = /^(#+)\s+(.*)/gm

  interface HeaderInfo {
    index: number // start index of the heading line
    endIndex: number // end index of the heading line (start of the next line)
    level: number // heading level (# = 1, ## = 2, ...)
    text: string // heading text
  }

  const headers: HeaderInfo[] = []
  let headerMatch: RegExpExecArray | null
  while ((headerMatch = headerPattern.exec(text)) !== null) {
    if (!isInCodeBlock(headerMatch.index)) {
      headers.push({
        index: headerMatch.index,
        endIndex: headerMatch.index + headerMatch[0].length,
        level: headerMatch[1].length,
        text: headerMatch[2].trim()
      })
    }
  }

  // No headings: fall back to paragraph chunking
  if (headers.length === 0) {
    return fallbackParagraphChunk(text, chunkSize)
  }

  // Sparse-heading detection: long text with few headings (e.g. one # heading per chapter) →
  // inject scene breaks as virtual level-2 headings
  if (headers.length === 1 && text.length > chunkSize * 1.5) {
    const sceneBreaks = findSceneBreaks(text)
    if (sceneBreaks.length > 0) {
      // Inject each scene break as a virtual ## heading
      for (const pos of sceneBreaks) {
        // Take the first 15 characters after the break as the scene label
        const afterBreak = text.slice(pos).split('\n').slice(0, 3).join(' ').slice(0, 30).trim()
        headers.push({
          index: pos,
          endIndex: pos,
          level: 2,
          text: `[scene] ${afterBreak || '...'}`
        })
      }
      // Re-sort by position
      headers.sort((a, b) => a.index - b.index)
    }
  }

  // 3. Split by heading, carrying the full hierarchy context into each section
  const chunks: string[] = []
  const headerStack: string[] = []
  let lastEnd = 0
  // Separate from `headerStack` on purpose: before the first heading there is no context, but the
  // text still has to be emitted (NOTES-02). The stack alone used to double as "seen a heading".
  let seenHeading = false

  const pushSection = (body: string, headerPath: string | null): void => {
    const bodyContent = body.trim()
    if (!bodyContent) return
    if (headerPath === null) {
      // Untitled prefix: chunk it as plain paragraphs; a synthetic heading would mislead extraction.
      // Pushed one by one: spread-pushing an unbounded piece list can overflow the stack (N2).
      for (const chunk of fallbackParagraphChunk(bodyContent, chunkSize)) chunks.push(chunk)
      return
    }
    const fullContent = `# ${headerPath}\n\n${bodyContent}`
    if (fullContent.length > chunkSize) {
      for (const chunk of splitLongContent(fullContent, chunkSize)) chunks.push(chunk)
    } else {
      chunks.push(fullContent)
    }
  }

  for (let i = 0; i < headers.length; i++) {
    const h = headers[i]
    pushSection(text.slice(lastEnd, h.index), seenHeading ? headerStack.join(' > ') : null)

    // Update the heading stack: pop while the stack depth is >= the current level
    while (headerStack.length >= h.level) {
      headerStack.pop()
    }
    headerStack.push(h.text)
    lastEnd = h.endIndex
    seenHeading = true
  }

  // 4. Handle the last section
  if (seenHeading && lastEnd < text.length) {
    pushSection(text.slice(lastEnd), headerStack.join(' > '))
  }

  if (chunks.length > 0) return chunks
  // Heading-only text produces no body chunks; still bound the fallback so the cap cannot be
  // violated by a huge heading line.
  return text.length <= chunkSize ? [text] : splitByCharOverlap(text, chunkSize)
}

/**
 * Further split an overlong section by paragraph, keeping the heading path as a context prefix.
 * Every returned chunk is bounded by `maxSize`, including the repeated heading prefix.
 */
export function splitLongContent(fullContent: string, maxSize: number): string[] {
  const chunkSize = resolveChunkSize(maxSize)
  if (fullContent.length <= chunkSize) return [fullContent]
  const headerEnd = fullContent.indexOf('\n\n')
  if (headerEnd === -1) {
    // No clear heading/body separator: split by characters
    return splitByCharOverlap(fullContent, chunkSize)
  }

  const headerPrefix = fullContent.slice(0, headerEnd)
  const body = fullContent.slice(headerEnd + 2)

  // Every chunk repeats the heading context, so the body budget must exclude it. A heading path
  // that leaves only a sliver of body (pathological documents) falls back to a plain character
  // split of the whole content: repeating the prefix per tiny chunk would multiply memory by the
  // prefix and produce a pathological chunk count (N2), and every chunk stays bounded either way.
  const minBodyBudget = Math.max(1, Math.floor(chunkSize * MIN_BODY_BUDGET_RATIO))
  const bodyBudget = chunkSize - headerPrefix.length - 2
  if (bodyBudget < minBodyBudget) return splitByCharOverlap(fullContent, chunkSize)

  const bodyChunks = splitParagraphContent(body, bodyBudget)
  return bodyChunks.map((bodyChunk) => `${headerPrefix}\n\n${bodyChunk}`)
}

/**
 * Plain character-level overlapping split (fallback when there are no headings).
 *
 * The overlap is clamped below `maxSize` so the step always advances: before this guard a
 * `maxSize <= overlap` call looped forever (PERF-04). A non-positive/non-finite `maxSize` is a
 * programmer error and throws.
 */
export function splitByCharOverlap(text: string, maxSize: number, overlap = 200): string[] {
  if (!Number.isFinite(maxSize) || maxSize < 1) {
    throw new RangeError(
      `splitByCharOverlap: maxSize must be a positive finite number, received ${String(maxSize)}`
    )
  }
  const size = Math.floor(maxSize)
  // Keep the step at least half the chunk: a configured overlap equal to or wider than the chunk
  // cannot be honoured without non-termination, so it is clamped rather than trusted.
  const safeOverlap = Math.min(
    Math.max(0, Number.isFinite(overlap) ? Math.floor(overlap) : 0),
    Math.floor(size / 2)
  )
  if (text.length <= size) return [text]

  const chunks: string[] = []
  const step = size - safeOverlap
  for (let start = 0; start < text.length; start += step) {
    chunks.push(text.slice(start, Math.min(start + size, text.length)))
  }
  return chunks
}

/**
 * Paragraph-level fallback chunking (used when there are no Markdown headings).
 * A single oversized paragraph is hard-split so the cap holds (NOTES-07/PERF-03).
 */
export function fallbackParagraphChunk(text: string, maxSize: number): string[] {
  const chunkSize = resolveChunkSize(maxSize)
  if (text.length <= chunkSize) return [text]
  return splitParagraphContent(text, chunkSize)
}

/**
 * Precompute: batch check which entities appear in the text (case-insensitive).
 *
 * Latin/alphanumeric names are matched on word boundaries so "AI" no longer matches inside "said"
 * and "React" does not match inside "Reaction" (NOTES-06); names containing punctuation or spaces
 * keep the plain substring rule. CJK letters count as term boundaries too, so kana/Hangul and
 * mixed-script names (`トヨタ`, `第5章`, `3D打印`, `A股`) still match inside no-space text (N1).
 * The boundary predicate is shared with the retrieval search module so both surfaces agree on what
 * counts as a word.
 *
 * The prepared form is cached per names array instance (WeakMap): the graph build re-uses the same
 * array for every chunk, which keeps the O(chunks x entities) cross-chunk phase from re-deriving the
 * word-likeness of thousands of names per chunk.
 */
interface PreparedEntityName {
  name: string
  needle: string
  wordLike: boolean
}

const preparedEntityNames = new WeakMap<readonly string[], PreparedEntityName[]>()

function prepareEntityNames(entityNames: readonly string[]): PreparedEntityName[] {
  const cached = preparedEntityNames.get(entityNames)
  if (cached) return cached
  const prepared = entityNames.map((name) => {
    const needle = name.toLowerCase()
    return { name, needle, wordLike: isWordLike(needle) }
  })
  preparedEntityNames.set(entityNames, prepared)
  return prepared
}

export function filterEntitiesInText(entityNames: string[], text: string): string[] {
  const lowerText = text.toLowerCase()
  return prepareEntityNames(entityNames)
    .filter((candidate) => containsTerm(lowerText, candidate.needle, candidate.wordLike))
    .map((candidate) => candidate.name)
}

/** NFKC + lower-case + collapsed whitespace form used to compare a title with a heading. */
function normalizeHeadingText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Strips the optional closing hash sequence of a closed ATX heading (`# Title #` / `## Title ##`).
 *
 * CommonMark allows a closing run of `#` characters after the heading text; without stripping it a
 * closed heading is not recognized as equal to the title and the title is prepended redundantly
 * (`"Title\n# Title #\nbody"`, N3).
 */
function stripAtxClosingHashes(headingText: string): string {
  return headingText.replace(/\s+#+\s*$/, '').trim()
}

/**
 * Assemble document content, avoiding duplication when the title repeats the first-line heading.
 * For example, when title is "Chapter 4" and content is "# Chapter 4\n...", the title is not
 * prepended again. Closed ATX headings (`# Chapter 4 #`) count as the same heading (N3).
 *
 * Only a normalized **equality** skips the prepend (NOTES-08): bidirectional substring containment
 * used to treat a short title such as "Note" as identical to "# Notebook setup", silently dropping
 * the title from the graph extraction input.
 */
export function assembleDocContent(title: string, content: string): string {
  const trimmedContent = content.trimStart()
  // Check whether content's first line is a Markdown heading equal to the title
  const firstLine = trimmedContent.split('\n')[0] || ''
  const headingMatch = firstLine.match(/^#+\s+(.*)/)
  if (headingMatch) {
    const headingText = stripAtxClosingHashes(headingMatch[1])
    if (normalizeHeadingText(headingText) === normalizeHeadingText(title)) {
      return trimmedContent
    }
  }
  return `${title}\n${trimmedContent}`
}

// ==================== Confidence calculation ====================

export function calculateStatConfidence(
  entity: ExtractedEntity & { relationCount?: number },
  stats: EntityStats
): number {
  const docFreqScore = Math.min(entity.source_doc_ids.length / stats.totalDocs, 1)
  const relationScore =
    stats.totalRelations > 0 ? Math.min((entity.relationCount ?? 0) / stats.totalRelations, 0.5) : 0
  const descScore = Math.min(entity.description.length / 15, 1)

  const combined = docFreqScore * 0.4 + relationScore * 0.3 + descScore * 0.3
  return Math.max(0.3, Math.min(1.0, combined))
}

export function applyHybridConfidence(
  entities: ExtractedEntity[],
  relations: (ExtractedRelation & { source_note_id: number })[],
  llmWeight: number = 0.6,
  statWeight: number = 0.4
): ExtractedEntity[] {
  const entityRelationCount = new Map<string, number>()
  for (const rel of relations) {
    entityRelationCount.set(rel.source, (entityRelationCount.get(rel.source) || 0) + 1)
    entityRelationCount.set(rel.target, (entityRelationCount.get(rel.target) || 0) + 1)
  }

  const allDocIds = new Set<number>()
  for (const entity of entities) {
    entity.source_doc_ids.forEach((id) => allDocIds.add(id))
  }

  const stats: EntityStats = {
    relationCount: relations.length,
    totalEntities: entities.length,
    totalDocs: allDocIds.size || 1,
    totalRelations: relations.length
  }

  return entities.map((entity) => {
    const statScore = calculateStatConfidence(
      { ...entity, relationCount: entityRelationCount.get(entity.name) || 0 },
      stats
    )
    const finalConfidence = Math.max(
      0.3,
      Math.min(1.0, entity.confidence * llmWeight + statScore * statWeight)
    )
    return { ...entity, confidence: finalConfidence }
  })
}
