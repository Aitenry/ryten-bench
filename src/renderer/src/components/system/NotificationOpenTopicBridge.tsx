import React, { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { harnessApi } from '@renderer/api/harness'
import { useHarness } from '@renderer/contexts/harness/HarnessContextCore'
import { NOTIFICATION_OPEN_TOPIC_CHANNEL } from '@shared/notifications'

/**
 * Main → renderer side of an OS-notification click.
 *
 * The main process already restored/focused the window (`notifications/index.ts`); opening the
 * session itself needs the renderer's topic state machine. Kept as its own always-mounted bridge
 * instead of a handler inside the Harness page: the click may arrive while the user is on notes,
 * plugins or settings, and `handleSelectTopic` lives in the harness provider (which is mounted
 * app-wide), so the session still opens and the page navigates to it.
 */
export const NotificationOpenTopicBridge: React.FC = () => {
  const navigate = useNavigate()
  const harness = useHarness()

  useEffect(() => {
    const unsubscribe = window.api.system.on(NOTIFICATION_OPEN_TOPIC_CHANNEL, (data) => {
      const topicId = (data as { topicId?: unknown } | null)?.topicId
      if (typeof topicId !== 'number') return
      void (async () => {
        try {
          navigate('/harness')
          const rows = await harnessApi.harness.getTopicById(topicId)
          const topic = rows?.[0]
          if (topic) await harness.handleSelectTopic(topic)
        } catch (err) {
          console.error('[notifications] Failed to open the session from a notification click:', err)
        }
      })()
    })
    return unsubscribe
  }, [harness, navigate])

  return null
}
