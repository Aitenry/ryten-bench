import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, Dropdown, Modal, Tooltip, theme as antdTheme } from '@renderer/ui'
import dayjs from 'dayjs'
import {
  RiAlertLine,
  RiArrowDownLine,
  RiArrowGoBackLine,
  RiArrowUpLine,
  RiCheckLine,
  RiCloseLine,
  RiDeleteBinLine,
  RiHistoryLine,
  RiMoreLine,
  RiRefreshLine
} from '@remixicon/react'
import { Prec, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap, type ViewUpdate } from '@codemirror/view'
import {
  acceptChunk,
  getChunks,
  getOriginalDoc,
  goToNextChunk,
  goToPreviousChunk,
  rejectChunk,
  unifiedMergeView
} from '@codemirror/merge'
import CodeEditor, { type EditorCaret } from './CodeEditor'
import { chunkActionGutter } from '../../utils/harness/cmChunkActions'
import { computeMergeStats, type MergeStats } from '../../utils/harness/mergeStats'
import type { EditorPaletteInput } from '../../utils/harness/cmTheme'
import {
  resolveDiffSides,
  resolveSelectedChange,
  type DiffContentState
} from '../../utils/harness/diffModel'
import {
  DIFF_TEXT_SEGMENTS,
  DIFF_TOOLBAR_PADDING,
  computeDiffToolbarLayout,
  diffToolbarLayoutsEqual,
  type DiffTextSegmentKey,
  type DiffToolbarLayout
} from '../../utils/harness/diffToolbarLayout'
import type { FileChangeView } from '../../types/harness/file-change'
import { useTranslation } from '@renderer/i18n'
import { harnessApi } from '../../api/harness'

/* ──────────────────────────────────────────────────────────────────────────
 * Frozen contract with FileEditor (do not change without updating the caller)
 * ────────────────────────────────────────────────────────────────────────── */

interface FileDiffViewProps {
  filePath: string
  /** Preferred change id from tab state; null = newest pending change, else newest history entry */
  changeId: number | null
  /** Pending changes for this file, ascending by id (empty allowed) */
  pending: FileChangeView[]
  /** Current document of the live diff editor (= tab content) for the newest pending change */
  value: string
  isDarkMode: boolean
  palette: EditorPaletteInput
  colorText: string
  colorTextSecondary: string
  colorTextTertiary: string
  colorBorderSecondary: string
  isDirty: boolean
  wrap: boolean
  onChange: (value: string) => void
  /** Persist the review result; changeIds = the pending ids this panel actually displayed */
  onApplyReview: (content: string, changeIds: number[]) => void
  onKeep: (ids: number[]) => void
  /** force=true means the user confirmed overwriting content changed after the record */
  onRevert: (id: number, force?: boolean) => void
  onSelectChange: (id: number) => void
  onCaret?: (caret: EditorCaret) => void
}

/* ──────────────────────────────────────────────────────────────────────────
 * Module-level decision cache
 *
 * Accepting a hunk is an **effects-only** transaction inside the merge view: it rewrites the
 * library's internal "original" document and never touches the file document, so a remount
 * (switching edit <-> diff or a language/tab rebuild) would otherwise resurrect every accepted
 * hunk (audit B10). The merge view is rebuilt from `original`, so the accepted original is kept
 * here, keyed by file + change id, and re-applied whenever the view mounts again.
 *
 * The cache is pruned whenever the change is no longer pending: it only ever serves live review.
 * ────────────────────────────────────────────────────────────────────────── */

interface AcceptedOriginal {
  /** Pre-change content of the record the cached original belongs to (validity check) */
  base: string
  /** Merge-view original document after the accepted hunks were folded into it */
  original: string
  /** How many hunks the user accepted in that session (survives the remount for the counter) */
  accepted: number
}

const acceptedOriginalCache = new Map<string, AcceptedOriginal>()

function decisionCacheKey(filePath: string, changeId: number): string {
  return `${filePath}\u0000${changeId}`
}

/** Drop cached decisions for changes of this file that are no longer pending */
function pruneDecisionCache(filePath: string, changes: FileChangeView[]): void {
  const prefix = `${filePath}\u0000`
  const pendingIds = new Set(
    changes.filter((change) => change.status === 'pending').map((change) => change.id)
  )
  for (const key of [...acceptedOriginalCache.keys()]) {
    if (!key.startsWith(prefix)) continue
    const id = Number(key.slice(prefix.length))
    if (!Number.isInteger(id) || !pendingIds.has(id)) acceptedOriginalCache.delete(key)
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * Small pure helpers
 * ────────────────────────────────────────────────────────────────────────── */

type UnavailableReason = 'record-missing' | 'snapshot-missing' | 'snapshot-corrupt' | 'error'

type ContentState =
  | { status: 'loading'; changeId: number }
  | { status: 'unavailable'; changeId: number; reason: UnavailableReason }
  | { status: 'ready'; changeId: number; before: string | null; after: string | null }

/** Total hunk count + the hunk the caret currently sits in (null = caret outside every hunk) */
function readChunkState(state: EditorState): { count: number; index: number | null } {
  const result = getChunks(state)
  const count = result?.chunks.length ?? 0
  if (!result || result.chunks.length === 0) return { count: 0, index: null }
  const head = state.selection.main.head
  const index = result.chunks.findIndex((chunk) => chunk.fromB <= head && chunk.endB >= head)
  return { count, index: index < 0 ? null : index + 1 }
}

/**
 * Read the merge view's internal original document.
 *
 * Returns null when the merge view is not mounted: `getOriginalDoc` throws for states without the
 * original-document field, and the panel also mounts editors without a merge view (empty history).
 */
function readOriginalDoc(state: EditorState): string | null {
  try {
    return getOriginalDoc(state).toString()
  } catch {
    return null
  }
}

/** Localized dayjs format; the year is only shown for entries from another year */
function formatChangeTime(iso: string | null): string {
  if (!iso) return ''
  const time = dayjs(iso)
  if (!time.isValid()) return ''
  return time.format(time.year() === dayjs().year() ? 'MM-DD HH:mm' : 'YYYY-MM-DD HH:mm')
}

/** Labels for change source / review status (switch keeps the i18n literal-union typing intact) */
function useChangeLabels(): {
  sourceLabel: (source: FileChangeView['source']) => string
  statusLabel: (status: FileChangeView['status']) => string
} {
  const { t } = useTranslation()
  const sourceLabel = (source: FileChangeView['source']): string => {
    switch (source) {
      case 'write_file':
        return t('harness.fileDiff.sourceWrite')
      case 'edit_file':
        return t('harness.fileDiff.sourceEdit')
      case 'execute':
        return t('harness.fileDiff.sourceExecute')
      case 'external':
        return t('harness.fileDiff.sourceExternal')
      default:
        return t('harness.fileDiff.sourceReview')
    }
  }
  const statusLabel = (status: FileChangeView['status']): string => {
    switch (status) {
      case 'pending':
        return t('harness.fileDiff.statusPending')
      case 'kept':
        return t('harness.fileDiff.statusKept')
      case 'reverted':
        return t('harness.fileDiff.statusReverted')
      default:
        return t('harness.fileDiff.statusObsolete')
    }
  }
  return { sourceLabel, statusLabel }
}

/* ──────────────────────────────────────────────────────────────────────────
 * Toolbar button (icon-only; text lives in the tooltip/aria-label)
 * ────────────────────────────────────────────────────────────────────────── */

interface DiffButtonColors {
  text: string
  secondary: string
  border: string
  successBg: string
  successText: string
  success: string
  errorBg: string
  errorText: string
  error: string
}

interface DiffToolbarButtonProps {
  title: string
  icon: React.ReactNode
  onClick?: () => void
  disabled?: boolean
  /** Semantic tone (accept = green, reject = red) */
  tone?: 'default' | 'accept' | 'reject'
  colors: DiffButtonColors
  testId: string
}

const DiffToolbarButton: React.FC<DiffToolbarButtonProps> = ({
  title,
  icon,
  onClick,
  disabled,
  tone = 'default',
  colors,
  testId
}) => {
  const toneStyle: React.CSSProperties =
    tone === 'accept'
      ? {
          borderColor: 'transparent',
          background: colors.successBg,
          color: colors.successText
        }
      : tone === 'reject'
        ? {
            borderColor: 'transparent',
            background: colors.errorBg,
            color: colors.errorText
          }
        : {}
  const baseColor = toneStyle.color ?? colors.secondary
  return (
    /* The diff row sits right under the editor toolbar, so tooltips open downward */
    <Tooltip title={title} placement="bottom">
      {/* Disabled antd buttons never emit mouse events: the span keeps the tooltip reachable */}
      <span style={{ display: 'inline-flex' }}>
        <button
          type="button"
          data-diff-btn={testId}
          aria-label={title}
          disabled={disabled}
          onClick={onClick}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            width: 24,
            height: 22,
            padding: 0,
            borderRadius: 4,
            border: `1px solid ${colors.border}`,
            background: 'transparent',
            color: colors.secondary,
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.45 : 1,
            ...toneStyle
          }}
          onMouseEnter={(event) => {
            if (disabled) return
            event.currentTarget.style.borderColor = tone === 'default' ? colors.text : baseColor
          }}
          onMouseLeave={(event) => {
            event.currentTarget.style.borderColor =
              tone === 'default' ? colors.border : 'transparent'
            event.currentTarget.style.color = baseColor
          }}
        >
          {icon}
        </button>
      </span>
    </Tooltip>
  )
}

