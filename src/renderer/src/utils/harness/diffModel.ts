/**
 * Pure decision logic of the file diff panel (`components/harness/FileDiffView.tsx`).
 *
 * Why it was extracted: the panel used to derive **everything** — which change is shown, whether it
 * is the live review, whether the snapshot can render a diff, which side the editor shows, whether
 * it is editable, whether the live document still matches disk — inline from React state and
 * props. Those are pure functions of (history, pending list, change id, loaded content, editor
 * value), and tests could not reach them without rendering the whole component and its CodeMirror
 * merge view. They now live here and are verified by `tests/diff-model.test.mts`.
 *
 * The component keeps what is genuinely stateful: fetching history/content, the accepted-original
 * cache (module-level, survives remounts), decision counters and the toolbar layout. It derives an
 * `acceptedOriginal` value from the cache and passes it in; this module only decides how it is
 * used, so the two cannot drift.
 */

import type { FileChangeView } from '../../types/harness/file-change'

/** Snapshot sides of one change record (`null` = that side does not exist for this change kind) */
export interface DiffSnapshot {
  before: string | null
  after: string | null
}

/**
 * Loaded snapshot state of the selected change.
 *
 * The component only needs to know whether the diff can be rendered; the failure reason is a
 * presentation concern (banners) and stays in the component. A snapshot belonging to another
 * change id must be filtered out by the caller — this type carries no id on purpose, so a stale
 * snapshot can never be read as the current change's content.
 */
export type DiffContentState =
  | { status: 'ready'; before: string | null; after: string | null }
  | { status: 'loading' | 'unavailable' }
  | null

/**
 * Which change the panel renders.
 *
 * Order: the explicitly selected change id when it is in the loaded history, else the newest
 * pending change (the live review), else the newest history entry (a stale tab keeps showing the
 * latest known revision). `null` while the history is still loading or empty.
 */
export function resolveSelectedChange(input: {
  history: FileChangeView[]
  pending: FileChangeView[]
  changeId: number | null
  historyLoading: boolean
}): FileChangeView | null {
  const { history, pending, changeId, historyLoading } = input
  if (historyLoading) return null
  if (changeId !== null) {
    const explicit = history.find((item) => item.id === changeId)
    if (explicit) return explicit
  }
  // Prefer the pending list (the authoritative ascending list) over the history page
  const pendingSource =
    pending.length > 0 ? pending : history.filter((item) => item.status === 'pending')
  if (pendingSource.length > 0) {
    return pendingSource.reduce((newest, item) => (item.id > newest.id ? item : newest))
  }
  return history.length > 0 ? history[0] : null
}

/** Newest pending id (the live review target); falls back to pending rows of the history page */
export function computeNewestPendingId(
  pending: FileChangeView[],
  history: FileChangeView[]
): number | null {
  const list = pending.length > 0 ? pending : history.filter((item) => item.status === 'pending')
  return list.reduce<number | null>(
    (newest, item) => (newest === null || item.id > newest ? item.id : newest),
    null
  )
}

/** How the selected change is rendered and what the editor may do with it */
export interface ResolvedDiffSides {
  /** The newest pending change of the file: editable, diffed against the live tab document */
  isLive: boolean
  /** Whole-file addition (A side is empty by definition) */
  isCreate: boolean
  /** Whole-file deletion (B side is empty by definition) */
  isDelete: boolean
  /** Snapshot is present for the change kind (modify: both sides, create: after, delete: before) */
  contentUsable: boolean
  /** A side of the merge view; `''` for creates */
  baseBefore: string
  /** B side of the merge view / disk baseline; `''` for deletes */
  afterSide: string
  /**
   * The merge view's original (A side): the cached accepted original for a live change, else
   * `baseBefore`; `null` = the diff cannot be rendered at all.
   */
  mergeOriginal: string | null
  /** Document text the editor should show (live: tab content, historical: after image) */
  editorValue: string
  canEdit: boolean
  /** The live document still equals the model-written after image on disk */
  docMatchesDisk: boolean
}

/**
 * Derive the rendered sides and editability of one selected change.
 *
 * `acceptedOriginal` is the cached merge-view original after the user accepted hunks (a live
 * review feature). It must already be validated by the caller against the current `baseBefore`:
 * a cached original from a different base would silently resurrect content the snapshot no longer
 * describes, so the caller passes `null` when it does not match.
 *
 * Returns `null` when no change is selected (the panel shows an empty state).
 */
export function resolveDiffSides(input: {
  selected: FileChangeView | null
  pending: FileChangeView[]
  history: FileChangeView[]
  content: DiffContentState
  value: string
  acceptedOriginal: string | null
}): ResolvedDiffSides | null {
  const { selected, pending, history, content, value, acceptedOriginal } = input
  if (!selected) return null

  const newestPendingId = computeNewestPendingId(pending, history)
  const isLive = selected.status === 'pending' && selected.id === newestPendingId
  const isCreate = selected.kind === 'create'
  const isDelete = selected.kind === 'delete'

  const ready = content && content.status === 'ready' ? content : null
  /**
   * Whether the loaded snapshot can render a diff: modify needs both sides, create needs the after
   * image (A is empty by definition), delete needs the before image (B is empty). A record whose
   * snapshot was pruned reports an explicit "unavailable" state instead of a fake whole-file diff
   * (audit B06/B13).
   */
  const contentUsable =
    ready !== null &&
    (isDelete
      ? ready.before !== null
      : isCreate
        ? ready.after !== null
        : ready.before !== null && ready.after !== null)

  /** A side of the merge view: creates compare against an empty document */
  const baseBefore = isCreate ? '' : (ready?.before ?? '')
  /** B side of a historical diff / disk baseline of a live one: deletes compare against empty */
  const afterSide = isDelete ? '' : (ready?.after ?? '')

  /**
   * The merge view's original (A side), rebuilt from the cached accepted original so accepted
   * hunks survive edit <-> diff toggling. A pending create is fully described by its live
   * document (A = ''), which keeps the diff visible even when the after snapshot is unavailable.
   */
  const mergeOriginal = contentUsable
    ? isLive
      ? (acceptedOriginal ?? baseBefore)
      : baseBefore
    : isCreate && isLive
      ? ''
      : null

  const canEdit = isLive && !isDelete && mergeOriginal !== null
  /** Live review document: the tab content. Historical: the record's after image (read-only). */
  const editorValue = isLive ? (isDelete ? '' : value) : ready ? afterSide : ''
  /** True when the live document still equals the model-written content on disk */
  const docMatchesDisk = isLive && !isDelete && contentUsable && value === (ready?.after ?? '')

  return {
    isLive,
    isCreate,
    isDelete,
    contentUsable,
    baseBefore,
    afterSide,
    mergeOriginal,
    editorValue,
    canEdit,
    docMatchesDisk
  }
}
