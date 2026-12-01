import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { harnessApi } from '@renderer/api/harness'
import { requestOpenTopic } from '@renderer/utils/harness/open-topic-request'
import type { NotificationTarget } from '@shared/notifications'

/**
 * Open a notification target inside the renderer.
 *
 * Shared by the two entry points so they cannot drift:
 * - the **OS notification** click (arrives as a `harness:notification-open-target` push from main);
 * - the **in-app message center** row click (the target is stored on the message).
 *
 * `plugin-route` only accepts a concrete absolute path (the value crossed an untrusted boundary at
 * some point); `harness-topic` is handed to the assistant sidebar, which owns the mode tab and the
 * workspace switch — selecting the session here directly would open it under the mode that happens
 * to be active (a plugin session shown while the tab still says "work").
 */
export function useOpenNotificationTarget(): (target: NotificationTarget) => Promise<void> {
  const navigate = useNavigate()

  return useCallback(
    async (target: NotificationTarget): Promise<void> => {
      if (target.kind === 'plugin-route') {
        if (typeof target.path === 'string' && target.path.startsWith('/')) navigate(target.path)
        return
      }
      if (target.kind !== 'harness-topic' || typeof target.topicId !== 'number') return
      const rows = await harnessApi.harness.getTopicById(target.topicId)
      const topic = rows?.[0]
      if (!topic) return
      // No assistant sidebar (the standalone /login layout) took the request: plain navigation is
      // the best that page can do, and it keeps the old "click a notification, land in the app"
      // behaviour instead of a silent no-op.
      if (!requestOpenTopic(topic)) navigate('/harness')
    },
    [navigate]
  )
}
