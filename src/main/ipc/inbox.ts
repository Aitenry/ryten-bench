import { ipcMain } from 'electron'
import { PLUGIN_INBOX_IPC } from '../../shared/plugin/inbox'
import { clearInbox, listInbox, markInboxRead } from '../notifications/inbox'

/**
 * Shell IPC for the **plugin message center** (in-app inbox).
 *
 * Only the shell uses these channels: the renderer reads the rows and marks them read/clears them.
 * Plugins never call this bridge — they push through `ctx.notifications.push(...)` in the main
 * process, which checks permissions and ownership (a plugin cannot write rows for another plugin).
 */

function normalizeIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const ids = value.filter((item): item is string => typeof item === 'string' && item.length > 0)
  return ids.length > 0 ? ids : undefined
}

export function registerPluginInboxIpc(): void {
  ipcMain.handle(PLUGIN_INBOX_IPC.list, () => listInbox())

  ipcMain.handle(PLUGIN_INBOX_IPC.markRead, (_event, ids: unknown) =>
    markInboxRead(normalizeIds(ids))
  )

  ipcMain.handle(PLUGIN_INBOX_IPC.clear, (_event, pluginId: unknown) =>
    clearInbox(typeof pluginId === 'string' && pluginId.length > 0 ? pluginId : undefined)
  )
}
