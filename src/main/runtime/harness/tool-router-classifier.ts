/**
 * Optional learned fallback for the runtime-pack router.
 *
 * The deterministic rules run first. This classifier is consulted only when no rule matched, so it
 * can cover paraphrases without weakening precision on the common cases. It is the 6.8 KB
 * one-vs-rest model trained in tests/manual/pack-bench (five runtime packs, 14 features).
 */
import { ROUTER_MODEL } from './router-model-data.ts'
import { PACK_BY_ID, ROUTABLE_PACK_IDS } from './tool-packs.ts'

interface LogisticPack {
  weights: number[]
  bias: number
  mean: number[]
  std: number[]
  threshold: number
}

interface RouterModel {
  featureNames: string[]
  margin: number
  packs: Record<string, LogisticPack>
}

const MODEL = ROUTER_MODEL as unknown as RouterModel

/*
 * The Chinese-language trigger phrases and patterns below are written as `\uXXXX` escapes so this
 * source stays ASCII; they decode to the same CJK matcher data the classifier has always used.
 */
const TRIGGERS: Record<string, string[]> = {
  'runtime:delegate': [
    'delegate',
    'delegation',
    'subagent',
    'sub-agent',
    'hand off',
    'agent',
    'doc-writer',
    'code-reviewer',
    '\u5B50\u4EE3\u7406',
    '\u4EA4\u7ED9',
    '\u6D3E\u7ED9',
    '\u8F6C\u4EA4'
  ],
  'runtime:goals': [
    'goal',
    'goals',
    'long-running',
    'continue automatically',
    'make it a goal',
    'take many rounds',
    '\u76EE\u6807',
    '\u957F\u671F\u76EE\u6807',
    '\u81EA\u52A8\u7EE7\u7EED',
    '\u7EED\u8F6E',
    '\u76F4\u5230\u5B8C\u6210'
  ],
  'runtime:memory-admin': [
    'memory space',
    'memory spaces',
    'memory-space',
    '\u8BB0\u5FC6\u7A7A\u95F4',
    '\u7A7A\u95F4\u76EE\u5F55'
  ],
  'runtime:workflow': [
    'workflow',
    'parallel',
    'orchestration',
    'fan out',
    '\u5E76\u884C',
    '\u6279\u91CF',
    '\u7F16\u6392'
  ],
  'runtime:code': [
    'run_code',
    'programmatic',
    'in one pass',
    'code execution',
    '\u4E00\u6B21\u6027\u7EDF\u8BA1',
    '\u7528\u4EE3\u7801',
    '\u6279\u91CF\u8BA1\u7B97'
  ]
}

const NEGATIVE: Record<string, RegExp> = {
  'runtime:delegate':
    /subagent (code|implementation)|\u5B50\u4EE3\u7406.{0,8}(\u4EE3\u7801|\u5B9E\u73B0)/i,
  'runtime:goals': /\b(todo|checklist)\b|\u5F85\u529E|\u6E05\u5355/i,
  'runtime:memory-admin': /\b(remember|memorize)\b|\u8BB0\u4F4F|\u8BB0\u4E00\u4E0B/i,
  'runtime:workflow':
    /workflow (engine|code|implementation)|\u5DE5\u4F5C\u6D41.{0,8}(\u4EE3\u7801|\u5B9E\u73B0)/i,
  'runtime:code': /\bcode review\b|\bcodebase\b|\u4EE3\u7801\u5BA1\u67E5/i
}

const ENTITY: Record<string, RegExp> = {
  'runtime:delegate':
    /\b(delegate|delegation|subagent|sub-agent|agent|doc-writer|code-reviewer|hand .* off|get .* to review)\b|\u5B50\u4EE3\u7406|\u4EE3\u7801\u5BA1\u67E5\u4EE3\u7406|\u6587\u6863\u4EE3\u7406|\u8BBE\u8BA1\u4EE3\u7406|\u4EA4\u7ED9|\u6D3E\u7ED9|\u8F6C\u4EA4|\u63A5\u624B/i,
  'runtime:goals':
    /\b(long-running goal|create a goal|set a goal|make it a goal|as a goal|continue automatically|keep working .* automatically|automatically until)\b|\u81EA\u52A8\u7EE7\u7EED|\u76EE\u6807|\u6301\u7EED.{0,6}\u8F6E|\u76F4\u5230\u5B8C\u6210/i,
  'runtime:memory-admin': /\bmemory spaces?\b|\u8BB0\u5FC6\u7A7A\u95F4/i,
  'runtime:workflow': /\b(workflow|parallel|orchestration|fan out)\b|\u5E76\u884C|\u7F16\u6392/i,
  'runtime:code':
    /\b(run_code|programmatic(ally)?|in one pass|use code|in code|loop over .* in code)\b|\u4E00\u6B21\u6027\u7EDF\u8BA1|\u7528\u4EE3\u7801|\u6279\u91CF\u8BA1\u7B97|\u5199.{0,4}\u4EE3\u7801|\u4EE3\u7801.{0,4}\u7EDF\u8BA1/i
}

const CJK_RE = /[\u3400-\u9fff]/
const URL_RE = /https?:\/\/|www\./i
const TIME_RE =
  /\b(at \d{1,2}(:\d{2})?|daily|every (day|morning|week)|tomorrow|remind|cron|schedul\w*)\b|\u6BCF\u5929|\u6BCF\u5468|\u660E\u65E9|\u63D0\u9192|\u5B9A\u65F6|\d{1,2}\s*\u70B9/i