/* ──────────────────────────────────────────────────────────────────────────
 * Adaptive toolbar layout
 *
 * The fit algorithm and its width constants live in `utils/harness/diffToolbarLayout` so they can
 * be unit-tested without rendering the panel; this component only measures the DOM and applies the
 * returned layout. It yields in a fixed priority order: source -> stats -> unsaved -> decisions ->
 * accept/reject/reset/history into an overflow menu. The primary actions (prev / next / keep all /
 * revert all) are always rendered.
 * ────────────────────────────────────────────────────────────────────────── */

/** Initial layout before the first measurement */
const DEFAULT_TOOLBAR_LAYOUT: DiffToolbarLayout = { hidden: [], overflow: 'none' }

/* ──────────────────────────────────────────────────────────────────────────
 * Component
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * File diff view (review panel for model changes).
 *
 * Renders one recorded change as a unified merge view:
 * - **live review** (newest pending change): A = the pre-change snapshot, B = the live tab
 *   document; editable, per-hunk accept/reject, keep/revert-all, Ctrl+S writes the review result;
 * - **historical** (kept / reverted / obsolete / older pending): A = before, B = after from the
 *   record, read-only — it never diffs against the current disk, which used to show the cumulative
 *   diff against the wrong side (audit B09);
 * - **create**: A is empty, so the whole file is shown as added, and the record can be reverted
 *   (the backend deletes the file) — creates no longer open to a plain document (audit B01);
 * - **delete**: A = before, B is empty, with a "file deleted" banner and a Restore action.
 *
 * The panel loads everything it needs itself (`fileChanges` history + `changeContent` snapshot),
 * so it is driven only by the file path plus the preferred change id.
 *
 * Note on undo: `rejectChunk` changes the document (and is undoable with Ctrl+Z), while
 * `acceptChunk` only rewrites the merge view's internal original document and is **not** undoable
 * through the editor. That asymmetry comes from `@codemirror/merge` itself; the panel offers a
 * "reset decisions" action that reloads the change content, which resets both sides.
 */
