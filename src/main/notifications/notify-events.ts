import type { PendingQuestionView } from '../runtime/harness/ask'
import type { ApprovalRequestView } from '../runtime/harness/permission-gate'
import type { PluginNotificationInput } from '../../shared/notifications'
import { notificationTargetOf } from '../../shared/notifications'
import { getNotificationCopy } from './copy'
import { notificationCenter, notificationTopicTitle } from './index'

/**
 * Host attention events → OS notifications.
 *
 * Every function is fire-and-forget safe (`void notifyX(...)`): reading the session title hits the
 * database and a notification must never delay or fail the operation that needs the user (an
 * approval must still suspend, a turn must still finish). Each helper swallows its own errors.
 *
 * Coalescing keys: one live toast per request/turn/task, so a burst of related events replaces the
 * previous toast instead of stacking up.
 */

async function safeTopicTitle(topicId: number | undefined): Promise<string> {
  if (topicId == null) return ''
  return (await notificationTopicTitle(topicId)) ?? ''
}

/** A sandbox permission request is waiting for the user's approval */
export async function notifyApprovalAsked(view: ApprovalRequestView): Promise<void> {
  try {
    const copy = getNotificationCopy()
    const topic = await safeTopicTitle(view.topicId)
    notificationCenter.notify({
      kind: 'permission',
      title: copy.permission.title,
      body:
        copy.permission.body(view.toolName, view.reason, view.detail) +
        (topic ? copy.permission.topicSuffix(topic) : ''),
      target: { kind: 'harness-topic', topicId: view.topicId },
      dedupeKey: `permission:${view.requestId}`
    })
  } catch (err) {
    console.warn('[notifications] Failed to raise the approval notification:', err)
  }
}

/** The assistant asked the user a question (a plan awaiting approval is its own kind) */
export async function notifyQuestionAsked(view: PendingQuestionView): Promise<void> {
  try {
    const copy = getNotificationCopy()
    const kind = view.questions.some((q) => q.kind === 'plan-review') ? 'plan-review' : 'question'
    const topic = await safeTopicTitle(view.topicId)
    if (kind === 'plan-review') {
      notificationCenter.notify({
        kind,
        title: copy.planReview.title,
        body: copy.planReview.body + (topic ? copy.planReview.topicSuffix(topic) : ''),
        target: { kind: 'harness-topic', topicId: view.topicId },
        dedupeKey: `plan-review:${view.requestId}`
      })
      return
    }
    const first = view.questions[0]?.question ?? ''
    const extra = view.questions.length > 1 ? `（+${view.questions.length - 1}）` : ''
    notificationCenter.notify({
      kind,
      title: copy.question.title,
      body: copy.question.body(first) + extra + (topic ? copy.question.topicSuffix(topic) : ''),
      target: { kind: 'harness-topic', topicId: view.topicId },
      dedupeKey: `question:${view.requestId}`
    })
  } catch (err) {
    console.warn('[notifications] Failed to raise the question notification:', err)
  }
}

/**
 * A turn finished.
 *
 * Only the **settled final** turn notifies: goal auto-continuation rounds and queues chain turns
 * back-to-back, and notifying every one of them would spam the user; the last one is the meaningful
 * "task done".
 */
export async function notifyTurnComplete(input: {
  topicId: number
  turnId?: number
  settled: boolean
  goalWillContinue?: boolean | null
  goalClosed?: boolean
  cancelled?: boolean
}): Promise<void> {
  try {
    if (!input.settled || input.cancelled || input.goalWillContinue === true) return
    const copy = getNotificationCopy()
    const topic = await safeTopicTitle(input.topicId)
    const suffix = input.goalClosed ? copy.turnComplete.goalClosedSuffix : ''
    notificationCenter.notify({
      kind: 'turn-complete',
      title: copy.turnComplete.title,
      body: copy.turnComplete.body(topic) + suffix,
      target: input.topicId != null ? { kind: 'harness-topic', topicId: input.topicId } : undefined,
      dedupeKey: `turn-complete:${input.topicId}:${input.turnId ?? ''}`
    })
  } catch (err) {
    console.warn('[notifications] Failed to raise the turn-complete notification:', err)
  }
}

/** A scheduled task run finished (headless runs have no renderer events at all) */
export async function notifyScheduleComplete(input: {
  title: string
  status: 'completed' | 'failed' | 'cancelled'
  reason?: string
  topicId?: number
}): Promise<void> {
  try {
    if (input.status === 'cancelled') return
    const copy = getNotificationCopy()
    const failed = input.status === 'failed'
    notificationCenter.notify({
      kind: 'schedule-complete',
      title: failed ? copy.schedule.failedTitle : copy.schedule.completedTitle,
      body: failed
        ? copy.schedule.failedBody(input.title, input.reason)
        : copy.schedule.completedBody(input.title),
      target: input.topicId != null ? { kind: 'harness-topic', topicId: input.topicId } : undefined,
      dedupeKey: `schedule:${input.title}:${input.status}`
    })
  } catch (err) {
    console.warn('[notifications] Failed to raise the schedule notification:', err)
  }
}

/**
 * Plugin-facing notification (the abstract capability plugins may call).
 *
 * Plugins cannot impersonate host kinds: the kind is always `plugin` and the title is prefixed with
 * the plugin's display name, so the user can tell who is talking. Callers must have declared the
 * `notifications` permission (enforced in the plugin context).
 */
export async function notifyPlugin(
  pluginId: string,
  pluginName: string,
  input: PluginNotificationInput
): Promise<void> {
  try {
    const copy = getNotificationCopy()
    const title = `${copy.plugin.titlePrefix(pluginName)}${input.title}`
    notificationCenter.notify({
      kind: 'plugin',
      title: title.slice(0, 120),
      body: input.body.slice(0, 300),
      // Legacy `topicId` is normalized here so published plugins keep their click-through
      target: notificationTargetOf(input),
      dedupeKey: input.dedupeKey
        ? `plugin:${pluginId}:${input.dedupeKey}`
        : `plugin:${pluginId}:${title}:${input.body}`,
      silent: input.silent
    })
  } catch (err) {
    console.warn(`[notifications] Plugin '${pluginId}' notification failed:`, err)
  }
}
