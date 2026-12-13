/**
 * Queue event wiring for the harness IPC domain (P2 seam).
 *
 * The interjection queue is a pure state machine; this module only connects its two callbacks to
 * window broadcasts. Keeping it out of `registerHarnessIpc` makes the registrar smaller and the
 * queue side effects independently reviewable.
 */
import { BrowserWindow } from 'electron'
import { safeSend } from '../../safe-send'
import { harnessQueue } from '../../services/harness/queue-store'
import { persistQueueNow, restoreQueueFromDisk } from '../../services/harness/queue-persistence'
import type { EffectScope } from '../register'

export interface QueueBroadcastOptions {
  /** Main → renderer channel for "message merged into the running turn". */
  queueSteered: string
  /** Existing queue-changed broadcaster (kept in the registrar; it also updates topic status). */
  broadcastQueue: (topicId: number) => void
}

/**
 * Subscribe the queue callbacks inside the caller's effect scope; both are unsubscribed LIFO on
 * teardown.
 */
export function wireHarnessQueueBroadcasts(
  scope: EffectScope,
  options: QueueBroadcastOptions
): void {
  const { broadcastQueue, queueSteered } = options

  // Restore what a previous run had queued (crash / forced restart). Entries are shown in the
  // queue again and can be sent from there; they are NOT auto-sent (that would surprise the user
  // after a restart). See services/harness/queue-persistence.ts.
  restoreQueueFromDisk()

  // Queue changed → broadcast to all windows (the interjection queue above the input box refreshes live)
  scope.effect(() => {
    harnessQueue.onChanged = ({ topicId }) => {
      broadcastQueue(topicId)
      persistQueueNow()
    }
    return () => {
      harnessQueue.onChanged = null
    }
  })

  // Interjection merged into the current turn (pure injection) → broadcast to all windows: the
  // frontend clears the queue row and shows a brief confirmation.
  scope.effect(() => {
    harnessQueue.onConsumed = (eventPayload) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          safeSend(win.webContents, queueSteered, {
            topicId: eventPayload.topicId,
            itemId: eventPayload.item.id,
            text: eventPayload.item.text
          })
        }
      }
    }
    return () => {
      harnessQueue.onConsumed = null
    }
  })
}
