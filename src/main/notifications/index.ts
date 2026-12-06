import { Notification as ElectronNotification } from 'electron'
import { settingsStore } from '../context'
import { getTopicById } from '../database/mapper/harness/harness'
import { safeSend } from '../safe-send'
import { getMainWindow } from '../windows/window-manager'
import {
  NOTIFICATION_OPEN_TARGET_CHANNEL,
  resolveNotificationPreferences,
  shouldNotify,
  type NotificationActivity,
  type NotificationTarget
} from '../../shared/notifications'
import { NotificationCenter, type NotificationPresenter, type NotificationRequest } from './center'

/**
 * Default wiring of the notification center: Electron presenter + real window activity + settings.
 *
 * Kept in its own module so `center.ts` stays pure and unit-testable: nothing here is imported by
 * the policy tests.
 */

/** Main → renderer event used by a notification click (shared with the renderer bridge) */
export const OPEN_NOTIFICATION_TARGET_CHANNEL = NOTIFICATION_OPEN_TARGET_CHANNEL

/** Electron OS-notification presenter (Windows toasts need the appUserModelId already set in main/index.ts) */
const electronPresenter: NotificationPresenter = {
  present({ title, body, silent }) {
    // Some Linux desktops / dev environments have no notification service: degrade silently.
    if (!ElectronNotification.isSupported()) {
      return { onClick: () => {}, close: () => {} }
    }
    const notification = new ElectronNotification({ title, body, silent })
    notification.show()
    return {
      onClick: (callback) => {
        notification.on('click', callback)
      },
      close: () => {
        try {
          notification.close()
        } catch {
          // Already dismissed
        }
      }
    }
  }
}

/** Current main-window activity; a missing/destroyed window counts as "away" */
export function notificationActivity(): NotificationActivity {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return { focused: false, minimized: false, visible: false }
  return { focused: win.isFocused(), minimized: win.isMinimized(), visible: win.isVisible() }
}

/** Click handler: restore + focus the window, then ask the renderer to open the target */
function activateNotification(request: NotificationRequest): void {
  if (request.target) activateNotificationTarget(request.target)
}

/** Focus the app and route an allow-listed notification target into the renderer. */
export function activateNotificationTarget(target: NotificationTarget): void {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
  safeSend(win.webContents, OPEN_NOTIFICATION_TARGET_CHANNEL, { target })
}

/** Process-wide notification center (host events + plugin API share it) */
export const notificationCenter = new NotificationCenter({
  activity: notificationActivity,
  preferences: () => resolveNotificationPreferences(settingsStore.get('notifications')),
  presenter: electronPresenter,
  onActivate: activateNotification,
  shouldNotify
})

/** Read a session title for the notification body (missing session → null) */
export async function notificationTopicTitle(topicId: number): Promise<string | null> {
  try {
    const [row] = await getTopicById(topicId)
    return row?.title?.trim() ? row.title.trim() : null
  } catch {
    return null
  }
}
