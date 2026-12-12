/**
 * Approval broadcast wiring for the harness IPC domain (P2 seam).
 *
 * Connects the permission gate's pending/resolved callbacks to the renderer: the approval modal
 * receives serializable request views, and the topic row indicator switches to "waiting".
 * Extracted from `registerHarnessIpc`; the registrar passes the channel and its topic broadcaster.
 */
import { BrowserWindow } from 'electron'
import logger from 'electron-log'
import { safeSend } from '../../safe-send'
import { permissionGate, type ApprovalRequestView } from '../../runtime/harness/permission-gate'
import type { EffectScope } from '../register'

export interface ApprovalBroadcastOptions {
  /** Main → renderer channel that opens the approval modal. */
  approvalAsked: string
  /** Existing broadcaster that re-renders the topic row state. */
  broadcastTopicPending: (topicId: number) => void
}

/** Subscribe the permission-gate callbacks in the caller's effect scope (LIFO teardown). */
export function wireHarnessApprovalBroadcasts(
  scope: EffectScope,
  options: ApprovalBroadcastOptions
): void {
  const { approvalAsked, broadcastTopicPending } = options

  scope.effect(() => {
    permissionGate.onApprovalAsked = (pending: ApprovalRequestView) => {
      // Only broadcast serializable views (no resolve / signal, pure JSON)
      const payload = {
        topicId: pending.topicId,
        requestId: pending.requestId,
        toolName: pending.toolName,
        detail: pending.detail,
        reason: pending.reason,
        reasonCode: pending.reasonCode,
        requestedMode: pending.requestedMode,
        justification: pending.justification
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) safeSend(win.webContents, approvalAsked, payload)
      }
      // Tell the sidebar the topic is waiting (in progress → breathing yellow dot).
      broadcastTopicPending(pending.topicId)
      logger.info(
        `[Permission] Pending approval requestId=${pending.requestId} tool=${pending.toolName} reason=${pending.reasonCode}`
      )
    }
    // Settled (allow / deny / abort) → retract the yellow dot and return to in progress.
    permissionGate.onResolved = broadcastTopicPending
    return () => {
      // Once teardown starts no one can answer: settle all pending approvals as denied (fail closed).
      permissionGate.onApprovalAsked = undefined
      permissionGate.onResolved = undefined
      permissionGate.abortAll()
    }
  })
}
