import React, { useEffect } from 'react'
import { NOTIFICATION_OPEN_TARGET_CHANNEL, type NotificationTarget } from '@shared/notifications'
import { useOpenNotificationTarget } from '@renderer/notifications/openTarget'

/**
 * Renderer side of an **OS-notification click**.
 *
 * The main process already restored/focused the window (`notifications/index.ts`); this bridge
 * hands the stored target to the shared opener (`useOpenNotificationTarget`), which is the same code
 * path the in-app message center uses — so both entry points land in the same place.
 *
 * Kept as its own always-mounted bridge instead of a handler inside HarnessView: the click may
 * arrive while the user is on notes, plugins or settings.
 */
export const NotificationOpenTargetBridge: React.FC = () => {
  const openTarget = useOpenNotificationTarget()

  useEffect(() => {
    const unsubscribe = window.api.system.on(NOTIFICATION_OPEN_TARGET_CHANNEL, (data) => {
      const target = (data as { target?: NotificationTarget } | null)?.target
      if (!target) return
      void openTarget(target).catch((err) => {
        console.error('[notifications] Failed to open the notification target:', err)
      })
    })
    return unsubscribe
  }, [openTarget])

  return null
}
