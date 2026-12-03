/**
 * Read-only snapshot of the sync state for the UI.
 *
 * It aggregates what the outbox already knows (per-state counts, stalled changes) with the account
 * cursor and device sequence, so the data-platform page can show "what is waiting, what is stuck"
 * without querying tables itself.
 */
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'
import type { ChangeLogDb } from './change-log.ts'
import {
  countStalledChanges,
  countStalledTooLargeChanges,
  outboxSummary,
  readSyncState
} from './change-log.ts'

export interface SyncStatusSnapshot {
  cursor: number
  deviceSeq: number
  pending: number
  inflight: number
  acked: number
  stalled: number
  /** Subset of `stalled`: pending changes whose payload can never fit the account's wire cap. */
  stalledTooLarge: number
  /** Per-dataset counts, only for datasets that have any row. */
  datasets: Array<{ dataset: string; pending: number; inflight: number; acked: number }>
}

export async function getSyncStatus(
  db: ChangeLogDb,
  stateId: string,
  datasets: readonly DatasetId[],
  maxAttempts: number
): Promise<SyncStatusSnapshot> {
  const state = await readSyncState(db, stateId)
  const summary = await outboxSummary(db)
  const stalled = await countStalledChanges(db, { datasets, maxAttempts })
  const stalledTooLarge = await countStalledTooLargeChanges(db, { datasets, maxAttempts })
  const totals = summary.reduce(
    (acc, row) => {
      acc.pending += row.pending
      acc.inflight += row.inflight
      acc.acked += row.acked
      return acc
    },
    { pending: 0, inflight: 0, acked: 0 }
  )
  return {
    cursor: state?.cursor ?? 0,
    deviceSeq: state?.deviceSeq ?? 0,
    pending: totals.pending,
    inflight: totals.inflight,
    acked: totals.acked,
    stalled,
    stalledTooLarge,
    datasets: summary.map((row) => ({
      dataset: row.dataset,
      pending: row.pending,
      inflight: row.inflight,
      acked: row.acked
    }))
  }
}