const MONEY_RE =
  /\b(spend|spending|budget|ledger|accounts?|transactions?|expenses?|assets?)\b|\u82B1\u9500|\u9884\u7B97|\u8D26\u672C|\u652F\u51FA|\u6D88\u8D39|\u8D44\u4EA7|\u4F59\u989D|\u8BB0\u8D26|\u6D41\u6C34/i
const MCP_RE = /\bmcp\b|mcp server/i

export function tokenize(text: string): string[] {
  const value = String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\u3400-\u9fff]+/gu, ' ')
    .trim()
  const out: string[] = []
  for (const chunk of value.split(/\s+/).filter(Boolean)) {
    if (CJK_RE.test(chunk)) {
      const chars = [...chunk].filter((char) => CJK_RE.test(char))
      out.push(...chars)
      for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1])
    } else {
      out.push(chunk)
    }
  }
  return out
}

const DOCS = new Map<string, string[]>()
const TERMS = new Map<string, string[]>()
for (const id of ROUTABLE_PACK_IDS) {
  const pack = PACK_BY_ID.get(id)
  if (!pack) continue
  TERMS.set(id, TRIGGERS[id] ?? [])
  DOCS.set(
    id,
    tokenize([pack.title, pack.when, ...(TRIGGERS[id] ?? []), ...pack.members].join(' '))
  )
}

const DF = new Map<string, number>()
for (const tokens of DOCS.values()) {
  for (const term of new Set(tokens)) DF.set(term, (DF.get(term) ?? 0) + 1)
}
const DOC_COUNT = DOCS.size
const AVG_DL =
  [...DOCS.values()].reduce((sum, tokens) => sum + tokens.length, 0) / Math.max(1, DOC_COUNT)

function idf(term: string): number {
  const d = DF.get(term) ?? 0
  return Math.log((DOC_COUNT - d + 0.5) / (d + 0.5) + 1)
}

function bm25(text: string, packId: string): number {
  const query = tokenize(text)
  const tokens = DOCS.get(packId) ?? []
  if (query.length === 0 || tokens.length === 0) return 0
  const tf = new Map<string, number>()
  for (const term of tokens) tf.set(term, (tf.get(term) ?? 0) + 1)
  const k1 = 1.2
  const b = 0.75
  let score = 0
  for (const term of query) {
    const f = tf.get(term)
    if (!f) continue
    score += idf(term) * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * tokens.length) / AVG_DL)))
  }
  return score / (score + 4)
}

function kwHit(text: string, packId: string): number {
  const value = String(text ?? '').toLowerCase()
  let hits = 0
  for (const phrase of TERMS.get(packId) ?? []) if (value.includes(phrase)) hits += 1
  return Math.min(1, hits / 3)
}

function memberHit(text: string, packId: string): number {
  const pack = PACK_BY_ID.get(packId)
  if (!pack) return 0
  const value = String(text ?? '').toLowerCase()
  return pack.members.some((member) => value.includes(member.toLowerCase())) ? 1 : 0
}

function features(text: string, packId: string): number[] {
  const value = String(text ?? '')
  const ownBm25 = bm25(value, packId)
  const ownKw = kwHit(value, packId)
  let otherMaxBm25 = 0
  let otherMaxKw = 0
  for (const id of ROUTABLE_PACK_IDS) {
    if (id === packId) continue
    otherMaxBm25 = Math.max(otherMaxBm25, bm25(value, id))
    otherMaxKw = Math.max(otherMaxKw, kwHit(value, id))
  }
  return [
    1,
    URL_RE.test(value) ? 1 : 0,
    TIME_RE.test(value) ? 1 : 0,
    MONEY_RE.test(value) ? 1 : 0,
    MCP_RE.test(value) ? 1 : 0,
    CJK_RE.test(value) ? 1 : 0,
    Math.min(1, tokenize(value).length / 40),
    ownKw,
    ownBm25,
    ENTITY[packId]?.test(value) ? 1 : 0,
    NEGATIVE[packId]?.test(value) ? 1 : 0,
    memberHit(value, packId),
    otherMaxBm25,
    otherMaxKw
  ]
}

function sigmoid(z: number): number {
  if (z >= 0) return 1 / (1 + Math.exp(-z))
  const e = Math.exp(z)
  return e / (1 + e)
}

function probability(packId: string, vector: number[]): number {
  const pack = MODEL.packs[packId]
  if (!pack) return 0
  let z = pack.bias
  for (let i = 0; i < vector.length; i++) {
    z += pack.weights[i] * ((vector[i] - pack.mean[i]) / pack.std[i])
  }
  return sigmoid(z)
}

/** Return the most likely runtime pack, or null below the trained threshold/margin. */
export function predictRuntimePack(text: string): string | null {
  const scores = ROUTABLE_PACK_IDS.map((id) => ({ id, prob: probability(id, features(text, id)) }))
  scores.sort((a, b) => b.prob - a.prob)
  const top = scores[0]
  const second = scores[1]
  if (!top || !MODEL.packs[top.id]) return null
  if (top.prob < MODEL.packs[top.id].threshold) return null
  if (second && top.prob - second.prob < MODEL.margin) return null
  return top.id
}
