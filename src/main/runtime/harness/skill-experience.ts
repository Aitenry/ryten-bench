import {
  extractSkillExperience,
  parseSkillDocument,
  type SkillSource
} from './skill-index.ts'

/**
 * Always-on "learned skill experience" digest.
 *
 * This is deliberately a derived view, not a second memory store:
 * - the source is each enabled skill's `## Experience` section (with a Pitfalls / Verification
 *   fallback for older skills);
 * - the full procedure remains in SKILL.md and is loaded on demand through the `skill` tool;
 * - a strict byte budget keeps the addition predictable and independent from the hot-memory caps.
 */

export interface SkillExperienceUsage {
  uses: number
  lastUsedAt?: string
  patchedAt?: string
}

export interface SkillExperienceEntry {
  skillId: string
  skillName: string
  text: string
}

export interface SkillExperienceResult {
  text: string
  entries: SkillExperienceEntry[]
  usedBytes: number
  limitBytes: number
}

export interface SkillExperienceOptions {
  limitBytes?: number
  maxEntries?: number
  usageBySkill?: Record<string, SkillExperienceUsage>
  /** Hot-memory entry contents, used to avoid duplicating a fact as a "skill lesson". */
  hotMemory?: string[]
}

const DEFAULT_LIMIT_BYTES = 2_048
const DEFAULT_MAX_ENTRIES = 8
const MAX_LINE_CHARS = 320
const HEADER = `\n\n## Learned Skill Experience
Auto-injected hints from enabled skills. These are not complete procedures: load the full skill with \`skill\` before applying. If a hint conflicts with the repository or the skill body, the skill body wins.`

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，。；：！？、,.;:!?()[\]{}"'“”‘’`*_~#>|/\\-]/g, '')
}

function truncate(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1).trimEnd()}…`
}

function formatLine(
  skill: SkillSource,
  bullets: string[],
  usage?: SkillExperienceUsage
): string {
  const version = skill.version ? `v${skill.version}` : ''
  const uses = usage?.uses && usage.uses > 0 ? `used ${usage.uses}×` : ''
  const meta = [version, uses].filter(Boolean).join(', ')
  return `- ${skill.id}${meta ? ` [${meta}]` : ''}: ${truncate(bullets.join(' / '), MAX_LINE_CHARS)}`
}

export function buildSkillExperienceSection(
  skills: SkillSource[],
  options: SkillExperienceOptions = {}
): SkillExperienceResult {
  const limitBytes = Math.max(256, Math.min(8_192, options.limitBytes ?? DEFAULT_LIMIT_BYTES))
  const maxEntries = Math.max(1, Math.min(20, options.maxEntries ?? DEFAULT_MAX_ENTRIES))
  const hotMemory = (options.hotMemory ?? []).map(normalizeForDedupe).filter(Boolean)

  const candidates = skills
    .map((skill) => {
      const doc = parseSkillDocument(skill)
      const usage = options.usageBySkill?.[skill.id]
      const bullets = extractSkillExperience(doc).filter((bullet) => {
        const normalized = normalizeForDedupe(bullet)
        return (
          !!normalized &&
          !hotMemory.some((entry) => entry.includes(normalized) || normalized.includes(entry))
        )
      })
      if (bullets.length === 0) return null
      return { skill, bullets, usage }
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => {
      const usesDiff = (b.usage?.uses ?? 0) - (a.usage?.uses ?? 0)
      if (usesDiff !== 0) return usesDiff
      const aUpdated = a.skill.updatedAt ?? a.usage?.patchedAt ?? ''
      const bUpdated = b.skill.updatedAt ?? b.usage?.patchedAt ?? ''
      if (aUpdated !== bUpdated) return bUpdated.localeCompare(aUpdated)
      return a.skill.id.localeCompare(b.skill.id)
    })

  const lines: string[] = []
  const entries: SkillExperienceEntry[] = []
  let usedBytes = byteLength(HEADER)
  for (const { skill, bullets, usage } of candidates) {
    if (entries.length >= maxEntries) break
    const line = formatLine(skill, bullets, usage)
    const lineBytes = byteLength(`\n${line}`)
    if (usedBytes + lineBytes > limitBytes) break
    lines.push(line)
    entries.push({
      skillId: skill.id,
      skillName: skill.name,
      text: truncate(bullets.join(' / '), MAX_LINE_CHARS)
    })
    usedBytes += lineBytes
  }

  if (lines.length === 0) {
    return { text: '', entries: [], usedBytes: 0, limitBytes }
  }
  return {
    text: `${HEADER}\n${lines.join('\n')}`,
    entries,
    usedBytes,
    limitBytes
  }
}
