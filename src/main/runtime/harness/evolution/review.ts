import type { StructuredToolInterface } from '../../../ai/tools'
import { activity, type ActivityHandle } from '../../../activity/index.ts'
import { getMnemonComponent } from '../../../services/harness/mnemon-singleton'
import { spawnCuratorAgent, type StartMemoryAgentResult } from '../memory-agent'
import { subagentSessions } from '../subagent-sessions'
import { analyzeRuntimeMemory, formatHygieneReport } from './hygiene'
import { buildReviewSystemPrompt, buildReviewTaskMessage } from './prompt'
import { buildSkillManageTool } from './tool'
import { scanContent } from './security'
import { SkillStore } from './skills'
import { getEvolutionStateStore } from './state'
import type { EvolutionConfig, EvolutionFocus, TurnSignal } from './types'

/**
 * The background reviewer — the "reflect" stage of the evolution loop.
 *
 * It reuses the curator spawn path (same provider fallback, same guardrails, same visible subagent
 * session) and adds `skill_manage` when skills are writable. The reviewer is silent: its output
 * lands in the subagent session, never in the user's conversation, and it cannot raise a question.
 */

export interface EvolutionReviewInput {
  topicId: number
  workspaceId: number
  memoryScope?: string | null
  memoryPath?: string
  skillsPath?: string
  providerId?: number
  maxToolRounds?: number
  config: EvolutionConfig
  focus: EvolutionFocus
  signal: TurnSignal
  question: string
  answer: string
}

export type EvolutionReviewResult =
  | { ok: true; agentId: string; label: string; focus: EvolutionFocus }
  | { ok: false; reason: string; message?: string }

/** Keeps the review prompt bounded even when hot memory is near its cap. */
const MAX_HOT_MEMORY_CHARS = 8_000
const MAX_SKILL_INDEX_CHARS = 4_000

function renderHotMemory(entries: Array<{ target: string; content: string }>): string {
  if (entries.length === 0) return ''
  const lines = entries.map((entry) => `- [${entry.target}] ${entry.content}`)
  let text = lines.join('\n')
  if (text.length > MAX_HOT_MEMORY_CHARS) {
    text = `${text.slice(0, MAX_HOT_MEMORY_CHARS)}\n[... truncated ...]`
  }
  return text
}

function renderSkillIndex(skills: SkillStore): string {
  const list = skills.list()
  if (list.length === 0) return ''
  const lines = list.map(
    (skill) => `- ${skill.id} (v${skill.version}): ${skill.description || '(no description)'}`
  )
  let text = lines.join('\n')
  if (text.length > MAX_SKILL_INDEX_CHARS) {
    text = `${text.slice(0, MAX_SKILL_INDEX_CHARS)}\n[... truncated ...]`
  }
  return text
}

export async function startEvolutionReview(
  input: EvolutionReviewInput
): Promise<EvolutionReviewResult> {
  const mnemon = getMnemonComponent(input.memoryPath, input.workspaceId, input.memoryScope)
  if (!mnemon) return { ok: false, reason: 'memory-disabled' }

  // A skill-only review without a skills root has nothing to do; degrade to memory.
  let focus = input.focus
  if (!input.skillsPath || !input.config.writeSkills) {
    if (focus === 'skill') return { ok: false, reason: 'skills-disabled' }
    if (focus === 'both') focus = 'memory'
  }
  if (!input.config.writeMemory && focus === 'memory') {
    return { ok: false, reason: 'memory-writes-disabled' }
  }

  const snapshot = mnemon.runtimeMemory.snapshot()
  const hygiene = analyzeRuntimeMemory(snapshot.entries, {
    user: snapshot.targets.user.limit,
    memory: snapshot.targets.memory.limit
  })

  const skillStore = input.skillsPath
    ? new SkillStore({ root: input.skillsPath, scan: scanContent })
    : undefined
  const extraTools: StructuredToolInterface[] = []
  if (skillStore && input.config.writeSkills && (focus === 'skill' || focus === 'both')) {
    const store = getEvolutionStateStore(mnemon.service.storageRoot)
    extraTools.push(
      buildSkillManageTool({
        store: skillStore,
        onWrite: (name, kind) => store.recordSkillWrite(name, kind)
      })
    )
  }

  const systemPrompt = buildReviewSystemPrompt(focus)
  const taskMessage = buildReviewTaskMessage({
    focus,
    signal: input.signal,
    question: input.question,
    answer: input.answer,
    hotMemory: renderHotMemory(snapshot.entries),
    hygiene: formatHygieneReport(hygiene),
    skills: skillStore ? renderSkillIndex(skillStore) : '(skills disabled)'
  })

  const result: StartMemoryAgentResult = await spawnCuratorAgent({
    name: 'evolution-reviewer',
    description:
      'Background reviewer that turns a finished turn into durable memory and reusable skills.',
    systemPrompt,
    taskMessage,
    topicId: input.topicId,
    workspaceId: input.workspaceId,
    memoryScope: input.memoryScope,
    memoryPath: input.memoryPath,
    providerId: input.providerId,
    // A review is a small, bounded reflection; it must never become a second work session. The
    // spawn path clamps this to the runtime minimum (10 tool calls).
    maxToolRounds: input.maxToolRounds ?? 8,
    extraTools
  })

  if (!result.ok) return { ok: false, reason: result.reason, message: result.message }

  // The reviewer runs as a background subagent; keep the shell activity until it leaves `running`.
  watchCuratorReview(
    result.agentId,
    input.topicId,
    activity.begin({
      id: `evolution:${result.agentId}`,
      kind: 'evolution',
      titleKey: 'shell.activity.evolution.title',
      target: { kind: 'memory' }
    })
  )

  return { ok: true, agentId: result.agentId, label: result.label, focus }
}

/**
 * Ends the evolution activity when the curator subagent stops running. The session registry is the
 * only completion signal the reviewer exposes, so this polls it (2s, unref'd) instead of adding a
 * second event channel for one background job.
 */
function watchCuratorReview(agentId: string, topicId: number, handle: ActivityHandle): void {
  const timer = setInterval(() => {
    let running: boolean
    try {
      const row = subagentSessions.list(topicId).find((item) => item.id === agentId)
      running = row?.status === 'running'
    } catch {
      return
    }
    if (running) return
    clearInterval(timer)
    handle.done()
  }, 2_000)
  timer.unref?.()
}
