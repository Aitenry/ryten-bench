import * as fs from 'fs'
import * as path from 'path'
import logger from 'electron-log'
import { SKILL_FILE } from '../../../shared/plugin/package'

/**
 * Skill loader — replaces the skills middleware
 *
 * Directory convention (same as the harness-list-skills IPC): every subdirectory of skillsPath that
 * contains SKILL.md is a skill, and the head of SKILL.md is YAML frontmatter (name / description).
 *
 * Injection strategy: the system prompt only carries the **index** (name + description + one line
 * "load it with the skill tool"), and the body is returned by the `skill` tool on demand. An early
 * implementation put every skill body (up to 4k) straight into the prompt, which ate the 16k budget
 * once there were many skills and cost on every turn; with on-demand loading the prompt cost grows
 * linearly with the number of skills but stays small, and bodies enter the context only when they
 * are actually used.
 */

export interface SkillInfo {
  /** Skill directory name (stable ID) */
  id: string
  /** name from frontmatter, falling back to the directory name */
  name: string
  /** description from frontmatter */
  description: string
  /** SKILL.md body (frontmatter removed; only pathological files are truncated) */
  content: string
  /** Frontmatter version, used by the experience digest and TOC metadata. */
  version?: string
  /** Frontmatter updated_at; feeds experience ranking and display. */
  updatedAt?: string
}

export interface SkillLoaderOptions {
  skillsPath?: string
  /** Enabled skill ids; undefined means all are enabled */
  enabledSkills?: string[]
  /** When false, keep only metadata (id/name/description/version); skip retaining the body. */
  includeContent?: boolean
}

/**
 * Full-body cap. Progressive loading keeps the *model response* small (TOC / section / search),
 * so the loader must not truncate at the old 32k tool-output size: that would make sections after
 * 32k permanently unreachable. The write path for agent-authored skills still uses SkillStore's
 * 32k body validation; this larger cap only protects against pathological hand-written files.
 */
const MAX_SKILL_CHARS = 512_000

/** Parse SKILL.md frontmatter (same logic as the harness-list-skills IPC) */
function parseSkillFrontmatter(content: string): {
  name?: string
  description?: string
  version?: string
  updatedAt?: string
} {
  const fm = content.match(/^---\s*\n([\s\S]*?)\n---/)
  if (!fm) return {}
  const name = fm[1].match(/^name:\s*(.+)$/m)?.[1]?.trim()
  const description = fm[1].match(/^description:\s*(.+)$/m)?.[1]?.trim()
  const version = fm[1].match(/^version:\s*(.+)$/m)?.[1]?.trim()
  const updatedAt = fm[1].match(/^updated_at:\s*(.+)$/m)?.[1]?.trim()
  return { name, description, version, updatedAt }
}

/** Scan and load the skill list */
export function loadSkills(options: SkillLoaderOptions): SkillInfo[] {
  if (!options.skillsPath) return []
  const skills: SkillInfo[] = []
  try {
    const entries = fs.readdirSync(options.skillsPath, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (options.enabledSkills && !options.enabledSkills.includes(entry.name)) continue
      const skillMdPath = path.join(options.skillsPath, entry.name, SKILL_FILE)
      try {
        fs.accessSync(skillMdPath, fs.constants.R_OK)
        const content = fs.readFileSync(skillMdPath, 'utf-8')
        const { name, description, version, updatedAt } = parseSkillFrontmatter(content)
        // Strip the frontmatter, keep the body
        const body = content.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '').trim()
        const includeContent = options.includeContent !== false
        skills.push({
          id: entry.name,
          name: name ?? entry.name,
          description: description ?? '',
          content: !includeContent
            ? ''
            : body.length > MAX_SKILL_CHARS
              ? body.slice(0, MAX_SKILL_CHARS) + '\n... (truncated)'
              : body,
          ...(version ? { version } : {}),
          ...(updatedAt ? { updatedAt } : {})
        })
      } catch {
        // SKILL.md is unreadable: skip
      }
    }
  } catch (err) {
    logger.warn('[Skills] Failed to scan skills directory:', err)
  }
  return skills
}

/**
 * Skill index section (system prompt): lists only names, ids and descriptions, and tells the model
 * to load bodies with the `skill` tool.
 *
 * Each entry has a fixed format so the model can pass precise arguments: `- <name> (<id>):
 * <description>`.
 */
export function buildSkillsPromptSection(skills: SkillInfo[]): string {
  if (skills.length === 0) return ''
  const lines = skills.map((skill) => {
    const description = skill.description ? `: ${skill.description}` : ''
    return `- ${skill.name} (${skill.id})${description}`
  })
  return [
    '',
    '## Available Skills',
    'Each line is `name (id): description`. When a request matches a skill, call the `skill` tool with its name or id first to get its table of contents. Read only the section you need with `skill({ name, section })`, or locate it with `skill_search`; do not guess a skill body from its description.',
    ...lines
  ].join('\n')
}

/**
 * Lightweight existence check for the dynamic-loading prompt. Reads only directory entries /
 * SKILL.md presence, never skill bodies, so "no skill selected but skills exist" does not pay for
 * loading every file.
 */
export function hasSkillFiles(skillsPath?: string): boolean {
  if (!skillsPath) return false
  try {
    for (const entry of fs.readdirSync(skillsPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const file = path.join(skillsPath, entry.name, SKILL_FILE)
      try {
        fs.accessSync(file, fs.constants.R_OK)
        return true
      } catch {
        // this directory is not a readable skill; keep looking
      }
    }
  } catch {
    return false
  }
  return false
}

/** Find a skill by name or id (name compare is case-insensitive; exact id match wins) */
export function findSkill(skills: SkillInfo[], nameOrId: string): SkillInfo | undefined {
  const needle = nameOrId.trim()
  if (!needle) return undefined
  const byId = skills.find((skill) => skill.id === needle)
  if (byId) return byId
  const lowered = needle.toLowerCase()
  return (
    skills.find((skill) => skill.name.toLowerCase() === lowered) ??
    skills.find((skill) => skill.id.toLowerCase() === lowered)
  )
}
