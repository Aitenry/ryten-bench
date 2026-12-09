/**
 * Skill document indexing for progressive loading.
 *
 * A selected skill is still read into memory (see skills-core.loadSkills), but its body must not
 * be dumped into the model context when it is long. This module turns one body into:
 *   - a stable section tree (heading ids such as `s3.2` + line ranges),
 *   - a compact table of contents,
 *   - a single-section read with chunking,
 *   - deterministic search hits over lines/sections,
 *   - compact `## Experience` bullets for the always-on experience digest.
 *
 * Deliberately dependency-free (no Electron, i18n or I/O) so the parser and budgets can be tested
 * directly under plain Node.
 */

/** Structural shape shared by skills-core's SkillInfo and test fixtures. */
export interface SkillSource {
  id: string
  name: string
  description: string
  content: string
  version?: string
  updatedAt?: string
}

export interface SkillSection {
  /** Stable within one document: s1, s1.1, ...; line windows use L1-100. */
  id: string
  /** Human-readable heading path, used as a fallback selector. */
  path: string
  title: string
  /** Heading level; line-window fallbacks use 1. */
  level: number
  /** 1-based, inclusive. */
  startLine: number
  /** 1-based, inclusive. */
  endLine: number
  charCount: number
}

export interface SkillDocument {
  skillId: string
  body: string
  lines: string[]
  sections: SkillSection[]
}

export interface SkillTocOptions {
  maxSections?: number
  maxChars?: number
}

export interface SkillTocResult {
  text: string
  truncated: boolean
  sectionCount: number
}

export interface SkillReadOptions {
  /** Section id or heading path. */
  section?: string
  startLine?: number
  endLine?: number
  maxChars?: number
}

export interface SkillReadResult {
  section: SkillSection | null
  /** Empty when the selector did not resolve. */
  content: string
  /** Actual first/last line included in `content` (1-based). */
  startLine: number
  endLine: number
  truncated: boolean
  /** First line not included, for a follow-up read. */
  nextStartLine?: number
  /** Populated when a title/path matches more than one section. */
  candidates?: SkillSection[]
  /** True when a section selector was provided but nothing matched. */
  missingSelector?: boolean
}

export interface SkillSearchOptions {
  /** Optional skill id/name filter; applied by the caller across a list too. */
  skill?: string
  regex?: boolean
  caseSensitive?: boolean
  /** Restrict hits to a section path prefix (case-insensitive). */
  heading?: string
  contextLines?: number
  maxResults?: number
  maxChars?: number
}

export interface SkillSearchHit {
  skillId: string
  skillName: string
  sectionId: string
  sectionPath: string
  line: number
  text: string
  before: string[]
  after: string[]
}

export interface SkillSearchResult {
  hits: SkillSearchHit[]
  truncated: boolean
  scannedSkills: number
}

const DEFAULT_TOC_MAX_SECTIONS = 120
const DEFAULT_TOC_MAX_CHARS = 3_000
export const DEFAULT_SKILL_READ_CHARS = 4_000
export const DEFAULT_SKILL_SEARCH_RESULTS = 10
export const DEFAULT_SKILL_SEARCH_CHARS = 4_000
/** Bodies up to this size are returned whole on the first `skill` call. */
export const SHORT_SKILL_CHARS = 4_000
const LINE_WINDOW = 100
const MAX_EXPERIENCE_BULLETS = 2
const MAX_EXPERIENCE_CHARS = 240

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const FENCE_RE = /^\s*(```|~~~)/
const BULLET_RE = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/

function normalizeBody(content: string): string {
  return content.replace(/\r\n?/g, '\n')
}

function isFenceLine(line: string): boolean {
  return FENCE_RE.test(line)
}

function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
}

/**
 * Parse heading structure. Headings inside fenced code blocks are ignored on purpose: shell
 * snippets such as `# install dependencies` are comments, not document sections.
 */
function headingCandidates(lines: string[]): Array<{ level: number; title: string; line: number }> {
  const out: Array<{ level: number; title: string; line: number }> = []
  let fence: string | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (isFenceLine(line)) {
      if (fence === null) fence = line.trim().slice(0, 3)
      else if (line.trim().startsWith(fence)) fence = null
      continue
    }
    if (fence !== null) continue
    const match = HEADING_RE.exec(line)
    if (!match) continue
    const title = cleanInlineMarkdown(match[2])
    if (!title) continue
    out.push({ level: match[1].length, title, line: i + 1 })
  }
  return out
}

function charCountOf(lines: string[], startLine: number, endLine: number): number {
  if (endLine < startLine) return 0
  return lines.slice(startLine - 1, endLine).join('\n').length
}

