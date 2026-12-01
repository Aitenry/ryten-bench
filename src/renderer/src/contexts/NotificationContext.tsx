import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type { NotificationItem } from '@renderer/types/notification'
import type { PluginInboxMessage } from '@shared/plugin/inbox'
import { NotificationContext } from './NotificationContextCore'

/**
 * Message-center state for the shell.
 *
 * Two independent feeds are merged here:
 * - **host** notifications (in-memory; e.g. notes graph build progress) — `addNotification` et al;
 * - **plugin inbox** messages (persisted in the main process, pushed by `ctx.notifications.push`)
 *   — loaded once on mount and kept in sync through the `plugin-inbox:changed` push.
 *
 * The panel shows both, ordered by time; plugin rows are visually tagged with the plugin name.
 */

/** Inbox row → panel item (id is namespaced so it can never collide with a host notification id) */
function toPanelItem(message: PluginInboxMessage): NotificationItem {
  return {
    id: `plugin:${message.id}`,
    type: message.type ?? 'plugin',
    title: message.title,
    description: message.description,
    timestamp: message.createdAt,
    read: message.read,
    source: 'plugin',
    pluginId: message.pluginId,
    pluginName: message.pluginName,
    ...(message.target ? { target: message.target } : {})
  }
}

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [hostItems, setHostItems] = useState<NotificationItem[]>([])
  const [inbox, setInbox] = useState<PluginInboxMessage[]>([])

  const addNotification = useCallback((notification: NotificationItem) => {
    setHostItems((prev) => {
      const exists = prev.find((n) => n.id === notification.id)
      if (exists) {
        return prev.map((n) =>
          n.id === notification.id
            ? ({ ...n, ...notification, read: n.read } as NotificationItem)
            : n
        )
      }
      return [...prev, notification]
    })
  }, [])

  const updateNotification = useCallback((id: string, updates: Partial<NotificationItem>) => {
    setHostItems((prev) =>
      prev.map((n) => (n.id === id ? ({ ...n, ...updates, read: n.read } as NotificationItem) : n))
    )
  }, [])

  const removeNotification = useCallback((id: string) => {
    setHostItems((prev) => prev.filter((n) => n.id !== id))
  }, [])

  // Plugin inbox: initial load + live updates from the main process
  useEffect(() => {
    const bridge = window.api?.pluginInbox
    if (!bridge) return
    let cancelled = false
    void bridge
      .list()
      .then((rows) => {
        if (!cancelled) setInbox(rows)
      })
      .catch((err) => console.warn('[notifications] Failed to load the plugin inbox:', err))
    const unsubscribe = bridge.onChanged((rows) => setInbox(rows))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const markAllRead = useCallback(() => {
    setHostItems((prev) => prev.map((n) => ({ ...n, read: true })))
    // Optimistic local mark, then persist through the main process (which broadcasts the final list)
    setInbox((prev) => prev.map((m) => (m.read ? m : { ...m, read: true })))
    void window.api?.pluginInbox?.markRead().catch(() => undefined)
  }, [])

  const notifications = useMemo(
    () =>
      [...hostItems, ...inbox.map(toPanelItem)].sort((a, b) => a.timestamp - b.timestamp),
    [hostItems, inbox]
  )

  const unreadCount = notifications.filter((n) => !n.read).length

  return (
    <NotificationContext.Provider
      value={{
        notifications,
        unreadCount,
        addNotification,
        updateNotification,
        removeNotification,
        markAllRead
      }}
    >
      {children}
    </NotificationContext.Provider>
  )
}
