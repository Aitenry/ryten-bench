import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { harnessApi } from '../../api/harness'
import { useLockScreenState } from '@renderer/components/system/lock-screen-state'
import type {
  ApplyReviewResult,
  FileChangeView,
  KeepChangesResult,
  RevertChangeResult
} from '../../types/harness/file-change'
import { useMessage } from '../useMessage'
import { useTranslation } from '@renderer/i18n'
import { isReviewPathInside, normalizeReviewPathKey } from '../../utils/harness/reviewPath'

/**
 * Page-level state of the workspace change-review flow (pending list + review actions).
 *
 * Why this lives outside `WorkspacePanel` (audit X06/R01): the pending-review list used to be
 * owned by the panel, which only mounts while the right-hand column is open. The chat's segment
 * badge then had no counts once the panel was closed, and every keep/revert/apply ran through the
 * panel's private state, so the two surfaces could disagree. There is exactly **one**
 * subscription and one list now; the panel, the explorer, the chat badge and the diff view are
 * all readers of this hook.
 *
 * Event semantics:
 * - `workspace-change-recorded` / `workspace-changes-updated` are treated as **invalidation
 *   signals**, never appended to the list: the main process's `pendingChanges()` is the source of
 *   truth (a live event may carry a non-reviewable/snapshot-less record that the DB list filters
 *   out — the phantom-badge bug B07).
 * - Events are filtered by workspace: scheduled/background turns can run with another workspace
 *   context (R04) and must not light up badges here. The pending list itself is already scoped by
 *   the main process.
 * - Refreshes are debounced (~120ms; a burst of writes triggers one IPC round trip) and merged by
 *   a generation counter so a slow response can never overwrite a newer one (R01).
 * - `pendingChanges()` is a typed result: `{ok:false}` keeps the previous list and records the
 *   error instead of silently clearing every badge (R06).
 */

/** Debounce for event-triggered refreshes: model turns write files in bursts */
const REFRESH_DEBOUNCE_MS = 120

/**
 * Normalize a path for comparison.
 *
 * Separators are unified and the comparison is case-insensitive on Windows (the same file can be
 * reported with different casing by the model, the explorer and the watcher). The original path
 * is never rewritten for display or IPC — only for lookups.
 *
 * The implementation lives in `utils/harness/reviewPath` (shared with the page's review-path
 * resolution); this wrapper only supplies the runtime platform so existing imports keep working.
 */
export function normalizeWorkspacePathKey(filePath: string): string {
  return normalizeReviewPathKey(filePath, window.api.platform)
}

/** Whether `filePath` is the workspace root or inside it (normalized comparison) */
export function isPathInsideWorkspaceKey(workspacePath: string, filePath: string): boolean {
  return isReviewPathInside(workspacePath, filePath, window.api.platform)
}

/** Event payload distilled into a reactive value (the panel watches `nonce` to react once per event) */
export interface WorkspaceChangesLastUpdate {
  /** Monotonic counter: the same payload can arrive twice, the panel must react only once per event */
  nonce: number
  /** Affected change ids */
  ids: number[]
  /** New status (`kept` / `reverted` / ...); absent for "recorded" events */
  status?: string
  /** File the event is about (absent for workspace-wide keeps) */
  path?: string
  /** Extra reason, e.g. a snapshot was evicted by the storage cleanup */
  reason?: 'snapshot-pruned'
}

/** Everything the review surfaces need, returned by `useWorkspaceChanges` (single page-level source) */
export interface WorkspaceChangesApi {
  /** Pending-review changes of the current workspace (ascending: oldest first) */
  pending: FileChangeView[]
  /** Pending changes grouped by absolute path (ascending per file) */
  pendingByPath: Map<string, FileChangeView[]>
  /** Explorer/tab badge: path → number of pending changes (only files that still have some) */
  pendingCountByPath: Map<string, number>
  /** Total number of pending change records */
  pendingTotal: number
  /** Number of files with pending changes */
  pendingFiles: number
  /** Last refresh error (`null` when the list is trustworthy) */
  error: string | null
  /** Last event received for this workspace; drives open-tab updates without appending to the list */
  lastUpdate: WorkspaceChangesLastUpdate | null
  /** Re-fetch the pending list (debounced callers use the internal scheduler; this is the immediate one) */
  refresh: () => Promise<void>
  /** Keep (clear the pending-review flag); returns the typed main-process result */
  keep: (ids: number[]) => Promise<KeepChangesResult>
  /** Revert to before a change (`force` overwrites content modified after the record) */
  revert: (id: number, force?: boolean) => Promise<RevertChangeResult>
  /** Persist the diff review result and keep only the reviewed change ids */
  applyReview: (
    filePath: string,
    content: string,
    changeIds: number[]
  ) => Promise<ApplyReviewResult>
}

