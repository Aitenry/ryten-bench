/**
 * Background jobs channels for the harness IPC domain (P2 seam).
 *
 * Extracted from `registerHarnessIpc`: the top-bar background-tasks entry only needs the jobs
 * registry — list, manual stop and a non-consuming output snapshot — plus the live broadcast that
 * refreshes the running-job list. These registrations depend on nothing else from the registrar,
 * so they form a cohesive block that can be reviewed on its own.
 *
 * The event channel is passed in by the caller instead of importing `HARNESS_EVENTS` from
 * `harness.ts`; that keeps the dependency one-way (registrar → this module) and avoids a cycle.
 * Channel names and payloads are unchanged by the extraction.
 */
import { BrowserWindow } from 'electron'
import { safeSend } from '../../safe-send'
import { jobsRegistry } from '../../runtime/harness/jobs'
import { persistJobsNow, restorePersistedJobs } from '../../services/harness/jobs-persistence'
import type { EffectScope } from '../register'
import type { HarnessHandlerRegistrar } from './goal-wiring'

export interface JobsWiringOptions {
  /** Registrar helper that namespaces a flat channel name with the `harness:` prefix. */
  handle: HarnessHandlerRegistrar
  /** Main → renderer channel for background-job list changes (the top-bar popup refreshes live). */
  jobsUpdated: string
}

/**
 * Register the background-job IPC handlers and subscribe the live job broadcast inside the caller's
 * effect scope (the subscription is rolled back on scope teardown).
 *
 * The channels are unchanged: the renderer's top-bar jobs popup keeps calling `harness-jobs-list`
 * (polled list), `harness-job-kill` (manual stop) and `harness-job-output-peek` (output tail that
 * does not move the model-side `job_output` cursor).
 */
export function wireHarnessJobsChannels(scope: EffectScope, options: JobsWiringOptions): void {
  const { handle, jobsUpdated } = options

  // Jobs left running by a previous process are shown as killed with an explanatory detail (the
  // app cannot safely verify their PIDs after a crash). See services/harness/jobs-persistence.ts.
  restorePersistedJobs()

  // Background task changed → broadcast to all windows (task status refreshes live)
  scope.effect(() => {
    jobsRegistry.onChange = (topicId, jobs) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) safeSend(win.webContents, jobsUpdated, { topicId, jobs })
      }
      // Keep the crash-recovery snapshot in sync with the running set.
      persistJobsNow()
    }
    return () => {
      jobsRegistry.onChange = undefined
    }
  })

  // Top bar background-tasks entry: list / manual stop / output snapshot (peek does not consume the model cursor)
  handle('harness-jobs-list', (topicId: number) => jobsRegistry.list(topicId))
  handle('harness-job-kill', (topicId: number, jobId: string) => {
    const result = jobsRegistry.kill(jobId, topicId)
    // undefined is ambiguous after IPC structured cloning, so normalize to null (the renderer checks for null)
    return { outcome: result.outcome, job: result.job ?? null }
  })
  handle('harness-job-output-peek', (topicId: number, jobId: string) =>
    jobsRegistry.peek(jobId, topicId)
  )
}
