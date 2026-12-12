import { getMainLanguage } from '../i18n'

/**
 * Copy for OS notifications, kept next to the notification code instead of in `i18n/messages.ts`.
 *
 * Why: notification text is short, always needs the same truncation rules, and is only used here;
 * keeping it in a dedicated module avoids touching the giant main-message tree for every new
 * attention kind. The language source is the same one (`getMainLanguage`), so it follows the UI.
 *
 * Both languages are typed by the Chinese object (`typeof zhCN`), so a missing English key is a
 * compile error.
 */

/** Truncate a one-line preview (titles / questions can be arbitrarily long) */
export function truncateNotificationText(text: string, max = 120): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`
}

const zhCN = {
  permission: {
    title: '需要你的授权',
    body: (toolName: string, reason: string, detail: string) =>
      truncateNotificationText(`${toolName}：${reason}${detail ? `（${detail}）` : ''}`, 160),
    topicSuffix: (title: string) => ` · 会话「${title}」`
  },
  question: {
    title: 'Rita 在等你回复',
    body: (text: string) => truncateNotificationText(text, 140),
    topicSuffix: (title: string) => ` · 会话「${title}」`
  },
  planReview: {
    title: '计划待你批准',
    body: 'Rita 已完成计划，等待你的批准后开始执行',
    topicSuffix: (title: string) => ` · 会话「${title}」`
  },
  turnComplete: {
    title: '任务已完成',
    body: (topicTitle: string) =>
      topicTitle ? `会话「${topicTitle}」本轮已完成` : '这一轮任务已完成',
    goalClosedSuffix: '，目标已结束'
  },
  schedule: {
    completedTitle: '定时任务已完成',
    failedTitle: '定时任务执行失败',
    completedBody: (title: string) => `「${truncateNotificationText(title, 80)}」执行完成`,
    failedBody: (title: string, reason?: string) =>
      truncateNotificationText(
        `「${truncateNotificationText(title, 80)}」执行失败${reason ? `：${reason}` : ''}`,
        160
      )
  },
  plugin: {
    titlePrefix: (pluginName: string) => `${pluginName}：`
  }
}

const enUS: typeof zhCN = {
  permission: {
    title: 'Authorization needed',
    body: (toolName: string, reason: string, detail: string) =>
      truncateNotificationText(`${toolName}: ${reason}${detail ? ` (${detail})` : ''}`, 160),
    topicSuffix: (title: string) => ` · Session "${title}"`
  },
  question: {
    title: 'Rita is waiting for your reply',
    body: (text: string) => truncateNotificationText(text, 140),
    topicSuffix: (title: string) => ` · Session "${title}"`
  },
  planReview: {
    title: 'Plan awaiting approval',
    body: 'Rita finished the plan and starts executing once you approve it',
    topicSuffix: (title: string) => ` · Session "${title}"`
  },
  turnComplete: {
    title: 'Task completed',
    body: (topicTitle: string) =>
      topicTitle ? `"${topicTitle}" finished this turn` : 'This turn finished',
    goalClosedSuffix: '; the goal is complete'
  },
  schedule: {
    completedTitle: 'Scheduled task completed',
    failedTitle: 'Scheduled task failed',
    completedBody: (title: string) => `"${truncateNotificationText(title, 80)}" finished`,
    failedBody: (title: string, reason?: string) =>
      truncateNotificationText(
        `"${truncateNotificationText(title, 80)}" failed${reason ? `: ${reason}` : ''}`,
        160
      )
  },
  plugin: {
    titlePrefix: (pluginName: string) => `${pluginName}: `
  }
}

export type NotificationCopy = typeof zhCN

/** Copy for the current UI language */
export function getNotificationCopy(): NotificationCopy {
  return getMainLanguage() === 'en-US' ? enUS : zhCN
}