/**
 * Pending changes of one workspace + the review actions.
 *
 * @param workspacePath Absolute workspace root (`''` while it is still loading / not configured).
 *   Subscriptions are (re)created on change; the list is cleared and refetched for the new root
 *   so badges never show the previous workspace's files.
 */
export function useWorkspaceChanges(workspacePath: string): WorkspaceChangesApi {
  const { t } = useTranslation()
  const { viewMessage } = useMessage()
  const [pending, setPending] = useState<FileChangeView[]>([])
  const [error, setError] = useState<string | null>(null)
  const [lastUpdate, setLastUpdate] = useState<WorkspaceChangesLastUpdate | null>(null)

  /** Generation of the newest refresh request: older responses are dropped (R01 race) */
  const generationRef = useRef(0)
  /** Pending debounce timer for event-triggered refreshes */
  const debounceRef = useRef<number | null>(null)
  /** Monotonic event nonce (the panel reacts to a change of this value, not to the payload object) */
  const nonceRef = useRef(0)
  /**
   * While the app is locked the database is deliberately closed (the profile is sealed), so polling
   * it only produces failures. The list is left as-is and refreshed once the screen is released;
   * the main-process handler also answers an empty list instead of logging an error meanwhile.
   */
  const lockScreenLocked = useLockScreenState().locked
  const lockScreenLockedRef = useRef(lockScreenLocked)
  lockScreenLockedRef.current = lockScreenLocked

  const grouped = useMemo(() => {
    const byPath = new Map<string, FileChangeView[]>()
    for (const change of pending) {
      const list = byPath.get(change.path)
      if (list) list.push(change)
      else byPath.set(change.path, [change])
    }
    const countByPath = new Map<string, number>()
    for (const [path, list] of byPath) {
      const count = list.filter((change) => change.status === 'pending').length
      if (count > 0) countByPath.set(path, count)
    }
    return { byPath, countByPath }
  }, [pending])

  const pendingTotal = useMemo(
    () => pending.filter((change) => change.status === 'pending').length,
    [pending]
  )

  /**
   * Fetch the pending list and replace the state atomically.
   *
   * On a typed failure the **previous list is kept** on purpose: a transient DB/IPC error must not
   * silently erase every badge (R06).
   */
  const refresh = useCallback(async (): Promise<void> => {
    // Locked: the profile is sealed and the database is closed. Do not poll it (the next refresh
    // after the unlock repopulates the list).
    if (lockScreenLockedRef.current) return
    const generation = ++generationRef.current
    if (!workspacePath) {
      if (generation === generationRef.current) {
        setPending([])
        setError(null)
      }
      return
    }
    try {
      const result = await harnessApi.workspace.pendingChanges()
      if (generation !== generationRef.current) return
      if (result.ok) {
        setPending(result.changes)
        setError(null)
      } else {
        setError(result.message ?? 'Failed to load pending file changes')
      }
    } catch (err) {
      if (generation !== generationRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [workspacePath])

  /** Debounced refresh for event bursts */
  const scheduleRefresh = useCallback((): void => {
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current)
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null
      void refresh()
    }, REFRESH_DEBOUNCE_MS)
  }, [refresh])

  // Workspace switch / first mount: never show the previous workspace's list while the fetch runs
  useEffect(() => {
    setPending([])
    setLastUpdate(null)
    setError(null)
    void refresh()
  }, [refresh])

  // The screen was released (vault unlock reopened the database): refetch the pending list that was
  // intentionally left untouched while locked.
  const wasLockedRef = useRef(lockScreenLocked)
  useEffect(() => {
    const wasLocked = wasLockedRef.current
    wasLockedRef.current = lockScreenLocked
    if (wasLocked && !lockScreenLocked) void refresh()
  }, [lockScreenLocked, refresh])

  // Main-process events: recorded changes / review status updates
  useEffect(() => {
    if (!workspacePath) return
    const offRecorded = harnessApi.workspace.onChangeRecorded((change) => {
      // Another workspace (scheduled/background turn) must not pollute this UI (R04)
      if (!isPathInsideWorkspaceKey(workspacePath, change.path)) return
      nonceRef.current += 1
      setLastUpdate({
        nonce: nonceRef.current,
        ids: [change.id],
        status: change.status,
        path: change.path
      })
      scheduleRefresh()
    })
    const offUpdated = harnessApi.workspace.onChangesUpdated((data) => {
      // Workspace-wide updates carry no path; when a path is present it must belong to this root
      if (data.path && !isPathInsideWorkspaceKey(workspacePath, data.path)) return
      // Storage cleanup removed snapshots: say so once instead of letting a diff silently vanish
      if (data.reason === 'snapshot-pruned') {
        viewMessage(
          'workspace-changes-pruned',
          'warning',
          t('harness.fileDiff.snapshotMissing')
        )
      }
      nonceRef.current += 1
      setLastUpdate({
        nonce: nonceRef.current,
        ids: Array.isArray(data.ids) ? data.ids : [],
        status: data.status,
        path: data.path,
        reason: data.reason
      })
      scheduleRefresh()
    })
    return () => {
      offRecorded()
      offUpdated()
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    }
  }, [workspacePath, scheduleRefresh, t, viewMessage])

  // Coming back to the app after a background turn: the window may have missed events
  useEffect(() => {
    if (!workspacePath) return
    const onFocus = (): void => scheduleRefresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [workspacePath, scheduleRefresh])

  /** Pending changes of one file (normalized lookup; `[]` when the file has none) */
  const pendingForPath = useCallback(
    (filePath: string): FileChangeView[] => {
      const direct = grouped.byPath.get(filePath)
      if (direct) return direct
      const key = normalizeWorkspacePathKey(filePath)
      for (const [path, list] of grouped.byPath) {
        if (normalizeWorkspacePathKey(path) === key) return list
      }
      return []
    },
    [grouped]
  )

  const keep = useCallback(
    async (ids: number[]): Promise<KeepChangesResult> => {
      const targets = ids.filter((id) => Number.isFinite(id))
      if (targets.length === 0) return { ok: true, count: 0 }
      try {
        const result = await harnessApi.workspace.keepChanges(targets)
        await refresh()
        if (result.ok) {
          viewMessage(
            'workspace-keep-changes',
            'success',
            t('harness.fileDiff.kept', { count: result.count })
          )
        }
        return result
      } catch (err) {
        await refresh()
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
    },
    [refresh, t, viewMessage]
  )

  const revert = useCallback(
    async (id: number, force = false): Promise<RevertChangeResult> => {
      try {
        const result = await harnessApi.workspace.revertChange(
          id,
          force ? { force: true } : undefined
        )
        await refresh()
        if (result.ok) {
          viewMessage('workspace-revert-change', 'success', t('harness.fileDiff.reverted'))
        }
        return result
      } catch (err) {
        await refresh()
        return {
          ok: false,
          code: 'write-failed',
          message: err instanceof Error ? err.message : String(err)
        }
      }
    },
    [refresh, t, viewMessage]
  )

  const applyReview = useCallback(
    async (
      filePath: string,
      content: string,
      changeIds: number[]
    ): Promise<ApplyReviewResult> => {
      // How many pending records this file had before the review: used for the "partial review"
      // warning (the diff view only keeps the change ids it actually displayed).
      const before = pendingForPath(filePath).length
      try {
        const result = await harnessApi.workspace.applyReview({ filePath, content, changeIds })
        await refresh()
        if (result.ok) {
          const reviewedCount = Array.isArray(changeIds) ? changeIds.length : 0
          if (reviewedCount > 0 && reviewedCount < before) {
            viewMessage(
              'workspace-apply-review',
              'warning',
              t('harness.fileDiff.reviewedPartial', { count: before - reviewedCount })
            )
          } else if (reviewedCount > 0) {
            viewMessage(
              'workspace-apply-review',
              'success',
              t('harness.fileDiff.kept', { count: reviewedCount })
            )
          }
        }
        return result
      } catch (err) {
        await refresh()
        return {
          ok: false,
          code: 'write-failed',
          message: err instanceof Error ? err.message : String(err)
        }
      }
    },
    [pendingForPath, refresh, t, viewMessage]
  )

  return {
    pending,
    pendingByPath: grouped.byPath,
    pendingCountByPath: grouped.countByPath,
    pendingTotal,
    pendingFiles: grouped.countByPath.size,
    error,
    lastUpdate,
    refresh,
    keep,
    revert,
    applyReview
  }
}
