import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { harnessApi } from '@renderer/api/harness'
import { requestOpenTopic } from '@renderer/utils/harness/open-topic-request'
import type { NotificationTarget } from '@shared/notifications'
import { ROUTES } from '@renderer/route/paths'

/**
 * Open an assistant conversation by id.
 *
 * The row is fetched first and then handed to the assistant sidebar through `requestOpenTopic`,
 * which owns the mode tab and the workspace switch — selecting the session here directly would
 * open it under the mode that happens to be active.
 *
 * @returns `false` when the conversation no longer exists (deleted while the caller was showing
 *   it); callers that can still land on a useful page should fall back after that.
 */
export function useOpenHarnessTopic(): (topicId: number) => Promise<boolean> {
  const navigate = useNavigate()

  return useCallback(
    async (topicId: number): Promise<boolean> => {
      const rows = await harnessApi.harness.getTopicById(topicId)
      const topic = rows?.[0]
      if (!topic) return false
      // No assistant sidebar (the standalone /login layout) took the request: plain navigation is
      // the best that page can do, and it keeps the old "click a notification, land in the app"
      // behaviour instead of a silent no-op.
      if (!requestOpenTopic(topic)) navigate(ROUTES.harness)
      return true
    },
    [navigate]
  )
}

/**
 * Open a notification target inside the renderer.
 *
 * Shared by the two entry points so they cannot drift:
 * - the **OS notification** click (arrives as a `harness:notification-open-target` push from main);
 * - the **in-app message center** row click (the target is stored on the message).
 *
 * `plugin-route` only accepts a concrete absolute path (the value crossed an untrusted boundary at
 * some point); `harness-topic` goes through {@link useOpenHarnessTopic}.
 */
export function useOpenNotificationTarget(): (target: NotificationTarget) => Promise<void> {
  const navigate = useNavigate()
  const openHarnessTopic = useOpenHarnessTopic()

  return useCallback(
    async (target: NotificationTarget): Promise<void> => {
      if (target.kind === 'plugin-route') {
        if (typeof target.path === 'string' && target.path.startsWith('/')) navigate(target.path)
        return
      }
      if (target.kind !== 'harness-topic' || typeof target.topicId !== 'number') return
      await openHarnessTopic(target.topicId)
    },
    [navigate, openHarnessTopic]
  )
}
