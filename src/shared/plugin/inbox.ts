import type { NotificationTarget } from '../notifications'

/**
 * **Plugin inbox** — the in-app message center ("Messages" panel in the shell sidebar).
 *
 * Deliberately separate from OS notifications:
 * - OS notification (`ctx.notifications.show`): a transient toast raised by Electron; the OS shows
 *   it once, nothing is stored.
 * - Inbox message (`ctx.notifications.push`): a persistent row in the shell's message panel, with
 *   unread state; survives a restart and can carry a click target.
 *
 * A plugin may use one or both: "user is away, tell the OS" vs "there is something to read later".
 */

/** One row in the message center */
export interface PluginInboxMessage {
  id: string
  pluginId: string
  /** Display name captured at push time (a plugin may be uninstalled later; the row stays readable) */
  pluginName: string
  title: string
  description: string
  /** Plugin-defined category (lets a plugin filter/style its own rows) */
  type?: string
  /** Where a click should land */
  target?: NotificationTarget
  createdAt: number
  read: boolean
}

/** What a plugin may push (the host fills id / pluginId / pluginName / createdAt / read) */
export interface PluginInboxPushInput {
  title: string
  description?: string
  type?: string
  target?: NotificationTarget
}

/** Retention caps: the inbox is a convenience feed, not a database — keep it bounded. */
export const PLUGIN_INBOX_LIMITS = {
  /** Newest rows kept per plugin */
  perPlugin: 100,
  /** Newest rows kept overall (across all plugins) */
  total: 500
} as const

/** Field length caps (defensive: plugin code is untrusted) */
export const PLUGIN_INBOX_FIELD_LIMITS = {
  title: 200,
  description: 1000,
  type: 64
} as const

/** IPC channels used by the renderer shell to read/update the inbox */
export const PLUGIN_INBOX_IPC = {
  /** invoke → PluginInboxMessage[] (oldest first) */
  list: 'plugin-inbox:list',
  /** invoke(ids?: string[]) → PluginInboxMessage[]; omitted = mark everything read */
  markRead: 'plugin-inbox:mark-read',
  /** invoke(pluginId?: string) → PluginInboxMessage[]; omitted = clear all */
  clear: 'plugin-inbox:clear',
  /** main → renderer push: the full list after any change */
  changed: 'plugin-inbox:changed'
} as const

/**
 * Apply the retention caps: keep the newest `perPlugin` rows of each plugin and the newest `total`
 * rows overall; the result stays ordered oldest → newest.
 *
 * Pure on purpose: the retention rule is the part worth unit-testing, and the main-process store
 * cannot be imported in a plain Node test (it pulls in Electron).
 */
export function trimInbox(messages: PluginInboxMessage[]): PluginInboxMessage[] {
  const perPlugin = new Map<string, number>()
  const newestFirst = [...messages].sort((a, b) => b.createdAt - a.createdAt)
  const kept: PluginInboxMessage[] = []
  for (const message of newestFirst) {
    const count = perPlugin.get(message.pluginId) ?? 0
    if (count >= PLUGIN_INBOX_LIMITS.perPlugin) continue
    perPlugin.set(message.pluginId, count + 1)
    if (kept.length < PLUGIN_INBOX_LIMITS.total) kept.push(message)
  }
  return kept.sort((a, b) => a.createdAt - b.createdAt)
}
