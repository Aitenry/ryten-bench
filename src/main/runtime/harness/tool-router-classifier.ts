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
    '子代理',
    '交给',
    '派给',
    '转交'
  ],
  'runtime:goals': [
    'goal',
    'goals',
    'long-running',
    'continue automatically',
    'make it a goal',
    'take many rounds',
    '目标',
    '长期目标',
    '自动继续',
    '续轮',
    '直到完成'
  ],
  'runtime:memory-admin': ['memory space', 'memory spaces', 'memory-space', '记忆空间', '空间目录'],
  'runtime:workflow': ['workflow', 'parallel', 'orchestration', 'fan out', '并行', '批量', '编排'],
  'runtime:code': [
    'run_code',
    'programmatic',
    'in one pass',
    'code execution',
    '一次性统计',
    '用代码',
    '批量计算'
  ]
}

const NEGATIVE: Record<string, RegExp> = {
  'runtime:delegate': /subagent (code|implementation)|子代理.{0,8}(代码|实现)/i,
  'runtime:goals': /\b(todo|checklist)\b|待办|清单/i,
  'runtime:memory-admin': /\b(remember|memorize)\b|记住|记一下/i,
  'runtime:workflow': /workflow (engine|code|implementation)|工作流.{0,8}(代码|实现)/i,
  'runtime:code': /\bcode review\b|\bcodebase\b|代码审查/i
}

const ENTITY: Record<string, RegExp> = {
  'runtime:delegate':
    /\b(delegate|delegation|subagent|sub-agent|agent|doc-writer|code-reviewer|hand .* off|get .* to review)\b|子代理|代码审查代理|文档代理|设计代理|交给|派给|转交|接手/i,
  'runtime:goals':
    /\b(long-running goal|create a goal|set a goal|make it a goal|as a goal|continue automatically|keep working .* automatically|automatically until)\b|自动继续|目标|持续.{0,6}轮|直到完成/i,
  'runtime:memory-admin': /\bmemory spaces?\b|记忆空间/i,
  'runtime:workflow': /\b(workflow|parallel|orchestration|fan out)\b|并行|编排/i,
  'runtime:code':
    /\b(run_code|programmatic(ally)?|in one pass|use code|in code|loop over .* in code)\b|一次性统计|用代码|批量计算|写.{0,4}代码|代码.{0,4}统计/i
}

const CJK_RE = /[\u3400-\u9fff]/
const URL_RE = /https?:\/\/|www\./i
const TIME_RE =
  /\b(at \d{1,2}(:\d{2})?|daily|every (day|morning|week)|tomorrow|remind|cron|schedul\w*)\b|每天|每周|明早|提醒|定时|\d{1,2}\s*点/i
const MONEY_RE =
  /\b(spend|spending|budget|ledger|accounts?|transactions?|expenses?|assets?)\b|花销|预算|账本|支出|消费|资产|余额|记账|流水/i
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
