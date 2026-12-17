import logger from 'electron-log'
import type { IpcHandlerMap } from '../register'
import { findChatWorkspace, listChatWorkspaceIds } from '../../services/harness/chat/workspace'
import { activateChatWorkspace } from '../../services/harness/chat/activation'

/**
 * IPC for "Chat" mode (the 7th domain of the harness plugin).
 *
 * This mode **has no user workspace concept**: the user just opens a session and chats. But the
 * model's file tools need a writable root (that is what the virtual `/` is mounted on), and the
 * file explorer needs a root too — so the mode ships **one shared app-initialized directory** for
 * every session; see main/services/harness/chat/workspace.ts.
 *
 * Two rules:
 * - **Never throw**: actions uniformly return `{ ok, error?, data? }` and the renderer shows
 *   prompts based on that (the same convention as the workshop);
 * - **Switching only goes through "write settings + broadcast"**: the AI working directory, the
 *   explorer root, the file IPC boundary, the file-change review, and the memory scope all
 *   recognize `harness.workspacePath` + `activeWorkspaceId` — the same mechanism as switching a
 *   plugin session to the plugin directory (see workshop/workspace.ts).
 */
export function chatIpcHandlers(): IpcHandlerMap {
  const handlers: IpcHandlerMap = {}
  /** Inbound channel: the plugin's namespace prefix appears only here */
  const handle = (channel: string, handler: (...args: never[]) => unknown): void => {
    handlers[`harness:${channel}`] = handler
  }

  /**
   * Enter "Chat" mode / open any chat session: ensure the shared chat directory and workspace row
   * exist, and make it the active workspace. Returns that shared directory as `dir`.
   */
  handle('chat-ensure-workspace', async () => {
    try {
      const activation = await activateChatWorkspace()
      return { ok: true, data: activation }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.warn('[Chat] Failed to initialize chat working directory:', message)
      return { ok: false, error: message }
    }
  })

  /**
   * All current "Chat" workspace ids (sidebar: filters the "Chat" row out of the "Work" list and
   * recognizes its own row).
   *
   * The renderer does not build paths itself to determine the kind (`<userData>/chat` — only the
   * main process knows how to resolve it); same approach as `workshop-state.pluginWorkspaces`.
   */
  handle('chat-workspaces', async () => {
    try {
      const ids = await listChatWorkspaceIds()
      const workspace = await findChatWorkspace()
      return { ok: true, data: { ids, rootWorkspaceId: workspace?.id ?? null } }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.warn('[Chat] Failed to read chat workspaces:', message)
      return { ok: false, error: message }
    }
  })

  return handlers
}
