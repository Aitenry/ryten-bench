import { z } from 'zod'
import { tool, type StructuredToolInterface } from '../../ai/tools'
import type { SkillInfo } from './skills-core'
import {
  parseSkillDocument,
  searchSkillDocuments,
  type SkillDocument,
  type SkillSearchHit
} from './skill-index'

/**
 * `skill_search`: find a section/line across enabled skills without loading bodies.
 *
 * The result is intentionally a snippet list, never a full section. The model uses the section id
 * or line range in the follow-up `skill({ section })` call.
 */
export function buildSkillSearchTool(skills: SkillInfo[]): StructuredToolInterface {
  const documents = new Map<string, SkillDocument>()
  const docs = (): Array<{ skill: SkillInfo; document: SkillDocument }> =>
    skills.map((skill) => {
      const cached = documents.get(skill.id)
      const document = cached ?? parseSkillDocument(skill)
      if (!cached) documents.set(skill.id, document)
      return { skill, document }
    })

  const formatHit = (hit: SkillSearchHit): string => {
    const lines: string[] = []
    const label = hit.sectionPath || hit.sectionId || 'skill body'
    lines.push(
      `- ${hit.skillId} / ${label}${hit.sectionId ? ` (${hit.sectionId})` : ''} L${hit.line}`
    )
    const beforeStart = Math.max(1, hit.line - hit.before.length)
    hit.before.forEach((text, index) => {
      lines.push(`  L${beforeStart + index}: ${text}`)
    })
    lines.push(`  L${hit.line}: ${hit.text}`)
    hit.after.forEach((text, index) => {
      lines.push(`  L${hit.line + index + 1}: ${text}`)
    })
    return lines.join('\n')
  }

  return tool(
    async ({
      query,
      skill,
      regex,
      case_sensitive,
      heading,
      context_lines,
      max_results,
      max_chars
    }) => {
      if (regex) {
        try {
          new RegExp(query, case_sensitive ? 'u' : 'iu')
        } catch (err) {
          return `Invalid regex for skill_search: ${(err as Error).message}`
        }
      }
      if (skill) {
        const needle = skill.trim().toLowerCase()
        const exists = skills.some(
          (item) => item.id.toLowerCase() === needle || item.name.toLowerCase() === needle
        )
        if (!exists) {
          return `Skill "${skill}" is not enabled. Enabled skills: ${skills.map((item) => item.id).join(', ')}`
        }
      }
      const limit = Math.max(200, Math.min(12_000, max_chars ?? 4_000))
      const result = searchSkillDocuments(docs(), query, {
        skill,
        regex,
        caseSensitive: case_sensitive,
        heading,
        contextLines: context_lines,
        maxResults: max_results,
        maxChars: limit
      })
      if (result.hits.length === 0) {
        return `No matches for "${query}" in ${result.scannedSkills} enabled skill(s). Try a different query, or call skill({ name }) to read a table of contents.`
      }
      let text = `# Skill search: "${query}" (${result.hits.length} hit(s)${
        result.truncated ? ', truncated' : ''
      })\n\n${result.hits.map(formatHit).join('\n\n')}`
      if (text.length > limit) text = `${text.slice(0, limit - 1)}…`
      return text
    },
    {
      name: 'skill_search',
      description:
        'Search enabled skills for a literal string or regex and return matching line snippets with section ids. This does not load a full body; follow up with skill({ name, section }) to read a hit. Use heading to restrict to a heading path (e.g. "Rollout").',
      schema: z.object({
        query: z.string().min(1).max(200).describe('Literal text or regex to search for'),
        skill: z
          .string()
          .optional()
          .describe('Optional skill id/name; omit to search every enabled skill'),
        regex: z.boolean().optional().describe('Treat query as a regular expression'),
        case_sensitive: z.boolean().optional().describe('Match case exactly (default false)'),
        heading: z
          .string()
          .optional()
          .describe('Only search inside this heading path (exact heading or its subtree)'),
        context_lines: z
          .number()
          .int()
          .min(0)
          .max(5)
          .optional()
          .describe('Lines of context around each hit (default 0)'),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe('Maximum hits (default 10)'),
        max_chars: z
          .number()
          .int()
          .min(200)
          .max(12_000)
          .optional()
          .describe('Response character cap (default 4000)')
      })
    }
  )
}
