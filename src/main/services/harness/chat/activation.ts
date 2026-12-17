import { settingsStore } from '../../../context'
import { syncWorkspaceWatcher } from '../../../workspace'
import type { HarnessSettings } from '../../../types/settings'
import { ensureChatWorkspace } from './workspace'

/**
 * Writes the "chat" mode directory as the **active workspace** (recognized by the AI working
 * directory / explorer root / file IPC boundary).
 *
 * Why a separate module: the chat directory **calculation** lives in chat/workspace.ts (pure
 * filesystem + database), while "switching the active workspace" writes electron-store and
 * re-roots the file watcher — that is main-process environment work. Split apart, the offline
 * tooling can import workspace.ts alone to verify directory rules without dragging in the
 * settings store or the watcher.
 *
 * Every chat session shares the same directory (`<userData>/chat/`), so opening or switching a
 * session never changes the active path; it only ensures the workspace row exists and is active.
 *
 * Two rules (the same ones the workshop uses when switching plugin workspaces):
 * - Only one path: "write settings + resync watcher" — file tools, the explorer, change review
 *   and memory scope all read only `harness.workspacePath` + `activeWorkspaceId`;
 * - **Idempotent**: if the directory / workspace is unchanged, do nothing, avoiding rebuilding
 *   the file watcher on every session entry.
 */
export interface ChatActivation {
  workspaceId: number
  /** Shared working directory of chat mode (`<userData>/chat/`) */
  dir: string
}

/** Write settings + re-root the watcher (does not write again when unchanged) */
function writeActiveChatWorkspace(dir: string, workspaceId: number): void {
  const harness = settingsStore.get('harness') as HarnessSettings | undefined
  if (harness?.workspacePath === dir && harness?.activeWorkspaceId === workspaceId) return
  settingsStore.set('harness', {
    ...(harness ?? ({} as HarnessSettings)),
    workspacePath: dir,
    activeWorkspaceId: workspaceId
  })
  syncWorkspaceWatcher()
}

/**
 * Enter "chat" mode / open any chat session: active workspace = the one shared chat directory
 * (`<userData>/chat/`). The directory is recreated on demand if it was deleted manually, otherwise
 * the model's file tools would hit ENOENT ("file content not operable").
 */
export async function activateChatWorkspace(): Promise<ChatActivation> {
  const workspace = await ensureChatWorkspace()
  writeActiveChatWorkspace(workspace.path, workspace.id)
  return { workspaceId: workspace.id, dir: workspace.path }
}
