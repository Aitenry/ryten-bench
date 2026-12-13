/**
 * Pure format for the background-job snapshot (no Electron / filesystem).
 *
 * See `jobs-persistence.ts` for the reason this file exists: a crash left dev servers running with
 * no registry entry, so the next start could not even tell the user they were still there.
 */
import type { JobSnapshot } from '../../runtime/harness/jobs'

export const JOBS_FILE_VERSION = 1

export interface PersistedJobEntry extends JobSnapshot {
  topicId: number
}

export interface PersistedJobsFile {
  version: typeof JOBS_FILE_VERSION
  savedAt: number
  jobs: PersistedJobEntry[]
}

function isEntry(value: unknown): value is PersistedJobEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<PersistedJobEntry>
  if (typeof entry.id !== 'string' || !entry.id) return false
  if (!Number.isInteger(entry.topicId) || (entry.topicId as number) <= 0) return false
  if (typeof entry.kind !== 'string' || typeof entry.label !== 'string') return false
  if (typeof entry.startedAt !== 'number' || !Number.isFinite(entry.startedAt)) return false
  if (!['running', 'stopping', 'completed', 'killed', 'failed'].includes(String(entry.status))) {
    return false
  }
  return true
}

export function serializeJobsFile(
  jobs: readonly PersistedJobEntry[],
  savedAt: number = Date.now()
): string {
  const file: PersistedJobsFile = {
    version: JOBS_FILE_VERSION,
    savedAt,
    jobs: jobs.filter(isEntry).map((job) => ({
      id: job.id,
      kind: job.kind,
      label: job.label,
      status: job.status,
      detail: job.detail,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      topicId: job.topicId
    }))
  }
  return JSON.stringify(file)
}

export function parseJobsFile(raw: string): PersistedJobEntry[] {
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedJobsFile> | null
    if (!parsed || parsed.version !== JOBS_FILE_VERSION || !Array.isArray(parsed.jobs)) return []
    return parsed.jobs.filter(isEntry)
  } catch {
    return []
  }
}
