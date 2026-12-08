/**
 * Turn-start runtime-pack router.
 *
 * Scope: only the five routable runtime packs built from the 53 registered tools. Panel
 * capabilities (system tools, plugins, skills, MCP) are never returned: the user selects them, or
 * the model loads them with tool_search / tool_load.
 *
 * This is the deterministic layer. The learned classifier is an optional later stage; this module
 * keeps precision first and abstains when the message has no runtime signal.
 */
import { ROUTABLE_PACK_IDS } from './tool-packs.ts'
import { predictRuntimePack } from './tool-router-classifier.ts'

export interface RouterContext {
  /** A goal exists for this topic: goals must be bound so the model can update it. */
  goalActive?: boolean
  /** Packs already loaded for this topic (continuation turns inherit them). */
  loadedPacks?: string[]
}

const CONTINUATION_RE = /^(继续|接着|往下|continue|go on|keep going)(处理|做|弄|吧)?[。.!！?？]?$/i
const PANEL_RE =
  /\b(web|online|internet|url|materials?|schedule|reminder|daily|cron|ledger|spending|budget|plugin|mcp|server)\b|上网|网页|资料库|材料库|提醒|定时|账本|花销|预算|插件|服务器/i
const CODE_TASK_RE =
  /\b(fix|refactor|rename|remove|delete|implement|build|install|page|form|style|layout|ui|icon|code|index)\b|修复|修改|重构|移除|删除|样式|布局|页面|表单|代码|组件|图标|索引|渲染|安装|重录|滚动|概览|切换|字段/i
const CODE_QUERY_RE =
  /\b(run_code|programmatic(ally)?|in one pass|use code|in code|loop over .* in code)\b|一次性统计|用代码|批量计算|写.{0,4}代码|代码.{0,4}统计/i
/** Broad lexical gate for the learned fallback; the classifier still sets its own threshold. */
const RUNTIME_SIGNAL_RE =
  /\b(delegate|delegation|subagent|agent|goal|goals|memory space|workflow|parallel|run_code|programmatic|in one pass|keep working|keep going|automatically)\b|子代理|代理|目标|记忆空间|并行|编排|代码|统计|一次性|持续|一直|自动继续|交给|派给|接手|转给/i
const AGENT_NOUN_RE = /\b(real estate|travel|insurance|sales|booking)\s+agent\b|房产中介|旅行社/i
const GOAL_NOUN_RE =
  /\b(goals? of|my goals?|your goals?|his goals?|her goals?|their goals?|weight loss goals?|list of goals?)\b|目标有哪些|我的目标/i

const RULES: Array<{ id: string; re: RegExp }> = [
  {
    id: 'runtime:delegate',
    re: /\b(delegate|delegation|subagent|sub-agent|doc-writer|code-reviewer|design agent|another agent|an agent|to an agent|separate agent|agent to|hand .* off|hand off|get .* to review)\b|子代理|代码审查代理|文档代理|设计代理|派个\s*agent|让.{0,12}agent.{0,4}(去|处理)|交给.{0,6}(代理|别人)|派给|转给/i
  },
  {
    id: 'runtime:goals',
    re: /\b(long-running goal|create a goal|set a goal|make it a goal|as a goal|continue automatically|keep working .* automatically|automatically until)\b|自动继续|目标|持续.{0,6}轮|直到完成|一直做|做下去|别停/i
  },
  {
    id: 'runtime:memory-admin',
    re: /\bmemory spaces?\b|记忆空间/i
  },
  {
    id: 'runtime:workflow',
    re: /\b(workflow|parallel|orchestration|fan out)\b|并行|编排/i
  },
  {
    id: 'runtime:code',
    re: /\b(run_code|programmatic(ally)?|in one pass|use code|in code|loop over .* in code)\b|一次性统计|用代码|批量计算|写.{0,4}代码|代码.{0,4}统计/i
  }
]

const ROUTABLE = new Set(ROUTABLE_PACK_IDS)

function explicitRuntimeIntent(text: string): boolean {
  return RULES.some((rule) => rule.re.test(text))
}

/**
 * Select the runtime packs to preload before the first model call.
 *
 * - a goal is force-bound whenever it exists;
 * - a short continuation inherits the loaded packs and returns nothing new;
 * - panel-only or code-edit requests abstain;
 * - at most two packs are returned.
 */
export function routeRuntimePacks(message: string, context: RouterContext = {}): string[] {
  const text = String(message ?? '').trim()
  if (!text) return context.goalActive ? ['runtime:goals'] : []
  if (CONTINUATION_RE.test(text)) {
    return context.goalActive ? ['runtime:goals'] : []
  }

  const explicit = explicitRuntimeIntent(text)
  const panelOnly = PANEL_RE.test(text) && !explicit
  if (panelOnly) return context.goalActive ? ['runtime:goals'] : []

  const codeTask = CODE_TASK_RE.test(text)
  const codeQuery = CODE_QUERY_RE.test(text)

  const selected: string[] = []
  if (context.goalActive) selected.push('runtime:goals')
  for (const rule of RULES) {
    if (!rule.re.test(text)) continue
    if (!ROUTABLE.has(rule.id)) continue
    if (rule.id === 'runtime:code' && codeTask && !codeQuery) continue
    if (rule.id !== 'runtime:code' && codeTask && !explicit) continue
    if (!selected.includes(rule.id)) selected.push(rule.id)
  }

  // Learned fallback only for ambiguous runtime phrasing that the rules did not cover.
  if (
    !explicit &&
    !codeTask &&
    !AGENT_NOUN_RE.test(text) &&
    !GOAL_NOUN_RE.test(text) &&
    RUNTIME_SIGNAL_RE.test(text)
  ) {
    const predicted = predictRuntimePack(text)
    if (predicted && !selected.includes(predicted)) selected.push(predicted)
  }

  return selected.slice(0, 2)
}
