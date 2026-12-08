/**
 * Memory write policy: hot memory and long-term memory are durable user data. The model may write
 * only when the user explicitly asked in this turn. Stable classifications explain the write but
 * are not consent. Task results, test observations and other transient conclusions are refused.
 */

export type MemoryWriteReason =
  | 'user-request'
  | 'stable-preference'
  | 'project-convention'
  | 'environment-fact'
  | 'task-result'
  | 'test-result'

export interface MemoryWriteRequest {
  action: 'add' | 'replace' | 'remove'
  content?: string
  reason?: MemoryWriteReason
  turnText?: string
}

export interface MemoryWriteDecision {
  ok: boolean
  message?: string
}

/** Phrases that count as an explicit request to persist something. */
const EXPLICIT_REQUEST_RE =
  /记住|记一下|记下来|以后都|以后请|保存到记忆|写入记忆|remember (this|that|it)|keep (this|that|it) in mind|save (this|that|it) to memory|store (this|that|it) in memory/i

/** Test/task-result markers. A temporary conclusion must never become hot memory. */
const TRANSIENT_RE =
  /测试(结论|结果|发现)|实验(结论|结果|发现)|本轮(结论|结果|发现)|实测(结论|结果|发现)|验证(结论|结果|发现)|test (result|conclusion|finding)|experiment (result|conclusion|finding)|this turn'?s? (result|conclusion|finding)|verified (result|conclusion|finding)/i

const STABLE_REASONS = new Set<MemoryWriteReason>([
  'user-request',
  'stable-preference',
  'project-convention',
  'environment-fact'
])

export function assessMemoryWrite(request: MemoryWriteRequest): MemoryWriteDecision {
  // Removal is cleanup, not a new durable claim; always allow it.
  if (request.action === 'remove') return { ok: true }

  if (request.reason === 'task-result' || request.reason === 'test-result') {
    return {
      ok: false,
      message:
        'Refused: task results and test observations are temporary. Record them in the answer or a project document, not in hot/long-term memory.'
    }
  }

  // Durable memory is user data: no explicit request means no write, even if the model classifies
  // the entry as stable. Stable reasons only explain the write after the user asked for it.
  if (!EXPLICIT_REQUEST_RE.test(request.turnText ?? '')) {
    if (request.reason && STABLE_REASONS.has(request.reason)) {
      return {
        ok: false,
        message:
          'Refused: durable memory needs an explicit user request in this turn (e.g. "remember this"). A stable classification alone is not consent.'
      }
    }
    return {
      ok: false,
      message:
        'Refused: no explicit memory request. Keep task results and observations in the answer or a project document; ask the user before writing memory.'
    }
  }

  if (TRANSIENT_RE.test(request.content ?? '')) {
    return {
      ok: false,
      message:
        'Refused: this looks like a temporary test/task conclusion. Keep it in the answer or a project document instead of memory.'
    }
  }

  return { ok: true }
}
