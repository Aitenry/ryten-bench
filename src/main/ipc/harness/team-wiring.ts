/**
 * Agent Teams channels for the harness IPC domain (P2 seam).
 *
 * Extracted from `registerHarnessIpc`: the team-mode toggle and the shared task board only need the
 * two process-level stores — the per-topic mode switch and the board snapshot/activity log — plus
 * the live broadcasts that keep the sidebar checkbox, the top-bar hint and the collaboration panel
 * in sync. These registrations depend on nothing but those store singletons and the registrar's
 * `handle` helper, so they form a cohesive block that can be reviewed on its own.
 *
 * The plan-mode channels deliberately stay in the registrar: enabling plan mode also pauses an
 * active goal through `goalStore`, so that handler is kept next to the goal lifecycle it
 * coordinates with.
 *
 * The event channels are passed in by the caller instead of importing `HARNESS_EVENTS` from
 * `harness.ts`; that keeps the dependency one-way (registrar → this module) and avoids a cycle.
 * Channel names and payloads are unchanged by the extraction.
 */
import { BrowserWindow } from 'electron'
import { safeSend } from '../../safe-send'
import { teamModeStore } from '../../runtime/harness/team-mode'
import { teamStore } from '../../runtime/harness/team'
import { listTeamTaskEvents } from '../../database/mapper/harness/team-task-event'
import type { EffectScope } from '../register'
import type { HarnessHandlerRegistrar } from './goal-wiring'

export interface TeamWiringOptions {
  /** Registrar helper that namespaces a flat channel name with the `harness:` prefix. */
  handle: HarnessHandlerRegistrar
  /** Main → renderer channel for Agent Teams mode changes (sidebar checkbox / top-bar hint). */
  teamModeUpdated: string
  /** Main → renderer channel for shared task board snapshots (the collaboration panel refreshes live). */
  teamUpdated: string
}

/**
 * Register the Agent Teams IPC handlers and subscribe the live team broadcasts inside the caller's
 * effect scope (the subscriptions are rolled back on scope teardown).
 *
 * Failures do not throw: the stores treat a database read failure as "disabled" / "empty board"
 * and keep the turn running, matching the previous behavior. That behavior is unchanged by the
 * extraction.
 */
export function wireHarnessTeamChannels(scope: EffectScope, options: TeamWiringOptions): void {
  const { handle, teamModeUpdated, teamUpdated } = options

  // Agent Teams mode (opt-in, per topic): read (backfilling the in-memory cache) / toggle (persist + broadcast)
  handle('harness-team-mode-get', async (topicId: number) => {
    const enabled = await teamModeStore.ensure(topicId)
    return { topicId, enabled }
  })

  handle('harness-team-mode-set', async (payload: { topicId: number; enabled: boolean }) =>
    teamModeStore.setEnabled(payload.topicId, payload.enabled)
  )

  // Team mode changed → broadcast to all windows (sidebar menu checkbox / top bar hint refreshes live)
  scope.effect(() => {
    teamModeStore.onChange = (view) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) safeSend(win.webContents, teamModeUpdated, view)
      }
    }
    return () => {
      teamModeStore.onChange = undefined
    }
  })

  // Shared task board (Agent Teams / super agent): whole-board snapshot push + per-topic fetch.
  // The board is small (max 200 items per topic), so whole-board replacement is simpler and more reliable than a delta protocol; the renderer drops old revisions.
  scope.effect(() => {
    teamStore.onChange = (snapshot) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue
        safeSend(win.webContents, teamUpdated, snapshot)
      }
    }
    return () => {
      teamStore.onChange = undefined
    }
  })
  // Task board read: lazily load the persisted snapshot first (restores the first time the collaboration panel is opened or the tool is called after a restart)
  handle('harness-team-tasks', async (topicId: number) => {
    await teamStore.ensureLoaded(topicId)
    return teamStore.snapshot(topicId)
  })

  // Agent Teams recent activity (task event log; append-only, the panel footer shows the latest entry)
  handle('harness-team-events', async (topicId: number, limit = 20) => {
    const rows = await listTeamTaskEvents(topicId, limit)
    return rows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      action: row.action,
      actorId: row.actor_id,
      actorName: row.actor_name,
      subject: row.subject,
      taskRevision: row.task_revision,
      createdAt: row.created_at
    }))
  })
}
