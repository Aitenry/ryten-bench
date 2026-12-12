import { app, BrowserWindow } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import logger from 'electron-log'
import { safeSend } from '../safe-send'
import { renameSyncWithRetry } from '../shared/rename-with-retry.ts'
import {
  PLUGIN_INBOX_FIELD_LIMITS,
  PLUGIN_INBOX_IPC,
  trimInbox,
  type PluginInboxMessage,
  type PluginInboxPushInput
} from '../../shared/plugin/inbox'

/**
 * Main-process store for the **plugin message center** (in-app inbox).
 *
 * Deliberately distinct from `notifications/center.ts`: that module raises transient OS toasts; this
 * one persists rows that the shell's "Messages" panel renders. Plugins reach it through
 * `ctx.notifications.push(...)`.
 *
 * Storage: one JSON file under `userData` (`plugin-inbox.json`). The inbox is a convenience feed, so
 * it is capped (`PLUGIN_INBOX_LIMITS`) and written synchronously — the volume is tiny (a few hundred
 * short strings) and a lost write is not worth a write queue.
 *
 * Isolation: rows carry `pluginId`; a plugin can only create its own rows (the host fills the id and
 * the display name), and the renderer can clear all or by plugin. Plugins never read other plugins'
 * rows through `ctx` (only the shell reads the list).
 */

interface InboxFile {
  version: 1
  messages: PluginInboxMessage[]
}

let loaded: PluginInboxMessage[] = []
/** Whether the file has been read once (lazy hydration on first access) */
let hydrated = false

function inboxFile(): string {
  return path.join(app.getPath('userData'), 'plugin-inbox.json')
}

function trimText(value: unknown, max: number): string {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length > max ? text.slice(0, max) : text
}

/** Keep the newest `perPlugin` rows per plugin and the newest `total` rows overall (pure, testable) */
function load(): PluginInboxMessage[] {
  if (hydrated) return loaded
  hydrated = true
  let messages: PluginInboxMessage[] = []
  try {
    const file = inboxFile()
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<InboxFile>
      if (Array.isArray(parsed.messages)) {
        messages = trimInbox(
          parsed.messages.filter(
            (message): message is PluginInboxMessage =>
              !!message &&
              typeof message.id === 'string' &&
              typeof message.pluginId === 'string' &&
              typeof message.title === 'string'
          )
        )
      }
    }
  } catch (err) {
    // A corrupt inbox must never block startup: start empty and overwrite on the next push
    logger.warn('[PluginInbox] Failed to read the inbox file, starting empty:', err)
    messages = []
  }
  loaded = messages
  return loaded
}

function persist(messages: PluginInboxMessage[]): void {
  try {
    const file = inboxFile()
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, messages } satisfies InboxFile), 'utf-8')
    renameSyncWithRetry(tmp, file)
  } catch (err) {
    logger.warn('[PluginInbox] Failed to persist the inbox:', err)
  }
}

/** Push the current list to every window (the shell re-renders its message panel) */
function broadcast(messages: PluginInboxMessage[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) safeSend(win.webContents, PLUGIN_INBOX_IPC.changed, messages)
  }
}

/** Current rows, oldest first */
export function listInbox(): PluginInboxMessage[] {
  return load()
}

/**
 * Add one row for a plugin. Returns the stored message (id/createdAt/read filled by the host).
 *
 * Callers (`plugins/context.ts`) must have checked the `notifications` permission and sanitized the
 * target; this layer only enforces lengths and retention.
 */
export function pushInboxMessage(
  pluginId: string,
  pluginName: string,
  input: PluginInboxPushInput
): PluginInboxMessage {
  const title = trimText(input?.title, PLUGIN_INBOX_FIELD_LIMITS.title)
  if (!title) throw new Error('ctx.notifications.push requires a title')
  const message: PluginInboxMessage = {
    id: `${pluginId}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`,
    pluginId,
    pluginName,
    title,
    description: trimText(input?.description, PLUGIN_INBOX_FIELD_LIMITS.description),
    ...(input?.type ? { type: trimText(input.type, PLUGIN_INBOX_FIELD_LIMITS.type) } : {}),
    ...(input?.target ? { target: input.target } : {}),
    createdAt: Date.now(),
    read: false
  }
  loaded = trimInbox([...load(), message])
  persist(loaded)
  broadcast(loaded)
  return message
}

/** Mark rows read (all when `ids` is omitted). Returns the updated list. */
export function markInboxRead(ids?: string[]): PluginInboxMessage[] {
  const wanted = ids && ids.length > 0 ? new Set(ids) : null
  let changed = false
  loaded = load().map((message) => {
    if (message.read) return message
    if (wanted && !wanted.has(message.id)) return message
    changed = true
    return { ...message, read: true }
  })
  if (changed) {
    persist(loaded)
    broadcast(loaded)
  }
  return loaded
}

/** Remove rows (all when `pluginId` is omitted, e.g. plugin uninstall). Returns the updated list. */
export function clearInbox(pluginId?: string): PluginInboxMessage[] {
  const before = load()
  const next = pluginId ? before.filter((message) => message.pluginId !== pluginId) : []
  if (next.length !== before.length) {
    loaded = next
    persist(loaded)
    broadcast(loaded)
  }
  return loaded
}
