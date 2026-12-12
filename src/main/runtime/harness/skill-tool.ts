import { z } from 'zod'
import { tool, type StructuredToolInterface } from '../../ai/tools'
import { mainFormat } from '../../i18n'
import { getAgentToolTexts } from '../../i18n/tool-results-agent'
import { findSkill, type SkillInfo } from './skills-core'
import {
  buildSkillToc,
  parseSkillDocument,
  readSkillDocument,
  skillBodyChars,
  SHORT_SKILL_CHARS,
  type SkillDocument,
  type SkillSection
} from './skill-index'

/**
 * `skill` tool: progressive disclosure for a skill body.
 *
 *   skill({ name })                    -> TOC (or the full body when it is short)
 *   skill({ name, section: "s2.1" })   -> one section (+ descendants), <= 4k chars
 *   skill({ name, start_line, end_line}) -> line fallback for skills without headings
 *
 * The skill body is already loaded by skills-core at Runtime construction; this module only
 * decides how much of it enters the model context. Usage is recorded on the first actual section
 * read, not on every TOC/search call.
 */
export function buildSkillTool(
  skills: SkillInfo[],
  onLoad?: (id: string) => void
): StructuredToolInterface {
  const texts = getAgentToolTexts()
  const documents = new Map<string, SkillDocument>()
  const used = new Set<string>()

  const documentOf = (skill: SkillInfo): SkillDocument => {
    const cached = documents.get(skill.id)
    if (cached) return cached
    const parsed = parseSkillDocument(skill)
    documents.set(skill.id, parsed)
    return parsed
  }

  const recordUse = (id: string): void => {
    if (used.has(id)) return
    used.add(id)
    onLoad?.(id)
  }

  const candidateList = (sections: SkillSection[]): string =>
    sections
      .slice(0, 12)
      .map(
        (section) => `- ${section.id} ${section.path} (L${section.startLine}-${section.endLine})`
      )
      .join('\n')

  return tool(
    async ({ name, section, start_line, end_line, max_chars }) => {
      const skill = findSkill(skills, name)
      if (!skill) {
        return mainFormat(texts.skill.notFound, {
          name,
          names: skills.map((item) => `${item.name} (${item.id})`).join(', ')
        })
      }

      const doc = documentOf(skill)
      const header = `# ${skill.name} (${skill.id})${
        skill.version ? ` · v${skill.version}` : ''
      }\n${skillBodyChars(skill)} chars · ${doc.sections.length} sections`

      // A selector was provided but nothing matched: return candidates instead of dumping text.
      if (section || start_line != null || end_line != null) {
        const read = readSkillDocument(doc, {
          section,
          startLine: start_line,
          endLine: end_line,
          maxChars: max_chars
        })
        if (read.missingSelector) {
          return `${header}\n\nSection "${section ?? ''}" was not found. Use one of the ids/paths from the TOC:\n\n${candidateList(
            doc.sections
          )}`
        }
        if (read.candidates && read.candidates.length > 0) {
          return `${header}\n\nSection "${section ?? ''}" is ambiguous. Choose one:\n\n${candidateList(
            read.candidates
          )}`
        }
        if (!read.content) {
          return `${header}\n\nNo content in that range. The skill has ${doc.lines.length} lines.`
        }
        recordUse(skill.id)
        const label = read.section
          ? `${read.section.id} ${read.section.path}`
          : `L${read.startLine}-${read.endLine}`
        const next =
          read.truncated && read.nextStartLine != null
            ? `\n[next: start_line=${read.nextStartLine}${
                read.section ? `, section="${read.section.id}"` : ''
              }]`
            : ''
        return `${header}\n\n## ${label} (L${read.startLine}-${read.endLine})\n${read.content}${next}`
      }

      // Short body: keep the pre-progressive behavior so small skills do not need an extra call.
      if (skillBodyChars(skill) <= SHORT_SKILL_CHARS) {
        recordUse(skill.id)
        return `${header}\n\n${skill.description ? `${skill.description}\n\n` : ''}${skill.content}`
      }

      const toc = buildSkillToc(doc)
      const suggested = doc.sections.find((section) => section.level >= 2) ?? doc.sections[0]
      const tocLabel = toc.truncated
        ? `Table of Contents (partial; ${toc.sectionCount} total sections)`
        : 'Table of Contents'
      return `${header}\n\n${skill.description ? `${skill.description}\n\n` : ''}## ${tocLabel}\n${toc.text}\n\nRead one section with \`skill({ name: "${skill.id}", section: "${suggested?.id ?? 's1'}" })\`. For keyword lookup, use \`skill_search\`.`
    },
    {
      name: 'skill',
      description:
        'Load a skill listed under "Available Skills". Without `section`, returns a compact table of contents (long skills) or the full body (short skills). Use `section` (id or heading path from the TOC) or `start_line`/`end_line` to load only the needed part. For keyword lookup across skills, use `skill_search`.',
      schema: z.object({
        name: z
          .string()
          .describe('Skill name or directory id, exactly as listed in Available Skills'),
        section: z
          .string()
          .optional()
          .describe('Section id (e.g. "s2.1") or heading path from the TOC'),
        start_line: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Fallback: first 1-based line to read when the skill has no headings'),
        end_line: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Fallback: last 1-based line to read'),
        max_chars: z
          .number()
          .int()
          .min(200)
          .max(12_000)
          .optional()
          .describe('Hard cap for this section/chunk (default 4000)')
      })
    }
  )
}