const FileDiffView: React.FC<FileDiffViewProps> = ({
  filePath,
  changeId,
  pending,
  value,
  palette,
  colorText,
  colorTextSecondary,
  colorTextTertiary,
  colorBorderSecondary,
  isDirty,
  wrap,
  onChange,
  onApplyReview,
  onKeep,
  onRevert,
  onSelectChange,
  onCaret
}) => {
  const { t } = useTranslation()
  const { token } = antdTheme.useToken()
  const [modal, modalContextHolder] = Modal.useModal()
  const { sourceLabel, statusLabel } = useChangeLabels()
  /**
   * `isDarkMode` is part of the frozen props contract (FileEditor passes it); the editor chrome is
   * driven by `palette` (whose `dark` field carries the same value) and the panel chrome by antd
   * tokens, so the prop is intentionally not destructured — the interface keeps the contract.
   */

  /* ── Refs (latest values read by stable callbacks / CodeMirror extensions) ── */
  const viewRef = useRef<EditorView | null>(null)
  const selectedRef = useRef<FileChangeView | null>(null)
  const selectedCacheKeyRef = useRef<string | null>(null)
  const canEditRef = useRef(false)
  const isLiveRef = useRef(false)
  const isDeleteRef = useRef(false)
  const baseBeforeRef = useRef('')
  const afterContentRef = useRef<string | null>(null)
  const idsToReviewRef = useRef<number[]>([])
  const docMatchesDiskRef = useRef(false)
  const decisionsRef = useRef({ accepted: 0, rejected: 0 })
  const acceptRef = useRef<() => void>(() => {})
  const rejectRef = useRef<() => void>(() => {})
  const goPreviousRef = useRef<() => void>(() => {})
  const goNextRef = useRef<() => void>(() => {})

  /* ── History + content state ── */
  const [history, setHistory] = useState<FileChangeView[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyRevision, setHistoryRevision] = useState(0)
  const historyLoadedRef = useRef(false)
  const historyRequestRef = useRef(0)

  const [content, setContent] = useState<ContentState | null>(null)
  const [contentRevision, setContentRevision] = useState(0)
  const [stats, setStats] = useState<MergeStats>({ chunks: 0, added: 0, removed: 0, exact: true })
  const [chunkState, setChunkState] = useState<{ count: number; index: number | null }>({
    count: 0,
    index: null
  })
  const [decisions, setDecisions] = useState({ accepted: 0, rejected: 0 })
  const [historyOpen, setHistoryOpen] = useState(false)
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [layout, setLayout] = useState<DiffToolbarLayout>(DEFAULT_TOOLBAR_LAYOUT)

  /** Stable identity key of the pending list (avoids refetching on identical re-renders) */
  const pendingKey = pending.map((item) => `${item.id}:${item.status}`).join(',')

  const bumpHistory = useCallback(() => {
    setHistoryRevision((previous) => previous + 1)
  }, [])

  /** Load the per-file change history (newest first; typed error distinguishes failure from empty) */
  const refreshHistory = useCallback(() => {
    const requestId = historyRequestRef.current + 1
    historyRequestRef.current = requestId
    if (!historyLoadedRef.current) setHistoryLoading(true)
    harnessApi.workspace
      .fileChanges(filePath)
      .then((result) => {
        if (requestId !== historyRequestRef.current) return
        if (!result.ok) {
          setHistoryLoading(false)
          setHistoryError(result.message ?? 'error')
          return
        }
        historyLoadedRef.current = true
        setHistoryLoading(false)
        setHistoryError(null)
        setHistory(result.changes)
        pruneDecisionCache(filePath, result.changes)
      })
      .catch(() => {
        if (requestId !== historyRequestRef.current) return
        setHistoryLoading(false)
        setHistoryError('error')
      })
  }, [filePath])

  // The component instance is reused when the user switches tabs: drop the previous file's
  // history before loading the new file, otherwise a stale selection would be resolved against it.
  useEffect(() => {
    historyLoadedRef.current = false
    historyRequestRef.current += 1
    setHistory([])
    setHistoryLoading(true)
    setHistoryError(null)
    setContent(null)
  }, [filePath])

  // Refresh on mount, whenever the resolved selection may change, and after every review action
  useEffect(() => {
    refreshHistory()
  }, [refreshHistory, changeId, pendingKey, historyRevision])

  /* ── Resolve the change shown by the panel ── */
  const selected = useMemo<FileChangeView | null>(
    () => resolveSelectedChange({ history, pending, changeId, historyLoading }),
    [history, historyLoading, pending, changeId]
  )

  const selectedId = selected?.id ?? null

  /* ── Load the selected change's before/after snapshot ── */
  useEffect(() => {
    const change = selected
    if (!change) {
      setContent(null)
      return
    }
    const id = change.id
    let cancelled = false
    setContent({ status: 'loading', changeId: id })
    harnessApi.workspace
      .changeContent(id)
      .then((result) => {
        if (cancelled) return
        if (result.available) {
          setContent({ status: 'ready', changeId: id, before: result.before, after: result.after })
        } else {
          setContent({ status: 'unavailable', changeId: id, reason: result.reason })
        }
      })
      .catch(() => {
        if (!cancelled) setContent({ status: 'unavailable', changeId: id, reason: 'error' })
      })
    return () => {
      cancelled = true
    }
  }, [selected?.id, contentRevision])

  const contentForSelected =
    selected && content && content.changeId === selected.id ? content : null
  const selectedCacheKey = selected ? decisionCacheKey(filePath, selected.id) : null

  /**
   * Snapshot state as the pure model sees it (`utils/harness/diffModel`): the change id was
   * already filtered above, so the state can never be read as another change's content.
   */
  const contentState: DiffContentState = contentForSelected

  /**
   * Probe pass: resolve everything that does **not** depend on the accepted-original cache, so the
   * cache lookup below can validate against the real `baseBefore` (and mirror the old memo's
   * dependency list).
   */
  const baseResolved = resolveDiffSides({
    selected,
    pending,
    history,
    content: contentState,
    value,
    acceptedOriginal: null
  })

  /**
   * The merge view's original rebuilt from the cached accepted original, so accepted hunks survive
   * edit <-> diff toggling (the cache is written by the accept handler below).
   *
   * Memoized on the same primitives the old inline `mergeOriginal` memo depended on: accepting a
   * hunk writes the cache and must NOT change this value, otherwise the merge extension would be
   * rebuilt (reconfiguring the editor and dropping undo history — the exact remount problem the
   * cache exists to solve, audit B10). The value is re-read only when the merge view itself is
   * rebuilt: change switch, remount, or snapshot reload.
   *
   * A cached original from a different base no longer describes the current pre-change content and
   * is ignored (the util's `mergeOriginal` falls back to `baseBefore`).
   */
  const acceptedOriginal = useMemo<string | null>(() => {
    if (!baseResolved || !selectedCacheKey) return null
    const cached = acceptedOriginalCache.get(selectedCacheKey)
    if (!cached) return null
    return cached.base === baseResolved.baseBefore ? cached.original : null
    // Intentional: only the primitives that mean "the merge view would be rebuilt" are tracked
    // (same list as the pre-extraction `mergeOriginal` memo).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedCacheKey,
    selected?.status,
    selected?.kind,
    baseResolved?.contentUsable,
    baseResolved?.isLive,
    baseResolved?.isCreate,
    baseResolved?.baseBefore
  ])

  /** Which change is shown and how it is diffed/edited (pure decision logic, unit-tested) */
  const resolved =
    acceptedOriginal === null
      ? baseResolved
      : resolveDiffSides({
          selected,
          pending,
          history,
          content: contentState,
          value,
          acceptedOriginal
        })
  const isLive = resolved?.isLive ?? false
  const isCreate = resolved?.isCreate ?? false
  const isDelete = resolved?.isDelete ?? false
  const isHistorical = selected !== null && !isLive
  const contentUsable = resolved?.contentUsable ?? false
  const baseBefore = resolved?.baseBefore ?? ''
  const afterSide = resolved?.afterSide ?? ''
  /** The merge view's original (A side); null = the diff cannot be rendered */
  const mergeOriginal = resolved?.mergeOriginal ?? null
  const canEdit = resolved?.canEdit ?? false
  /** Live review document: the tab content. Historical: the record's after image (read-only). */
  const editorValue = resolved?.editorValue ?? ''
  /** True when the live document still equals the model-written content on disk */
  const docMatchesDisk = resolved?.docMatchesDisk ?? false

  /** Restore the accepted-hunk counter after a remount (it lives with the cached original) */
  useEffect(() => {
    if (!isLive || !contentUsable) {
      setDecisions((previous) =>
        previous.accepted === 0 && previous.rejected === 0 ? previous : { accepted: 0, rejected: 0 }
      )
      return
    }
    const cached = selectedCacheKey ? acceptedOriginalCache.get(selectedCacheKey) : undefined
    const next = cached ? { accepted: cached.accepted, rejected: 0 } : { accepted: 0, rejected: 0 }
    setDecisions((previous) =>
      previous.accepted === next.accepted && previous.rejected === next.rejected ? previous : next
    )
  }, [isLive, contentUsable, content, selectedCacheKey])

  const hasDecisions = decisions.accepted > 0 || decisions.rejected > 0

  const idsToReview = useMemo<number[]>(
    () => (pending.length > 0 ? pending.map((item) => item.id) : selected ? [selected.id] : []),
    [pending, selected]
  )
  const earliestPending = useMemo<FileChangeView | null>(() => {
    if (pending.length === 0) return null
    return pending.reduce((earliest, item) => (item.id < earliest.id ? item : earliest))
  }, [pending])
  const canRevertAll = earliestPending !== null && earliestPending.reviewable

  /* Keep refs in sync with this render's values (stable callbacks read them) */
  selectedRef.current = selected
  selectedCacheKeyRef.current = selectedCacheKey
  canEditRef.current = canEdit
  isLiveRef.current = isLive
  isDeleteRef.current = isDelete
  baseBeforeRef.current = baseBefore
  afterContentRef.current = contentUsable ? afterSide : null
  idsToReviewRef.current = idsToReview
  docMatchesDiskRef.current = docMatchesDisk
  decisionsRef.current = decisions

  /* ── Editor view helpers ── */
  const getView = useCallback((): EditorView | null => {
    const view = viewRef.current
    // A rebuilt/destroyed editor can leave a stale reference behind (audit U07); only trust live DOM
    return view && view.dom.isConnected ? view : null
  }, [])

  /** Stats: always computed from the editor's real state (the A side is read from the view) */
  const refreshStats = useCallback(() => {
    const view = viewRef.current
    const state = view && view.dom.isConnected ? view.state : null
    const change = selectedRef.current
    if (!change) return
    const next = computeMergeStats(state, change)
    setStats((previous) =>
      previous.chunks === next.chunks &&
      previous.added === next.added &&
      previous.removed === next.removed &&
      previous.exact === next.exact
        ? previous
        : next
    )
  }, [])

  const syncChunkState = useCallback((state: EditorState | null) => {
    const next = state ? readChunkState(state) : { count: 0, index: null }
    setChunkState((previous) =>
      previous.count === next.count && previous.index === next.index ? previous : next
    )
  }, [])

  const handleViewReady = useCallback(
    (view: EditorView) => {
      viewRef.current = view
      refreshStats()
      syncChunkState(view.state)
    },
    [refreshStats, syncChunkState]
  )

  /**
   * Every update refreshes the stats. Accepting a hunk is an effects-only transaction
   * (`docChanged`/`selectionSet` are false), so keying on those flags left the toolbar stale
   * (audit B10/S02); computing stats is cheap after the fixed mergeStats implementation.
   */
  const handleEditorUpdate = useCallback(
    (update: ViewUpdate) => {
      refreshStats()
      syncChunkState(update.state)
    },
    [refreshStats, syncChunkState]
  )

  /** Remember the accepted original so a remounted merge view can be rebuilt from it */
  const persistAcceptedOriginal = useCallback((view: EditorView) => {
    const key = selectedCacheKeyRef.current
    if (!key) return
    const original = readOriginalDoc(view.state)
    if (original === null) return
    acceptedOriginalCache.set(key, {
      base: baseBeforeRef.current,
      original,
      accepted: decisionsRef.current.accepted
    })
  }, [])

  /**
   * Accept/reject one hunk.
   *
   * `pos` is given by the gutter buttons (they act on the hunk they were measured for); the
   * toolbar and keyboard paths pass no position and only run when the caret is inside a hunk, so
   * the library's "chunk under the cursor" semantics cannot silently act on the wrong hunk
   * (audit U05).
   */
  const runAccept = useCallback(
    (pos?: number): boolean => {
      const view = getView()
      if (!view || !canEditRef.current) return false
      if (pos === undefined && readChunkState(view.state).index === null) {
        view.focus()
        return false
      }
      const accepted = acceptChunk(view, pos)
      if (accepted) {
        const next = {
          accepted: decisionsRef.current.accepted + 1,
          rejected: decisionsRef.current.rejected
        }
        decisionsRef.current = next
        setDecisions(next)
        persistAcceptedOriginal(view)
        refreshStats()
        syncChunkState(view.state)
      }
      view.focus()
      return accepted
    },
    [getView, persistAcceptedOriginal, refreshStats, syncChunkState]
  )

  const runReject = useCallback(
    (pos?: number): boolean => {
      const view = getView()
      if (!view || !canEditRef.current) return false
      if (pos === undefined && readChunkState(view.state).index === null) {
        view.focus()
        return false
      }
      const rejected = rejectChunk(view, pos)
      if (rejected) {
        const next = {
          accepted: decisionsRef.current.accepted,
          rejected: decisionsRef.current.rejected + 1
        }
        decisionsRef.current = next
        setDecisions(next)
        refreshStats()
        syncChunkState(view.state)
      }
      view.focus()
      return rejected
    },
    [getView, refreshStats, syncChunkState]
  )

  const runGoPrevious = useCallback(() => {
    const view = getView()
    if (!view) return
    goToPreviousChunk(view)
    view.focus()
  }, [getView])

  const runGoNext = useCallback(() => {
    const view = getView()
    if (!view) return
    goToNextChunk(view)
    view.focus()
  }, [getView])

  acceptRef.current = () => {
    runAccept()
  }
  rejectRef.current = () => {
    runReject()
  }
  goPreviousRef.current = runGoPrevious
  goNextRef.current = runGoNext

  /**
   * Keyboard shortcuts (CodeMirror keymap): Alt+Up/Down navigate hunks, Alt+Enter accepts,
   * Alt+Backspace rejects. Registered as an extension so they work while the editor has focus.
   *
   * `Prec.high` is required: the default keymap binds Alt+ArrowUp/Down to moveLineUp/Down and
   * Alt+Backspace (macOS) to deleteGroupBackward, and a later facet value alone would not win.
   */
  const reviewKeymap = useMemo(
    () =>
      Prec.high(
        keymap.of([
          {
            key: 'Alt-ArrowUp',
            preventDefault: true,
            run: () => {
              goPreviousRef.current()
              return true
            }
          },
          {
            key: 'Alt-ArrowDown',
            preventDefault: true,
            run: () => {
              goNextRef.current()
              return true
            }
          },
          {
            key: 'Alt-Enter',
            preventDefault: true,
            run: () => {
              acceptRef.current()
              return true
            }
          },
          {
            key: 'Alt-Backspace',
            preventDefault: true,
            run: () => {
              rejectRef.current()
              return true
            }
          }
        ])
      ),
    []
  )

  /* ── Reset decisions ── */
  const resetDecisions = useCallback(() => {
    const change = selectedRef.current
    if (!change) return
    const key = selectedCacheKeyRef.current
    if (key) acceptedOriginalCache.delete(key)
    decisionsRef.current = { accepted: 0, rejected: 0 }
    setDecisions({ accepted: 0, rejected: 0 })
    // Rejected hunks live in the document: restore the model-written content before reloading
    if (canEditRef.current && isLiveRef.current && !isDeleteRef.current) {
      const after = afterContentRef.current
      if (after !== null && after !== value) onChange(after)
    }
    // Reload the snapshot (also remounts the merge view with the un-decided original)
    setContentRevision((previous) => previous + 1)
  }, [onChange, value])

  const retryContent = useCallback(() => {
    setContentRevision((previous) => previous + 1)
  }, [])

  /* ── Whole-change review actions ── */

  /** Ctrl/Cmd+S: persist the review result, reading the content from the editor itself */
  const handleSave = useCallback(() => {
    if (!canEditRef.current) return
    const view = getView()
    const current = view ? view.state.doc.toString() : value
    onApplyReview(current, idsToReviewRef.current)
    bumpHistory()
  }, [getView, onApplyReview, value, bumpHistory])

  /**
   * "Keep all": when the live document differs from the disk content (rejected hunks or manual
   * edits) the review result must be persisted first, otherwise those decisions are lost;
   * when nothing differs, only the pending flags are cleared.
   */
  const performKeepAll = useCallback(() => {
    if (isLiveRef.current && !isDeleteRef.current && !docMatchesDiskRef.current) {
      const view = getView()
      const current = view ? view.state.doc.toString() : value
      onApplyReview(current, idsToReviewRef.current)
    } else {
      onKeep(idsToReviewRef.current)
    }
    bumpHistory()
  }, [getView, onApplyReview, onKeep, value, bumpHistory])

  const handleKeepAll = useCallback(() => {
    if (idsToReviewRef.current.length === 0) return
    // Keeping is not destructive on disk, but clearing many review flags at once deserves a prompt
    if (idsToReviewRef.current.length > 1) {
      modal.confirm({
        title: t('harness.fileDiff.confirmKeepAllTitle'),
        content: t('harness.fileDiff.confirmKeepAllBody'),
        okText: t('common.action.confirm'),
        cancelText: t('common.action.cancel'),
        onOk: performKeepAll
      })
      return
    }
    performKeepAll()
  }, [modal, t, performKeepAll])

  const handleRevertAll = useCallback(() => {
    if (!earliestPending) return
    modal.confirm({
      title: t('harness.fileDiff.confirmRevertAllTitle'),
      content:
        earliestPending.kind === 'create'
          ? t('harness.fileDiff.confirmDeleteCreateBody')
          : t('harness.fileDiff.confirmRevertBody'),
      okText: t('common.action.confirm'),
      cancelText: t('common.action.cancel'),
      okButtonProps: { danger: true },
      onOk: () => {
        // Revert all targets the EARLIEST pending change: reverting to before it discards the
        // later pending changes too, which the confirmation body states explicitly.
        onRevert(earliestPending.id)
        bumpHistory()
      }
    })
  }, [earliestPending, modal, t, onRevert, bumpHistory])

  const askRevertChange = useCallback(
    (change: FileChangeView) => {
      modal.confirm({
        title: t('harness.fileDiff.confirmRevertTitle'),
        content:
          change.kind === 'create'
            ? t('harness.fileDiff.confirmDeleteCreateBody')
            : t('harness.fileDiff.confirmRevertBody'),
        okText: t('common.action.confirm'),
        cancelText: t('common.action.cancel'),
        okButtonProps: { danger: true },
        onOk: () => {
          onRevert(change.id)
          bumpHistory()
        }
      })
    },
    [modal, t, onRevert, bumpHistory]
  )

  const askKeepChange = useCallback(
    (change: FileChangeView) => {
      modal.confirm({
        title: t('harness.fileDiff.confirmKeepAllTitle'),
        content: t('harness.fileDiff.confirmKeepAllBody'),
        okText: t('common.action.confirm'),
        cancelText: t('common.action.cancel'),
        onOk: () => {
          onKeep([change.id])
          bumpHistory()
        }
      })
    },
    [modal, t, onKeep, bumpHistory]
  )

  /* ── Merge view + gutter extensions ── */
  const mergeExtensions = useMemo<Extension[] | undefined>(() => {
    if (selectedId === null || mergeOriginal === null) return undefined
    const extensions: Extension[] = [
      unifiedMergeView({
        original: mergeOriginal,
        highlightChanges: true,
        gutter: true,
        syntaxHighlightDeletions: true,
        allowInlineDiffs: true,
        collapseUnchanged: { margin: 4, minSize: 8 },
        // The built-in mergeControls put text buttons inside deleted chunks (they scroll away and
        // cover the text); per-hunk actions are drawn by chunkActionGutter as a toolbar at the
        // hunk's top-right corner.
        mergeControls: false
      })
    ]
    if (canEdit) {
      extensions.push(
        chunkActionGutter({
          acceptLabel: t('harness.fileDiff.acceptChunkTip'),
          rejectLabel: t('harness.fileDiff.rejectChunkTip'),
          onAccept: (pos) => {
            runAccept(pos)
          },
          onReject: (pos) => {
            runReject(pos)
          }
        })
      )
    }
    extensions.push(reviewKeymap)
    return extensions
    // Primitive deps only: the history refresh replaces change objects, and a new extension
    // identity would reconfigure (and reset) the merge view on every refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedId,
    selected?.status,
    selected?.kind,
    mergeOriginal,
    canEdit,
    reviewKeymap,
    t,
    runAccept,
    runReject
  ])

  /* ── Adaptive toolbar measuring ── */
  const toolbarRef = useRef<HTMLDivElement>(null)
  /** Cached natural width per text segment (hidden segments cannot be measured) */
  const textWidthsRef = useRef(new Map<DiffTextSegmentKey, number>())
  const segmentElementsRef = useRef(new Map<DiffTextSegmentKey, HTMLElement>())
  const hunkElementRef = useRef<HTMLElement | null>(null)
  const hunkWidthRef = useRef(0)
  const segmentRefs = useMemo(() => {
    const make =
      (key: DiffTextSegmentKey) =>
      (element: HTMLElement | null): void => {
        if (element) segmentElementsRef.current.set(key, element)
        else segmentElementsRef.current.delete(key)
      }
    return {
      source: make('source'),
      stats: make('stats'),
      dirty: make('dirty'),
      decisions: make('decisions')
    }
  }, [])

  /** Refresh the cached natural widths of the currently visible segments */
  const measureSegments = useCallback((): void => {
    for (const key of DIFF_TEXT_SEGMENTS) {
      const element = segmentElementsRef.current.get(key)
      if (element && element.offsetWidth > 0) {
        textWidthsRef.current.set(key, element.offsetWidth)
      }
    }
    const hunkElement = hunkElementRef.current
    if (hunkElement && hunkElement.offsetWidth > 0) {
      hunkWidthRef.current = hunkElement.offsetWidth
    }
  }, [])

  /**
   * Stats source: the merge view's own chunk result when one is mounted; otherwise the change
   * record's numbers (a record is semantically one whole change). `exact === false` marks the
   * numbers with the ≈ sign, so approximate records are never presented as exact.
   */
  const statsShown: MergeStats | null =
    mergeOriginal !== null
      ? stats
      : selected &&
          selected.reviewable &&
          contentForSelected &&
          contentForSelected.status !== 'loading'
        ? {
            chunks: 1,
            added: selected.added,
            removed: selected.removed,
            exact: selected.exact
          }
        : null
  const statsText = statsShown
    ? t('harness.fileDiff.stats', {
        count: statsShown.chunks,
        added: statsShown.added,
        removed: statsShown.removed
      })
    : ''
  const statsLabel = statsShown && !statsShown.exact ? `${statsText} ≈` : statsText
  const decisionsText = hasDecisions
    ? (statsShown?.chunks ?? 0) === 0
      ? t('harness.fileDiff.reviewedAll')
      : t('harness.fileDiff.reviewedPartial', { count: statsShown?.chunks ?? stats.chunks })
    : ''

  useLayoutEffect(() => {
    const bar = toolbarRef.current
    if (!bar) return

    const recompute = (): void => {
      if (bar.clientWidth <= 0) return
      // Segments may have changed width since the last pass; hidden ones keep their cached width
      measureSegments()
      const textWidths: Partial<Record<DiffTextSegmentKey, number>> = {}
      for (const key of DIFF_TEXT_SEGMENTS) {
        const width = textWidthsRef.current.get(key)
        if (width !== undefined) textWidths[key] = width
      }
      const found = computeDiffToolbarLayout({
        // `px-3` on both sides is not available to the content row
        available: bar.clientWidth - DIFF_TOOLBAR_PADDING,
        textWidths,
        hunkWidth: hunkWidthRef.current,
        canEdit,
        hasDecisions,
        isDirty,
        hasPending: pending.length > 0,
        chunkCount: chunkState.count
      })
      setLayout((previous) => (diffToolbarLayoutsEqual(previous, found) ? previous : found))
    }

    recompute()
    const observer = new ResizeObserver(recompute)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [
    layout,
    statsText,
    decisionsText,
    isDirty,
    canEdit,
    pending.length,
    chunkState.count,
    hasDecisions,
    selectedId,
    measureSegments
  ])

  const segmentStyle = (key: DiffTextSegmentKey): React.CSSProperties | undefined =>
    layout.hidden.includes(key) ? { display: 'none' } : undefined

  // When the toolbar collapses a dropdown entry into the overflow menu (or expands it again),
  // close the popup it used to be in instead of resurrecting it as already-open later.
  useEffect(() => {
    if (layout.overflow !== 'none') setHistoryOpen(false)
    if (layout.overflow !== 'history' && layout.overflow !== 'review') setOverflowOpen(false)
  }, [layout.overflow])

  /* ── Presentation helpers ── */

  const colors = useMemo<DiffButtonColors>(
    () => ({
      text: colorText,
      secondary: colorTextSecondary,
      border: colorBorderSecondary,
      successBg: token.colorSuccessBg,
      successText: token.colorSuccessText,
      success: token.colorSuccess,
      errorBg: token.colorErrorBg,
      errorText: token.colorErrorText,
      error: token.colorError
    }),
    [colorText, colorTextSecondary, colorBorderSecondary, token]
  )

  const renderBanner = (
    tone: 'warning' | 'error' | 'neutral' | 'success',
    icon: React.ReactNode,
    children: React.ReactNode
  ): React.ReactNode => {
    const background =
      tone === 'warning'
        ? token.colorWarningBg
        : tone === 'error'
          ? token.colorErrorBg
          : tone === 'success'
            ? token.colorSuccessBg
            : token.colorFillQuaternary
    return (
      <div
        className="flex items-center gap-2 px-3 shrink-0 text-[11.5px]"
        style={{
          minHeight: 28,
          paddingTop: 3,
          paddingBottom: 3,
          background,
          color: colorTextSecondary,
          borderBottom: `1px solid ${colorBorderSecondary}`
        }}
      >
        {icon}
        <span style={{ minWidth: 0 }}>{children}</span>
      </div>
    )
  }

  const renderBanners = (): React.ReactNode => {
    if (!selected) return null
    const banners: React.ReactNode[] = []

    // A pending create can still show its diff while the after snapshot is unavailable
    if (isCreate && isLive && mergeOriginal !== null && !contentUsable) {
      banners.push(
        <React.Fragment key="snapshot">
          {renderBanner(
            'warning',
            <RiAlertLine size={13} style={{ color: token.colorWarning }} />,
            <>
              {t('harness.fileDiff.snapshotMissing')}
              <Button size="small" type="link" onClick={retryContent} style={{ paddingInline: 4 }}>
                {t('harness.fileDiff.snapshotRetry')}
              </Button>
            </>
          )}
        </React.Fragment>
      )
    }

    if (isDelete && contentUsable) {
      const restoreAvailable =
        selected.reviewable && (selected.status === 'pending' || selected.status === 'kept')
      banners.push(
        <React.Fragment key="deleted">
          {renderBanner(
            'error',
            <RiDeleteBinLine size={13} style={{ color: token.colorErrorText }} />,
            <>
              <strong style={{ color: colorTextSecondary }}>
                {t('harness.fileDiff.deletedFile')}
              </strong>
              <span style={{ marginLeft: 6 }}>{t('harness.fileDiff.deletedFileTip')}</span>
              {restoreAvailable && (
                <Button
                  size="small"
                  icon={<RiArrowGoBackLine size={12} />}
                  onClick={() => askRevertChange(selected)}
                  style={{ marginLeft: 8 }}
                >
                  {t('harness.fileDiff.restoreFile')}
                </Button>
              )}
            </>
          )}
        </React.Fragment>
      )
    }

    if (isHistorical) {
      banners.push(
        <React.Fragment key="historical">
          {renderBanner(
            'neutral',
            <RiHistoryLine size={13} style={{ color: colorTextTertiary }} />,
            <>
              {t('harness.fileDiff.olderRevision')}
              <span style={{ marginLeft: 6, color: colorTextTertiary }}>
                {sourceLabel(selected.source)} · {statusLabel(selected.status)}
                {selected.createdAt ? ` · ${formatChangeTime(selected.createdAt)}` : ''}
              </span>
            </>
          )}
        </React.Fragment>
      )
    }

    // "0 changes" is only meaningful once the merge view has actually been laid out
    if (contentUsable && mergeOriginal !== null && stats.chunks === 0) {
      banners.push(
        <React.Fragment key="no-changes">
          {renderBanner(
            'success',
            <RiCheckLine size={13} style={{ color: token.colorSuccess }} />,
            t('harness.fileDiff.noChanges')
          )}
        </React.Fragment>
      )
    }

    return banners.length > 0 ? <div className="shrink-0">{banners}</div> : null
  }

  const unavailableReasonText = (reason: UnavailableReason): string =>
    reason === 'snapshot-missing' || reason === 'record-missing'
      ? t('harness.fileDiff.snapshotMissing')
      : t('harness.fileDiff.snapshotUnavailable', { reason })

  const renderCenterMessage = (text: string, retry?: () => void): React.ReactNode => (
    <div className="flex flex-col items-center justify-center h-full gap-3 px-6 text-center">
      <span className="text-xs" style={{ color: colorTextTertiary }}>
        {text}
      </span>
      {retry && (
        <Button size="small" onClick={retry}>
          {t('harness.fileDiff.snapshotRetry')}
        </Button>
      )}
    </div>
  )

  const renderBody = (): React.ReactNode => {
    if (historyLoading) return renderCenterMessage(t('harness.fileDiff.loadingSnapshot'))
    // A failed refresh keeps the previously loaded list usable; only a failure with nothing to
    // show turns into the blocking error state (audit R06).
    if (historyError && history.length === 0 && !selected) {
      return renderCenterMessage(
        t('harness.fileDiff.snapshotUnavailable', { reason: historyError }),
        refreshHistory
      )
    }
    if (!selected) {
      return (
        <div className="flex flex-col items-center justify-center h-full gap-2 px-6 text-center">
          <RiHistoryLine size={18} style={{ color: colorTextTertiary }} />
          <span className="text-xs" style={{ color: colorTextTertiary }}>
            {t('harness.fileDiff.noHistory')}
          </span>
        </div>
      )
    }
    if (!contentForSelected || contentForSelected.status === 'loading') {
      return renderCenterMessage(t('harness.fileDiff.loadingSnapshot'))
    }
    if (contentForSelected.status === 'unavailable') {
      // The only fallback that can render without the snapshot: a pending create compares the
      // live document against an empty A side.
      if (!(isCreate && isLive)) {
        return renderCenterMessage(unavailableReasonText(contentForSelected.reason), retryContent)
      }
    }
    if (mergeOriginal === null) {
      return renderCenterMessage(t('harness.fileDiff.snapshotMissing'), retryContent)
    }
    return (
      <CodeEditor
        key={`${selected.id}:${selected.status}:${isLive ? 'live' : 'historical'}:${selected.kind}`}
        filePath={filePath}
        value={editorValue}
        palette={palette}
        readOnly={!canEdit}
        wrap={wrap}
        extraExtensions={mergeExtensions}
        onChange={canEdit ? onChange : undefined}
        onSave={handleSave}
        onCaret={onCaret}
        onViewReady={handleViewReady}
        onUpdate={handleEditorUpdate}
      />
    )
  }

  /* ── History panel ── */

  const rowActionStyle: React.CSSProperties = {
    background: 'transparent',
    border: 'none',
    padding: '1px 3px',
    borderRadius: 3,
    cursor: 'pointer',
    fontSize: 11,
    color: colorTextTertiary,
    lineHeight: '16px',
    whiteSpace: 'nowrap'
  }

  const focusRing = (element: HTMLElement, on: boolean): void => {
    element.style.outline = on ? `1px solid ${palette.accent}` : 'none'
    element.style.outlineOffset = on ? '-1px' : '0'
  }

  const renderHistoryRow = (item: FileChangeView): React.ReactNode => {
    const active = selected?.id === item.id
    const revertable = (item.status === 'pending' || item.status === 'kept') && item.reviewable
    return (
      <div
        key={item.id}
        data-history-id={item.id}
        style={{
          display: 'flex',
          alignItems: 'stretch',
          borderBottom: `1px solid ${colorBorderSecondary}`,
          background: active ? token.colorFillSecondary : 'transparent'
        }}
      >
        <button
          type="button"
          onClick={() => {
            onSelectChange(item.id)
            setHistoryOpen(false)
            setOverflowOpen(false)
          }}
          onFocus={(event) => focusRing(event.currentTarget, true)}
          onBlur={(event) => focusRing(event.currentTarget, false)}
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'stretch',
            gap: 3,
            padding: '6px 10px',
            background: 'transparent',
            border: 'none',
            borderRadius: 0,
            cursor: 'pointer',
            textAlign: 'left',
            color: colorText
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                fontSize: 12,
                color: active ? colorText : colorTextSecondary,
                fontWeight: active ? 600 : 400
              }}
            >
              {sourceLabel(item.source)}
            </span>
            {item.kind !== 'modify' && (
              <span style={{ fontSize: 11, color: colorTextTertiary }}>
                {item.kind === 'create'
                  ? t('harness.fileDiff.newFile')
                  : t('harness.fileDiff.deletedFile')}
              </span>
            )}
            <span style={{ fontSize: 11, color: colorTextTertiary }}>
              {statusLabel(item.status)}
            </span>
            <span
              style={{
                marginLeft: 'auto',
                fontSize: 11,
                color: colorTextTertiary,
                fontVariantNumeric: 'tabular-nums',
                whiteSpace: 'nowrap'
              }}
            >
              {formatChangeTime(item.createdAt)}
            </span>
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
            <span style={{ color: token.colorSuccessText, fontVariantNumeric: 'tabular-nums' }}>
              +{item.added}
            </span>
            <span style={{ color: token.colorErrorText, fontVariantNumeric: 'tabular-nums' }}>
              −{item.removed}
            </span>
            {!item.exact && (
              <span style={{ color: colorTextTertiary }} title={t('harness.fileDiff.approximate')}>
                ≈
              </span>
            )}
            {active && (
              <span style={{ marginLeft: 'auto', fontSize: 11, color: colorTextTertiary }}>
                {t('harness.fileDiff.currentChange')}
              </span>
            )}
          </span>
        </button>
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            justifyContent: 'center',
            gap: 1,
            padding: '4px 6px',
            flexShrink: 0
          }}
        >
          {item.status === 'pending' && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                askKeepChange(item)
              }}
              onFocus={(event) => focusRing(event.currentTarget, true)}
              onBlur={(event) => focusRing(event.currentTarget, false)}
              style={rowActionStyle}
            >
              {t('harness.fileDiff.keepOne')}
            </button>
          )}
          {revertable && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                askRevertChange(item)
              }}
              onFocus={(event) => focusRing(event.currentTarget, true)}
              onBlur={(event) => focusRing(event.currentTarget, false)}
              style={rowActionStyle}
            >
              {t('harness.fileDiff.revertToHere')}
            </button>
          )}
        </div>
      </div>
    )
  }

  const panelStyle: React.CSSProperties = {
    width: 340,
    maxWidth: 'calc(100vw - 24px)',
    borderRadius: 8,
    overflow: 'hidden',
    background: token.colorBgElevated,
    border: `1px solid ${colorBorderSecondary}`,
    boxShadow: token.boxShadowSecondary
  }

  const renderHistoryContent = (): React.ReactNode => (
    <>
      <div
        className="px-3 py-2 text-[11px] tracking-wide"
        style={{ color: colorTextTertiary, borderBottom: `1px solid ${colorBorderSecondary}` }}
      >
        {t('harness.fileDiff.historyTitle')}
      </div>
      <div className="max-h-[300px] overflow-y-auto history-scrollbar">
        {history.length === 0 ? (
          <div className="px-3 py-4 text-xs" style={{ color: colorTextTertiary }}>
            {t('harness.fileDiff.historyEmpty')}
          </div>
        ) : (
          history.map((item) => renderHistoryRow(item))
        )}
      </div>
    </>
  )

  const historyPanel = <div style={panelStyle}>{renderHistoryContent()}</div>

  const overflowPanel = (
    <div style={panelStyle}>
      {canEdit && layout.overflow === 'review' && (
        <div
          className="flex items-center gap-1.5 px-2 py-2"
          style={{ borderBottom: `1px solid ${colorBorderSecondary}` }}
        >
          <Button
            size="small"
            data-diff-btn="accept"
            icon={<RiCheckLine size={12} />}
            disabled={chunkState.index === null}
            onClick={() => {
              runAccept()
              setOverflowOpen(false)
            }}
          >
            {t('harness.fileDiff.acceptChunk')}
          </Button>
          <Button
            size="small"
            data-diff-btn="reject"
            icon={<RiCloseLine size={12} />}
            disabled={chunkState.index === null}
            onClick={() => {
              runReject()
              setOverflowOpen(false)
            }}
          >
            {t('harness.fileDiff.rejectChunk')}
          </Button>
          {hasDecisions && (
            <Button
              size="small"
              data-diff-btn="reset"
              icon={<RiRefreshLine size={12} />}
              onClick={() => {
                resetDecisions()
                setOverflowOpen(false)
              }}
            >
              {t('harness.fileDiff.resetDecisions')}
            </Button>
          )}
        </div>
      )}
      {layout.overflow === 'history' && hasDecisions && (
        <div
          className="flex items-center px-2 py-2"
          style={{ borderBottom: `1px solid ${colorBorderSecondary}` }}
        >
          <Button
            size="small"
            data-diff-btn="reset"
            icon={<RiRefreshLine size={12} />}
            onClick={() => {
              resetDecisions()
              setOverflowOpen(false)
            }}
          >
            {t('harness.fileDiff.resetDecisions')}
          </Button>
        </div>
      )}
      {renderHistoryContent()}
    </div>
  )

  /* ── Toolbar ── */

  const sourceText = selected
    ? isCreate
      ? t('harness.fileDiff.newFile')
      : isDelete
        ? t('harness.fileDiff.deletedFile')
        : sourceLabel(selected.source)
    : ''

  return (
    <div className="flex flex-col h-full min-h-0">
      {modalContextHolder}

      <div
        ref={toolbarRef}
        data-testid="file-diff-toolbar"
        className="flex items-center gap-2 px-3 shrink-0 overflow-hidden whitespace-nowrap"
        style={{ height: 32, borderBottom: `1px solid ${colorBorderSecondary}` }}
      >
        <span
          ref={segmentRefs.source}
          data-diff-source
          className="text-[11.5px] shrink-0 truncate"
          style={{ color: colorTextTertiary, maxWidth: 140, ...segmentStyle('source') }}
        >
          {sourceText}
        </span>
        <span
          ref={segmentRefs.stats}
          data-diff-stats
          className="text-[11.5px] tabular-nums shrink-0"
          style={{ color: colorTextSecondary, ...segmentStyle('stats') }}
          title={statsShown && !statsShown.exact ? t('harness.fileDiff.approximate') : undefined}
        >
          {statsLabel}
        </span>
        {isDirty && (
          <span
            ref={segmentRefs.dirty}
            data-diff-dirty
            className="text-[11.5px] shrink-0"
            style={{ color: token.colorWarning, ...segmentStyle('dirty') }}
          >
            {t('harness.fileDiff.unsaved')}
          </span>
        )}
        {hasDecisions && (
          <span
            ref={segmentRefs.decisions}
            data-diff-decisions
            className="text-[11.5px] shrink-0 tabular-nums"
            style={{ color: colorTextSecondary, ...segmentStyle('decisions') }}
          >
            {decisionsText}
          </span>
        )}
        <div className="flex-1" />

        <div className="flex items-center gap-1.5 shrink-0">
          <DiffToolbarButton
            colors={colors}
            testId="prev"
            title={t('harness.fileDiff.prevChunk')}
            icon={<RiArrowUpLine size={13} />}
            disabled={chunkState.count <= 1}
            onClick={runGoPrevious}
          />
          <DiffToolbarButton
            colors={colors}
            testId="next"
            title={t('harness.fileDiff.nextChunk')}
            icon={<RiArrowDownLine size={13} />}
            disabled={chunkState.count <= 1}
            onClick={runGoNext}
          />
          {canEdit && layout.overflow !== 'review' && (
            <>
              {layout.overflow === 'none' && chunkState.count > 0 && (
                <span
                  ref={(element) => {
                    hunkElementRef.current = element
                    if (element && element.offsetWidth > 0) {
                      hunkWidthRef.current = element.offsetWidth
                    }
                  }}
                  data-diff-hunk
                  className="text-[11px] tabular-nums shrink-0"
                  style={{ color: colorTextTertiary, minWidth: 26, textAlign: 'center' }}
                  title={
                    chunkState.index !== null
                      ? t('harness.fileDiff.changePosition', {
                          index: chunkState.index,
                          total: chunkState.count
                        })
                      : undefined
                  }
                >
                  {chunkState.index !== null
                    ? `${chunkState.index}/${chunkState.count}`
                    : `–/${chunkState.count}`}
                </span>
              )}
              <DiffToolbarButton
                colors={colors}
                testId="accept"
                title={t('harness.fileDiff.acceptChunkTip')}
                icon={<RiCheckLine size={13} />}
                disabled={chunkState.index === null}
                onClick={() => {
                  runAccept()
                }}
              />
              <DiffToolbarButton
                colors={colors}
                testId="reject"
                title={t('harness.fileDiff.rejectChunkTip')}
                icon={<RiCloseLine size={13} />}
                disabled={chunkState.index === null}
                onClick={() => {
                  runReject()
                }}
              />
            </>
          )}
          {canEdit && hasDecisions && layout.overflow === 'none' && (
            <DiffToolbarButton
              colors={colors}
              testId="reset"
              title={t('harness.fileDiff.resetDecisions')}
              icon={<RiRefreshLine size={13} />}
              onClick={resetDecisions}
            />
          )}
          <span style={{ width: 1, height: 16, background: colorBorderSecondary, flexShrink: 0 }} />
          {pending.length > 0 && (
            <>
              <DiffToolbarButton
                colors={colors}
                testId="keep-all"
                tone="accept"
                title={
                  docMatchesDisk
                    ? t('harness.fileDiff.keepAllTip')
                    : t('harness.fileDiff.keepMixedTip')
                }
                icon={<RiCheckLine size={13} />}
                onClick={handleKeepAll}
              />
              <DiffToolbarButton
                colors={colors}
                testId="revert-all"
                tone="reject"
                title={
                  canRevertAll
                    ? t('harness.fileDiff.revertAllTip')
                    : t('harness.fileDiff.noSnapshot')
                }
                icon={<RiArrowGoBackLine size={13} />}
                disabled={!canRevertAll}
                onClick={handleRevertAll}
              />
            </>
          )}
          {layout.overflow === 'none' && (
            <Dropdown
              popupRender={() => historyPanel}
              trigger={['click']}
              placement="bottomRight"
              open={historyOpen}
              onOpenChange={(open) => {
                setHistoryOpen(open)
                if (open) bumpHistory()
              }}
            >
              <span style={{ display: 'inline-flex' }}>
                <DiffToolbarButton
                  colors={colors}
                  testId="history"
                  title={t('harness.fileDiff.history', { count: history.length })}
                  icon={<RiHistoryLine size={13} />}
                />
              </span>
            </Dropdown>
          )}
          {(layout.overflow === 'history' || layout.overflow === 'review') && (
            <Dropdown
              popupRender={() => overflowPanel}
              trigger={['click']}
              placement="bottomRight"
              open={overflowOpen}
              onOpenChange={(open) => {
                setOverflowOpen(open)
                if (open) bumpHistory()
              }}
            >
              <span style={{ display: 'inline-flex' }}>
                {/* The same test id: the history entry point must never disappear when the
                    toolbar collapses it into the overflow menu */}
                <DiffToolbarButton
                  colors={colors}
                  testId="history"
                  title={t('harness.fileDiff.history', { count: history.length })}
                  icon={<RiMoreLine size={13} />}
                />
              </span>
            </Dropdown>
          )}
        </div>
      </div>

      {renderBanners()}

      <div className="flex-1 min-h-0">{renderBody()}</div>
    </div>
  )
}

export default FileDiffView
