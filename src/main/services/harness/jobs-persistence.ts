/**
 * Disk persistence for the background-job registry (main process side).
 *
 * Why: the registry is a process-level Map. After a crash / forced kill, the processes it started
 * (dev servers, watchers, long builds) keep running on the OS, but the registry is empty — the top
 * bar shows nothing, `job_list` is empty and the model's `exec-N` handle reports not-found. The user
 * has to find and kill the process by hand.
 *
 * Scope: a small snapshot of **running** jobs is written on every job change. On the next start the
 * entries are re-registered as killed with an explicit "may still be alive" detail, so at least the
 * user/model can see them and clean up. The app never kills PIDs found in this file: after a crash a
 * PID may have been reused by an unrelated process.
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import logger from 'electron-log'
import { jobsRegistry } from '../../runtime/harness/jobs'
import { getAgentToolTexts } from '../../i18n/tool-results-agent'
import { parseJobsFile, serializeJobsFile } from './jobs-persistence-core'

export const JOBS_STORAGE_FILE = 'harness-jobs.json'

export function jobsStoragePath(): string {
  return join(app.getPath('userData'), JOBS_STORAGE_FILE)
}

let lastPersistError: string | null = null

/** Persist the currently running jobs (atomic tmp+rename). Never throws. */
export function persistJobsNow(): void {
  try {
    const text = serializeJobsFile(jobsRegistry.snapshotRunning())
    const file = jobsStoragePath()
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.tmp`
    writeFileSync(temporary, text, 'utf8')
    renameSync(temporary, file)
    lastPersistError = null
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message !== lastPersistError) {
      lastPersistError = message
      logger.warn('[Jobs] Failed to persist the background-job registry:', err)
    }
  }
}

/**
 * Restore jobs that were running when the previous process died, as terminal "killed" entries with
 * an explanatory detail. The snapshot is deleted afterwards so an old crash cannot resurrect twice.
 */
export function restorePersistedJobs(): number {
  const file = jobsStoragePath()
  if (!existsSync(file)) return 0
  try {
    const entries = parseJobsFile(readFileSync(file, 'utf8'))
    const restored = entries.length
      ? jobsRegistry.restoreOrphans(entries, getAgentToolTexts().jobs.restoredOrphan)
      : 0
    try {
      unlinkSync(file)
    } catch {
      // A read-only file is harmless; duplicate restore attempts are guarded by job id.
    }
    if (restored > 0) {
      logger.warn(`[Jobs] Restored ${restored} job(s) left running by the previous process`)
    }
    return restored
  } catch (err) {
    try {
      renameSync(file, `${file}.corrupt-${Date.now()}`)
    } catch {
      // ignore
    }
    logger.warn('[Jobs] Failed to restore the persisted background-job registry:', err)
    return 0
  }
}

/** Remove the snapshot (normal quit / account switch has already terminated every job). */
export function clearPersistedJobs(): void {
  try {
    const file = jobsStoragePath()
    if (existsSync(file)) unlinkSync(file)
  } catch (err) {
    logger.warn('[Jobs] Failed to clear the persisted background-job registry:', err)
  }
}
