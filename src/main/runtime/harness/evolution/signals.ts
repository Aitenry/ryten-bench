import type { TurnSignal } from './types'

/**
 * Turn signal extraction — the "sense" stage of the evolution loop.
 *
 * Everything here is derived from data the turn already produced (the assistant message blocks and
 * the user question). No model call, no database read, so this can run after every turn.
 *
 * Two rules keep the signal honest:
 * - errors are read from the tool card (`card.status === 'error'`), which is written by the tool
 *   adapter from the real result, not from the model's narration;
 * - a turn where the agent already wrote memory/skills resets that loop's nudge counter, so the
 *   reviewer never duplicates work the main agent just did (the same rule Hermes uses).
 */

/**
 * Minimal structural view of a message block.
 *
 * Deliberately not the shared `MessageBlock`: the main-process accumulator uses its own richer
 * `ToolCallDetail`, and a structural contract keeps both sides compatible without importing the
 * renderer-facing types (and lets the offline tests build plain objects).
 */
export interface EvolutionBlock {
  type: string
  text?: string
  tool?: {
    name?: string
    output?: string
    status?: string
    card?: { status?: string }
  }
}

/** Tools whose successful call means "the agent already curated memory this turn". */
const MEMORY_WRITE_TOOLS = new Set([
  'memory_hot',
  'memory_remember',
  'memory_document_manage',
  'memory_space_create',
  'memory_space_update',
  'memory_space_merge',
  'memory_forget',
  'memory_link'
])

/** The single tool that writes procedural memory. */
const SKILL_WRITE_TOOL = 'skill_manage'

/** The read-only loader, used to detect that an existing skill was consulted. */
const SKILL_LOAD_TOOL = 'skill'

/**
 * Correction phrases. This is a cheap heuristic on purpose: a false positive only means one extra
 * silent review, while a false negative means the user has to correct the agent again later.
 * Both languages are covered because the UI ships zh-CN and en-US.
 */
const CORRECTION_PATTERNS: RegExp[] = [
  /^\s*(no|nope|wrong|actually|instead)\b/i,
  /\b(that'?s (not|wrong)|not what i (meant|asked|said)|i (meant|said)|instead of|rather than)\b/i,
  /\b(don'?t|do not|stop|quit|avoid) (do|doing|use|using|add|adding|change|changing|edit|editing)\b/i,
  /\b(undo|revert|roll ?back|try again|redo|start over)\b/i,
  // Chinese correction phrases as \uXXXX escapes: ASCII source, same patterns (see tool-router.ts).
  /(\u4E0D\u5BF9|\u4E0D\u662F\u8FD9\u6837|\u9519\u4E86|\u9519\u4E86|\u4E0D\u8981|\u522B\u8FD9\u6837|\u522B\u7528|\u6539\u6210|\u5E94\u8BE5\u662F|\u6211\u8BF4\u7684\u662F|\u91CD\u65B0\u505A|\u64A4\u56DE|\u56DE\u6EDA|\u6362\u4E00\u79CD)/
]

/** Returns true when the text reads like a correction or a redirection. */
export function detectCorrection(text: string): boolean {
  const value = (text ?? '').trim()
  if (!value) return false
  return CORRECTION_PATTERNS.some((pattern) => pattern.test(value))
}

function toolName(block: EvolutionBlock): string | undefined {
  const name = block.tool?.name
  return typeof name === 'string' && name ? name : undefined
}

function toolFailed(block: EvolutionBlock): boolean {
  const tool = block.tool
  if (!tool) return false
  if (tool.card?.status === 'error') return true
  // Some tools report failure in the card message only; the prefix is written by the tool adapter.
  return typeof tool.output === 'string' && /^\[?error\b/i.test(tool.output.trim())
}

export interface ExtractTurnSignalsInput {
  topicId: number
  turnId: string
  question: string
  answer: string
  blocks: EvolutionBlock[]
  settled: boolean
  source?: string
  at?: Date
}

/**
 * Extracts the numeric/boolean learning signal of one finished turn.
 *
 * Note on `iterations`: one assistant answer request plus every tool call is a faithful lower
 * bound of model rounds, and it is the number Hermes counts for its skill nudge.
 */
export function extractTurnSignals(input: ExtractTurnSignalsInput): TurnSignal {
  const blocks = Array.isArray(input.blocks) ? input.blocks : []
  const names: string[] = []
  let toolCalls = 0
  let toolErrors = 0
  let skillLoads = 0
  let memoryWrites = 0
  let skillWrites = 0
  let correction = detectCorrection(input.question ?? '')

  for (const block of blocks) {
    if (block.type === 'interjection' && typeof block.text === 'string') {
      correction = correction || detectCorrection(block.text)
      continue
    }
    if (block.type !== 'tool') continue
    toolCalls += 1
    const name = toolName(block)
    if (name && !names.includes(name)) names.push(name)
    if (toolFailed(block)) toolErrors += 1
    if (name === SKILL_LOAD_TOOL) skillLoads += 1
    if (name && MEMORY_WRITE_TOOLS.has(name)) memoryWrites += 1
    if (name === SKILL_WRITE_TOOL) skillWrites += 1
  }

  const complexity: TurnSignal['complexity'] =
    toolCalls >= 5 || toolErrors > 0 ? 'complex' : toolCalls >= 2 ? 'simple' : 'trivial'

  return {
    topicId: input.topicId,
    turnId: input.turnId,
    settled: input.settled,
    source: input.source ?? 'user',
    toolCalls,
    toolErrors,
    iterations: toolCalls + 1,
    skillLoads,
    memoryWrites,
    skillWrites,
    correction,
    complexity,
    toolNames: names,
    questionChars: (input.question ?? '').length,
    answerChars: (input.answer ?? '').length,
    at: (input.at ?? new Date()).toISOString()
  }
}

/** One-line human/model readable summary of a signal (review context and logs). */
export function summarizeSignal(signal: TurnSignal): string {
  const parts = [
    `${signal.toolCalls} tool calls`,
    `${signal.toolErrors} errors`,
    signal.correction ? 'user correction' : 'no correction',
    `complexity=${signal.complexity}`
  ]
  if (signal.skillLoads > 0) parts.push(`${signal.skillLoads} skill loads`)
  if (signal.memoryWrites > 0) parts.push(`${signal.memoryWrites} memory writes`)
  if (signal.skillWrites > 0) parts.push(`${signal.skillWrites} skill writes`)
  return parts.join(', ')
}
