import type { NotificationTarget } from '@shared/notifications'

/**
 * **Generic** notification type for the message center (shell service + plugin inbox).
 *
 * Two sources share the panel:
 * - `source: 'host'` — a feature compiled into the app (today: notes graph build progress) pushes
 *   through `NotificationProvider.addNotification`;
 * - `source: 'plugin'` — a plugin called `ctx.notifications.push(...)` in the main process; the row
 *   is persisted by the host inbox store and arrives through the preload bridge.
 *
 * The **carrier** (the bell list, unread badge) belongs to the shell; the **concrete shape** of a
 * row belongs to whoever produced it. Core reads only the generic fields plus known extension
 * fields by name (e.g. `overallProgress` for build progress).
 */
export interface NotificationItem {
  id: string
  /** Notification category (e.g. 'build_progress', or a plugin-defined type) */
  type: string
  title: string
  description: string
  timestamp: number
  readonly?: boolean
  read: boolean
  onClick?: () => void

  /** Where the row came from (absent = host feature) */
  source?: 'host' | 'plugin'
  /** Set when `source === 'plugin'` */
  pluginId?: string
  /** Plugin display name captured when the message was pushed */
  pluginName?: string
  /** Click destination for plugin messages */
  target?: NotificationTarget

  /** Plugin extension fields (e.g. scopeKey / overallProgress / completed for build progress), read by core as needed */
  [key: string]: unknown
}

/** Base notification fields (plugins `extends` this when extending their own notification type) */
export type BaseNotification = NotificationItem