function assignSectionIds(
  headings: Array<{ level: number; title: string; line: number }>
): Array<Pick<SkillSection, 'id' | 'path' | 'title' | 'level' | 'startLine'>> {
  const out: Array<Pick<SkillSection, 'id' | 'path' | 'title' | 'level' | 'startLine'>> = []
  const stack: Array<{ level: number; id: string; path: string; childCount: number }> = []
  let rootCount = 0

  for (const heading of headings) {
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) stack.pop()
    let id: string
    let path: string
    if (stack.length === 0) {
      rootCount += 1
      id = `s${rootCount}`
      path = heading.title
    } else {
      const parent = stack[stack.length - 1]
      parent.childCount += 1
      id = `${parent.id}.${parent.childCount}`
      path = `${parent.path} / ${heading.title}`
    }
    stack.push({ level: heading.level, id, path, childCount: 0 })
    out.push({
      id,
      path,
      title: heading.title,
      level: heading.level,
      startLine: heading.line
    })
  }
  return out
}

function closeSectionEnds(
  sections: Array<Pick<SkillSection, 'id' | 'path' | 'title' | 'level' | 'startLine'>>,
  totalLines: number
): SkillSection[] {
  const withEnds = sections.map((section) => ({ ...section, endLine: totalLines }))
  for (let i = 0; i < withEnds.length; i += 1) {
    const current = withEnds[i]
    let end = totalLines
    for (let j = i + 1; j < withEnds.length; j += 1) {
      if (withEnds[j].level <= current.level) {
        end = withEnds[j].startLine - 1
        break
      }
    }
    current.endLine = Math.max(current.startLine - 1, end)
  }
  return withEnds.map((section) => ({
    ...section,
    charCount: 0
  }))
}

function lineWindowSections(lines: string[]): SkillSection[] {
  if (lines.length === 0) return []
  const sections: SkillSection[] = []
  for (let start = 1; start <= lines.length; start += LINE_WINDOW) {
    const end = Math.min(lines.length, start + LINE_WINDOW - 1)
    const hasContent = lines.slice(start - 1, end).some((line) => line.trim().length > 0)
    if (!hasContent) continue
    const id = `L${start}-${end}`
    sections.push({
      id,
      path: id,
      title: `Lines ${start}-${end}`,
      level: 1,
      startLine: start,
      endLine: end,
      charCount: charCountOf(lines, start, end)
    })
  }
  return sections
}

/** Build the section index for one skill body. */
export function parseSkillDocument(skill: SkillSource): SkillDocument {
  const body = normalizeBody(skill.content ?? '')
  const lines = body.split('\n')
  const headings = headingCandidates(lines)
  let sections: SkillSection[]

  if (headings.length === 0) {
    sections = lineWindowSections(lines)
  } else {
    const raw = assignSectionIds(headings)
    // Keep a readable prologue (content before the first heading) accessible from the TOC.
    const firstHeadingLine = headings[0].line
    const prelude = lines
      .slice(0, firstHeadingLine - 1)
      .some((line) => line.trim().length > 0)
    const withPrelude = prelude
      ? [
          {
            id: 's0',
            path: 'Preamble',
            title: 'Preamble',
            level: 1,
            startLine: 1
          },
          ...raw
        ]
      : raw
    sections = closeSectionEnds(withPrelude, lines.length).map((section) => ({
      ...section,
      charCount: charCountOf(lines, section.startLine, section.endLine)
    }))
  }

  return {
    skillId: skill.id,
    body,
    lines,
    sections
  }
}

/** Compact table of contents. The caller supplies the skill header/metadata. */
export function buildSkillToc(
  document: SkillDocument,
  options: SkillTocOptions = {}
): SkillTocResult {
  const maxSections = options.maxSections ?? DEFAULT_TOC_MAX_SECTIONS
  const maxChars = options.maxChars ?? DEFAULT_TOC_MAX_CHARS
  if (document.sections.length === 0) {
    return { text: '(empty skill body)', truncated: false, sectionCount: 0 }
  }

  const lines: string[] = []
  let used = 0
  let included = 0
  for (const section of document.sections) {
    const prefix = '  '.repeat(Math.max(0, section.level - 1))
    const line = `${prefix}- ${section.id} ${'#'.repeat(section.level)} ${section.title} (L${section.startLine}-${section.endLine}, ${section.charCount} chars)`
    if (included >= maxSections || used + line.length + 1 > maxChars) break
    lines.push(line)
    used += line.length + 1
    included += 1
  }

  const truncated = included < document.sections.length
  if (truncated) {
    const note = `... ${document.sections.length - included} more sections omitted; use skill_search to locate one.`
    if (used + note.length + 1 <= maxChars) lines.push(note)
  }
  return { text: lines.join('\n'), truncated, sectionCount: document.sections.length }
}

