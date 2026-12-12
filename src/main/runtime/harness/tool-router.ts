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

/*
 * Chinese-language input patterns below are written as `\uXXXX` escapes so this source stays ASCII;
 * they decode to the same CJK phrases the router has always matched.
 */
const CONTINUATION_RE =
  /^(\u7EE7\u7EED|\u63A5\u7740|\u5F80\u4E0B|continue|go on|keep going)(\u5904\u7406|\u505A|\u5F04|\u5427)?[\u3002.!\uFF01?\uFF1F]?$/i
const PANEL_RE =
  /\b(web|online|internet|url|materials?|schedule|reminder|daily|cron|ledger|spending|budget|plugin|mcp|server)\b|\u4E0A\u7F51|\u7F51\u9875|\u8D44\u6599\u5E93|\u6750\u6599\u5E93|\u63D0\u9192|\u5B9A\u65F6|\u8D26\u672C|\u82B1\u9500|\u9884\u7B97|\u63D2\u4EF6|\u670D\u52A1\u5668/i
const CODE_TASK_RE =
  /\b(fix|refactor|rename|remove|delete|implement|build|install|page|form|style|layout|ui|icon|code|index)\b|\u4FEE\u590D|\u4FEE\u6539|\u91CD\u6784|\u79FB\u9664|\u5220\u9664|\u6837\u5F0F|\u5E03\u5C40|\u9875\u9762|\u8868\u5355|\u4EE3\u7801|\u7EC4\u4EF6|\u56FE\u6807|\u7D22\u5F15|\u6E32\u67D3|\u5B89\u88C5|\u91CD\u5F55|\u6EDA\u52A8|\u6982\u89C8|\u5207\u6362|\u5B57\u6BB5/i
const CODE_QUERY_RE =
  /\b(run_code|programmatic(ally)?|in one pass|use code|in code|loop over .* in code)\b|\u4E00\u6B21\u6027\u7EDF\u8BA1|\u7528\u4EE3\u7801|\u6279\u91CF\u8BA1\u7B97|\u5199.{0,4}\u4EE3\u7801|\u4EE3\u7801.{0,4}\u7EDF\u8BA1/i
/** Broad lexical gate for the learned fallback; the classifier still sets its own threshold. */
const RUNTIME_SIGNAL_RE =
  /\b(delegate|delegation|subagent|agent|goal|goals|memory space|workflow|parallel|run_code|programmatic|in one pass|keep working|keep going|automatically)\b|\u5B50\u4EE3\u7406|\u4EE3\u7406|\u76EE\u6807|\u8BB0\u5FC6\u7A7A\u95F4|\u5E76\u884C|\u7F16\u6392|\u4EE3\u7801|\u7EDF\u8BA1|\u4E00\u6B21\u6027|\u6301\u7EED|\u4E00\u76F4|\u81EA\u52A8\u7EE7\u7EED|\u4EA4\u7ED9|\u6D3E\u7ED9|\u63A5\u624B|\u8F6C\u7ED9/i
const AGENT_NOUN_RE =
  /\b(real estate|travel|insurance|sales|booking)\s+agent\b|\u623F\u4EA7\u4E2D\u4ECB|\u65C5\u884C\u793E/i
const GOAL_NOUN_RE =
  /\b(goals? of|my goals?|your goals?|his goals?|her goals?|their goals?|weight loss goals?|list of goals?)\b|\u76EE\u6807\u6709\u54EA\u4E9B|\u6211\u7684\u76EE\u6807/i

const RULES: Array<{ id: string; re: RegExp }> = [
  {
    id: 'runtime:delegate',
    re: /\b(delegate|delegation|subagent|sub-agent|doc-writer|code-reviewer|design agent|another agent|an agent|to an agent|separate agent|agent to|hand .* off|hand off|get .* to review)\b|\u5B50\u4EE3\u7406|\u4EE3\u7801\u5BA1\u67E5\u4EE3\u7406|\u6587\u6863\u4EE3\u7406|\u8BBE\u8BA1\u4EE3\u7406|\u6D3E\u4E2A\s*agent|\u8BA9.{0,12}agent.{0,4}(\u53BB|\u5904\u7406)|\u4EA4\u7ED9.{0,6}(\u4EE3\u7406|\u522B\u4EBA)|\u6D3E\u7ED9|\u8F6C\u7ED9/i
  },
  {
    id: 'runtime:goals',
    re: /\b(long-running goal|create a goal|set a goal|make it a goal|as a goal|continue automatically|keep working .* automatically|automatically until)\b|\u81EA\u52A8\u7EE7\u7EED|\u76EE\u6807|\u6301\u7EED.{0,6}\u8F6E|\u76F4\u5230\u5B8C\u6210|\u4E00\u76F4\u505A|\u505A\u4E0B\u53BB|\u522B\u505C/i
  },
  {
    id: 'runtime:memory-admin',
    re: /\bmemory spaces?\b|\u8BB0\u5FC6\u7A7A\u95F4/i
  },
  {
    id: 'runtime:workflow',
    re: /\b(workflow|parallel|orchestration|fan out)\b|\u5E76\u884C|\u7F16\u6392/i
  },
  {
    id: 'runtime:code',
    re: /\b(run_code|programmatic(ally)?|in one pass|use code|in code|loop over .* in code)\b|\u4E00\u6B21\u6027\u7EDF\u8BA1|\u7528\u4EE3\u7801|\u6279\u91CF\u8BA1\u7B97|\u5199.{0,4}\u4EE3\u7801|\u4EE3\u7801.{0,4}\u7EDF\u8BA1/i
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
