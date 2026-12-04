/**
 * IPC bridge for the activity feed.
 *
 * The renderer can ask for a snapshot and acknowledge failed items; every change is pushed to the
 * main window only. The bridge never throws when the window is gone (quit, reload, re-created
 * window), and `getSnapshot` is always available for a late subscriber.
 */
import { ipcMain } from 'electron'
import { ACTIVITY_CHANNELS } from '../../shared/activity.ts'
import { safeSend } from '../safe-send.ts'
import { getMainWindow } from '../windows/window-manager.ts'
import { activity } from './index.ts'

let registered = false

export function registerActivityIpc(): void {
  if (registered) return
  registered = true

  ipcMain.handle(ACTIVITY_CHANNELS.snapshot, () => activity.getSnapshot())
  ipcMain.handle(ACTIVITY_CHANNELS.acknowledge, () => {
    activity.acknowledgeFailures()
  })

  activity.subscribe((snapshot) => {
    const window = getMainWindow()
    if (!window || window.isDestroyed()) return
    safeSend(window.webContents, ACTIVITY_CHANNELS.changed, snapshot)
  })
}