function normalizeSelector(value: string): string {
  return cleanInlineMarkdown(value)
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

/** Resolve an id / heading path / heading title. Ambiguous titles return candidates. */
export function resolveSkillSection(
  document: SkillDocument,
  selector: string
): { section?: SkillSection; candidates?: SkillSection[] } {
  const needle = selector.trim()
  if (!needle) return {}
  const byId = document.sections.find((section) => section.id === needle)
  if (byId) return { section: byId }
  const normalized = normalizeSelector(needle)
  const byPath = document.sections.filter(
    (section) => normalizeSelector(section.path) === normalized
  )
  if (byPath.length === 1) return { section: byPath[0] }
  if (byPath.length > 1) return { candidates: byPath }
  const byTitle = document.sections.filter(
    (section) => normalizeSelector(section.title) === normalized
  )
  if (byTitle.length === 1) return { section: byTitle[0] }
  if (byTitle.length > 1) return { candidates: byTitle }
  return {}
}

function clampLine(value: number | undefined, total: number): number | undefined {
  if (value == null || !Number.isFinite(value)) return undefined
  return Math.max(1, Math.min(total, Math.floor(value)))
}

/** Read one section (including descendants) or a line range, with a hard character budget. */
export function readSkillDocument(
  document: SkillDocument,
  options: SkillReadOptions = {}
): SkillReadResult {
  const total = document.lines.length
  let resolved: SkillSection | null = null
  let candidates: SkillSection[] | undefined
  let startLine: number | undefined
  let endLine: number | undefined

  if (options.section) {
    const match = resolveSkillSection(document, options.section)
    if (match.candidates) candidates = match.candidates
    if (match.section) {
      resolved = match.section
      startLine = match.section.startLine
      endLine = match.section.endLine
    } else if (!match.candidates) {
      // Never fall back to the whole body for a typo: that would silently dump the first chunk
      // instead of telling the model which selector was invalid.
      return {
        section: null,
        content: '',
        startLine: 1,
        endLine: 0,
        truncated: false,
        missingSelector: true
      }
    }
  }
  if (startLine == null) startLine = clampLine(options.startLine, total)
  if (endLine == null) endLine = clampLine(options.endLine, total)
  if (startLine == null) startLine = 1
  if (endLine == null) endLine = total
  if (endLine < startLine) {
    return {
      section: resolved,
      content: '',
      startLine,
      endLine: startLine - 1,
      truncated: false,
      ...(candidates ? { candidates } : {})
    }
  }

  const maxChars = Math.max(200, options.maxChars ?? DEFAULT_SKILL_READ_CHARS)
  const out: string[] = []
  let used = 0
  let nextStartLine: number | undefined
  let includedEnd = startLine - 1

  for (let lineNo = startLine; lineNo <= endLine; lineNo += 1) {
    const line = document.lines[lineNo - 1] ?? ''
    const added = line.length + (out.length > 0 ? 1 : 0)
    if (out.length > 0 && used + added > maxChars) {
      nextStartLine = lineNo
      break
    }
    if (out.length === 0 && line.length > maxChars) {
      out.push(truncateText(line, maxChars))
      used = maxChars
      includedEnd = lineNo
      if (lineNo < endLine) nextStartLine = lineNo + 1
      break
    }
    out.push(line)
    used += added
    includedEnd = lineNo
  }

  return {
    section: resolved,
    content: out.join('\n'),
    startLine,
    endLine: includedEnd,
    truncated: nextStartLine != null,
    ...(nextStartLine != null ? { nextStartLine } : {}),
    ...(candidates ? { candidates } : {})
  }
}

function sectionForLine(document: SkillDocument, lineNo: number): SkillSection | undefined {
  let found: SkillSection | undefined
  for (const section of document.sections) {
    if (section.startLine <= lineNo && lineNo <= section.endLine) found = section
  }
  return found
}

function safeRegex(query: string, caseSensitive: boolean): RegExp | null {
  try {
    return new RegExp(query, caseSensitive ? 'u' : 'iu')
  } catch {
    return null
  }
}

/** Search one or more indexed skills. Results are snippets, never full sections. */
export function searchSkillDocuments(
  documents: Array<{ skill: SkillSource; document: SkillDocument }>,
  query: string,
  options: SkillSearchOptions = {}
): SkillSearchResult {
  const trimmed = query.trim()
  const maxResults = Math.max(1, Math.min(50, options.maxResults ?? DEFAULT_SKILL_SEARCH_RESULTS))
  const maxChars = Math.max(200, Math.min(20_000, options.maxChars ?? DEFAULT_SKILL_SEARCH_CHARS))
  const contextLines = Math.max(0, Math.min(5, options.contextLines ?? 0))
  const needle = trimmed.toLowerCase()
  const regex = options.regex
    ? safeRegex(trimmed, options.caseSensitive === true)
    : null
  if (!trimmed || (options.regex && !regex)) {
    return { hits: [], truncated: false, scannedSkills: 0 }
  }

  const hits: SkillSearchHit[] = []
  let used = 0
  let truncated = false
  let scannedSkills = 0
  const skillFilter = normalizeSelector(options.skill ?? '')
  const headingFilter = normalizeSelector(options.heading ?? '')
  const matchedSkill = (skill: SkillSource): boolean => {
    if (!skillFilter) return true
    return (
      normalizeSelector(skill.id) === skillFilter ||
      normalizeSelector(skill.name) === skillFilter
    )
  }

  for (const { skill, document } of documents) {
    if (!matchedSkill(skill)) continue
    scannedSkills += 1
    for (let index = 0; index < document.lines.length; index += 1) {
      const line = document.lines[index]
      if (!line.trim()) continue
      const section = sectionForLine(document, index + 1)
      if (headingFilter) {
        const path = normalizeSelector(section?.path ?? '')
        // Match a heading or its subtree, not an arbitrary substring: `Rollout` matches
        // "K8s Deploy / Rollout / Render", but not "K8s Deploy / Rollback".
        const exact =
          path === headingFilter ||
          path.startsWith(`${headingFilter} /`) ||
          path.includes(` / ${headingFilter}`) ||
          path.endsWith(` / ${headingFilter}`)
        if (!exact) continue
      }
      let matched = false
      if (regex) {
        regex.lastIndex = 0
        matched = regex.test(line)
      } else if (options.caseSensitive) {
        matched = line.includes(trimmed)
      } else {
        matched = line.toLowerCase().includes(needle)
      }
      if (!matched) continue

      const before: string[] = []
      const after: string[] = []
      for (let i = Math.max(0, index - contextLines); i < index; i += 1) {
        before.push((document.lines[i] ?? '').trim())
      }
      for (let i = index + 1; i <= Math.min(document.lines.length - 1, index + contextLines); i += 1) {
        after.push((document.lines[i] ?? '').trim())
      }
      const text = truncateText(line.trim(), 320)
      const cost = text.length + before.join('').length + after.join('').length + 80
      if (hits.length >= maxResults || used + cost > maxChars) {
        truncated = true
        break
      }
      hits.push({
        skillId: skill.id,
        skillName: skill.name,
        sectionId: section?.id ?? '',
        sectionPath: section?.path ?? '',
        line: index + 1,
        text,
        before,
        after
      })
      used += cost
    }
    if (truncated) break
  }

  return { hits, truncated, scannedSkills }
}

function extractBullets(document: SkillDocument, section: SkillSection): string[] {
  const text = document.lines
    .slice(section.startLine - 1, section.endLine)
    .join('\n')
  const bullets: string[] = []
  for (const line of text.split('\n')) {
    const match = BULLET_RE.exec(line)
    if (match) {
      const clean = cleanInlineMarkdown(match[1])
      if (clean) bullets.push(clean)
    }
  }
  if (bullets.length > 0) return bullets
  return text
    .split('\n')
    .map((line) => cleanInlineMarkdown(line))
    .filter(Boolean)
    .slice(0, 1)
}

/**
 * Extract the compact experience lines used by the always-on injection:
 * prefer `## Experience`, fall back to `## Pitfalls` + `## Verification`.
 */
export function extractSkillExperience(document: SkillDocument): string[] {
  const byTitle = (title: string): SkillSection[] =>
    document.sections.filter(
      (section) => normalizeSelector(section.title) === normalizeSelector(title)
    )
  let sections = byTitle('Experience')
  if (sections.length === 0) sections = [...byTitle('Pitfalls'), ...byTitle('Verification')]
  const bullets: string[] = []
  for (const section of sections) {
    for (const bullet of extractBullets(document, section)) {
      const clean = truncateText(bullet, MAX_EXPERIENCE_CHARS)
      if (clean && !bullets.includes(clean)) bullets.push(clean)
    }
  }
  return bullets.slice(0, MAX_EXPERIENCE_BULLETS)
}

/** Whether a document has a usable experience section (used to skip unnecessary work early). */
export function hasSkillExperience(document: SkillDocument): boolean {
  return extractSkillExperience(document).length > 0
}

/** Total body length for display / short-skill decisions. */
export function skillBodyChars(skill: SkillSource): number {
  return normalizeBody(skill.content ?? '').length
}
