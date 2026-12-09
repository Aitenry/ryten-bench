import { z } from 'zod'
import { tool, type StructuredToolInterface } from '../../../ai/tools'
import type { RuntimeMemoryController } from '../mnemon/runtime-memory'
import type { EvolutionConfig } from './types'
import { analyzeRuntimeMemory, formatHygieneReport } from './hygiene'
import type { SkillStore } from './skills'
import type { EvolutionStateStore } from './state'

/**
 * Model-facing surface of the learning loop.
 *
 * `skill_manage` is the procedural-memory writer: the same 1:1 mapping Hermes gives its agent
 * ("create when 5+ calls / error recovered / user correction, patch immediately when a loaded skill
 * was incomplete"). It is mounted only when a skills root exists.
 *
 * `memory_evolution_status` is observability: counters, review history, skill usage and a
 * deterministic hygiene report. Without it, "the agent gets smarter" is unfalsifiable.
 */

export interface SkillManageToolOptions {
  store: SkillStore
  /** Ledger hook: called after a successful create/patch so the status tool sees the write. */
  onWrite?: (name: string, kind: 'created' | 'patched') => void
}

export function buildSkillManageTool(options: SkillManageToolOptions): StructuredToolInterface {
  const { store } = options
  return tool(
    async (args) => {
      const action = args.action
      if (action === 'list') {
        const skills = store.list()
        if (skills.length === 0) return 'No skills exist yet.'
        return [
          `Skills (${skills.length}):`,
          ...skills.map(
            (skill) =>
              `- ${skill.id} (v${skill.version}): ${skill.description || '(no description)'}`
          )
        ].join('\n')
      }

      if (action === 'read') {
        const skill = store.read(args.name ?? '')
        if (!skill) return `Error: skill "${args.name ?? ''}" not found. Use action="list" first.`
        return [`# ${skill.name} (v${skill.version})`, skill.description, '', skill.body].join('\n')
      }

      if (action === 'create') {
        const result = store.create({
          name: args.name ?? '',
          description: args.description ?? '',
          body: args.body ?? ''
        })
        if (result.ok) options.onWrite?.(result.id, 'created')
        return result.ok ? result.message : `Error: ${result.error}`
      }

      if (action === 'patch') {
        const result = store.patch({
          name: args.name ?? '',
          oldText: args.old_text ?? '',
          newText: args.new_text ?? '',
          replaceAll: args.replace_all
        })
        if (result.ok) options.onWrite?.(result.id, 'patched')
        return result.ok ? result.message : `Error: ${result.error}`
      }

      const result = store.remove({ name: args.name ?? '' })
      return result.ok ? result.message : `Error: ${result.error}`
    },
    {
      name: 'skill_manage',
      description:
        'Manage procedural memory (skills): a SKILL.md with when-to-use, steps, pitfalls and verification. Use stable headings (## When to use / ## Steps / ## Pitfalls / ## Verification / ## Experience) so the skill can be loaded by table of contents; keep ## Experience to 2–4 short lessons because it is injected every turn. Actions: read (full body; do this before patching), create, patch, delete, list. Create after a non-trivial task succeeds (roughly 5+ tool calls), an error is overcome, a user correction works, or the user asks to remember a procedure; patch immediately when a loaded skill missed a step or pitfall (pass an exact excerpt as old_text). Do not create skills for one-offs or facts (facts belong in memory).',
      schema: z.object({
        action: z
          .enum(['create', 'patch', 'delete', 'list', 'read'])
          .describe('Operation to perform'),
        name: z
          .string()
          .optional()
          .describe('Skill name; lower-case words with dashes, e.g. "k8s-deploy"'),
        description: z
          .string()
          .optional()
          .describe('create: one line describing when to use this skill (max 300 chars)'),
        body: z
          .string()
          .optional()
          .describe(
            'create: Markdown body starting with "# <title>", then steps, pitfalls, verification'
          ),
        old_text: z
          .string()
          .optional()
          .describe('patch: exact excerpt to replace (must be unique unless replace_all)'),
        new_text: z.string().optional().describe('patch: replacement text'),
        replace_all: z
          .boolean()
          .optional()
          .describe('patch: replace every occurrence of old_text (default false)')
      })
    }
  )
}

export interface EvolutionStatusToolOptions {
  state: EvolutionStateStore
  runtimeMemory: RuntimeMemoryController
  /** Absent when no skills root is configured: the report then says skills are disabled. */
  skills?: SkillStore
  config: EvolutionConfig
}

/** Compact, model-readable snapshot of the learning loop. */
export function buildEvolutionStatusTool(
  options: EvolutionStatusToolOptions
): StructuredToolInterface {
  const { state, runtimeMemory, skills, config } = options
  return tool(
    async () => {
      const snapshot = state.snapshot()
      const memory = runtimeMemory.snapshot()
      const hygiene = analyzeRuntimeMemory(memory.entries, {
        user: memory.targets.user.limit,
        memory: memory.targets.memory.limit
      })
      const skillList = skills ? skills.list() : []
      const lines = [
        '## Evolution status',
        `- enabled: ${config.enabled}; memory every ${config.memoryNudgeTurns} turns, skills every ${config.skillNudgeIterations} iterations, cooldown ${config.reviewCooldownMinutes} min, daily cap ${config.maxReviewsPerDay}`,
        `- counters: ${snapshot.turnsSinceMemoryReview}/${config.memoryNudgeTurns} turns since memory review, ${snapshot.iterationsSinceSkillReview}/${config.skillNudgeIterations} iterations since skill review`,
        `- totals: ${snapshot.totalTurns} turns observed, ${snapshot.totalToolCalls} tool calls, ${snapshot.totalToolErrors} errors`,
        `- reviews: ${snapshot.stats.memoryReviews} memory + ${snapshot.stats.skillReviews} skill (last: ${snapshot.lastReviewAt ?? 'never'})`,
        `- skills: ${skillList.length} on disk, ${snapshot.stats.skillsCreated} created, ${snapshot.stats.skillsPatched} patched`,
        '',
        '## Hot-memory health',
        formatHygieneReport(hygiene),
        '',
        '## Skills',
        ...(skillList.length === 0
          ? [skills ? '- (none)' : '- (skills directory not configured)']
          : skillList.map((skill) => {
              const stat = snapshot.skills[skill.id]
              return `- ${skill.id} (v${skill.version}): ${skill.description || '(no description)'}${stat ? ` — used ${stat.uses}×, last ${stat.lastUsedAt ?? 'never'}` : ''}`
            })),
        '',
        '## Recent reviews',
        ...(snapshot.reviews.length === 0
          ? ['- (none yet)']
          : snapshot.reviews
              .slice(-5)
              .reverse()
              .map((review) =>
                `- ${review.at} ${review.focus} [${review.reasons.join(', ')}] ${review.agentId ?? ''}`.trim()
              ))
      ]
      return lines.join('\n')
    },
    {
      name: 'memory_evolution_status',
      description:
        'Show the self-evolution state of this workspace memory: nudge counters, how many background reviews ran, skill usage, and a hot-memory hygiene report (duplicates, capacity, stale entries, health score). Use it when the user asks how memory learning is going, or before consolidating memory.',
      schema: z.object({})
    }
  )
}
