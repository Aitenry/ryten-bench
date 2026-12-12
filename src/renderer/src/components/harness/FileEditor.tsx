import React, { useMemo, useCallback, useState, useRef, useLayoutEffect, useEffect } from 'react'
import { Tooltip, theme as antdTheme } from '@renderer/ui'
import {
  RiArrowGoBackLine,
  RiCheckLine,
  RiContrastLine,
  RiFileWarningLine,
  RiMarkdownLine,
  RiTextWrap,
  RiCodeSSlashLine
} from '@remixicon/react'
import type { EditorView } from '@codemirror/view'
import CodeEditor, { type EditorCaret, type EditorRestoreState } from './CodeEditor'
import FileDiffView from './FileDiffView'
import ToolDetailView, { type ToolDetailTab } from './ToolDetailView'
import TipTapMarkdownEditor from '@renderer/components/markdown/TipTapMarkdownEditor'
import WorkspaceTabBar from './WorkspaceTabBar'
import { getLanguageLabel, getLanguageId } from '../../utils/harness/fileLang'
import {
  normalizeQuoteText,
  findMarkdownQuoteRange,
  type QuoteDraft
} from '../../utils/harness/quote'
import QuoteTextButton, {
  QUOTE_TEXT_BUTTON_HEIGHT,
  QUOTE_TEXT_BUTTON_WIDTH
} from './QuoteTextButton'
import type { EditorPaletteInput } from '../../utils/harness/cmTheme'
import type { FileChangeView } from '../../types/harness/file-change'
import { useTranslation } from '@renderer/i18n'
import { PanelErrorBoundary } from '@renderer/components/system/AppErrorBoundary'

export interface OpenFile {
  path: string
  name: string
  content: string
  isDirty: boolean
  /** Read-only tab (tool result details; or memory files outside the workspace) — not saved, no unsaved dot */
  readOnly?: boolean
  /** Tool result details tab: when set, renders ToolDetailView instead of the editor */
  tool?: ToolDetailTab
  /** View mode: diff (review model changes) / edit */
  view?: 'edit' | 'diff'
  /** Id of the change currently shown in the diff view */
  changeId?: number | null
  /** Disk changed while the tab has unsaved edits (user input is not overwritten, only hinted) */
  diskChanged?: boolean
  /** Whether the Markdown tab uses the "source" view (default is WYSIWYG) */
  markdownSource?: boolean
}

interface FileEditorProps {
  openFiles: OpenFile[]
  activeFilePath: string | null
  /**
   * Pinned leading tab (the workspace file explorer), rendered before every file tab.
   *
   * The explorer is no longer a separate pane beside the editor: it shares the tab strip, stays
   * leftmost, and its close button is only offered when no file tab is left
   * (see `canCloseExplorerTab` in utils/harness/workspaceTabs.ts).
   */
  explorerTab?: {
    label: string
    active: boolean
    closable: boolean
    onSelect: () => void
    onClose: () => void
  }
  /** Body shown while the explorer tab is active (kept mounted so its tree/scroll state survives tab switches) */
  explorerContent?: React.ReactNode
  isDarkMode: boolean
  colorBgContainer: string
  colorText: string
  colorTextSecondary: string
  colorTextTertiary: string
  /** Pending changes per file (ascending: oldest first) */
  pendingByPath: Map<string, FileChangeView[]>
  onCloseFile: (filePath: string) => void
  onSelectFile: (filePath: string) => void
  onContentChange: (filePath: string, content: string) => void
  onSaveFile: (filePath: string) => void
  /** Switch between edit / diff view */
  onChangeView: (filePath: string, view: 'edit' | 'diff') => void
  /** Choose which change to inspect in the diff view */
  onSelectChange: (filePath: string, changeId: number) => void
  onKeepChanges: (ids: number[]) => void
  /** Revert to before a change (`force` overwrites content modified after the record was captured) */
  onRevertChange: (id: number, force?: boolean) => void
  /** Persist the diff review result together with the change ids the diff actually displayed */
  onApplyReview: (filePath: string, content: string, changeIds: number[]) => void
  /** Re-read from disk (manual refresh after an external change) */
  onReloadFile: (filePath: string) => void
  /** Toggle the Markdown tab between WYSIWYG / source */
  onSetMarkdownSource: (filePath: string, source: boolean) => void
  /** Quote the current editor selection into the composer (address + line range included) */
  onQuoteSelection?: (quote: QuoteDraft) => void
  /** Close every tab except this one (browser tab context menu) */
  onCloseOtherFiles?: (keepPath: string) => void
  /** Close every tab to the right of this one */
  onCloseFilesToRight?: (filePath: string) => void
  /** Close every file tab (the explorer tab stays) */
  onCloseAllFiles?: () => void
  /** Drag-reorder: move `fromPath` before `beforePath` (null = to the end) */
  onReorderFiles?: (fromPath: string, beforePath: string | null) => void
}

/**
 * File editor: browser-style tab bar + toolbar + editor/diff view + status bar.
 *
 * The editor core is CodeMirror 6 (see CodeEditor); the diff view uses @codemirror/merge.
 * The tab strip itself lives in WorkspaceTabBar and is hand-built (no component-library tabs).
 */
const FileEditor: React.FC<FileEditorProps> = ({
  openFiles,
  activeFilePath,
  explorerTab,
  explorerContent,
  isDarkMode,
  colorBgContainer,
  colorText,
  colorTextSecondary,
  colorTextTertiary,
  pendingByPath,
  onCloseFile,
  onSelectFile,
  onContentChange,
  onSaveFile,
  onChangeView,
  onSelectChange,
  onKeepChanges,
  onRevertChange,
  onApplyReview,
  onReloadFile,
  onSetMarkdownSource,
  onQuoteSelection,
  onCloseOtherFiles,
  onCloseFilesToRight,
  onCloseAllFiles,
  onReorderFiles
}) => {
  const { t } = useTranslation()
  const { token } = antdTheme.useToken()
  const colorBorderSecondary = token.colorBorderSecondary
  const activeFile = openFiles.find((f) => f.path === activeFilePath) || null
  const activeReadOnly = Boolean(activeFile?.readOnly || activeFile?.tool)
  const pendingOfActive = activeFile ? (pendingByPath.get(activeFile.path) ?? []) : []

  /**
   * View mode comes from the tab state only.
   *
   * It used to require a pending change to be resolvable, which made the diff/history unreachable
   * for kept changes and turned a history selection into a no-op (audit B09/X09). The diff view now
   * resolves the displayed change itself from `changeId` + `pending` (and its own history), so a
   * tab can be in diff mode with nothing pending (it shows "no history"/historical revisions).
   */
  const viewMode: 'edit' | 'diff' = activeFile?.view === 'diff' ? 'diff' : 'edit'
  /** Markdown tabs default to WYSIWYG (rich text) and can switch to source */
  const isMarkdown =
    activeFile && !activeFile.tool ? getLanguageId(activeFile.path) === 'markdown' : false
  const markdownPreview = Boolean(isMarkdown && !activeFile?.markdownSource && !activeReadOnly)

  const [wrap, setWrap] = useState(() => localStorage.getItem('workspace-editor-wrap') === '1')
  const [caret, setCaret] = useState<EditorCaret | null>(null)
  /** Reading position per file (return there after switching tabs) */
  const restoreRef = useRef<Map<string, EditorRestoreState>>(new Map())
  /** CodeMirror view of the current edit tab (the source-mode quote pill reads its selection) */
  const editorViewRef = useRef<EditorView | null>(null)
  /** Viewport position of the floating quote pill over a CodeMirror selection */
  const [sourceQuoteAnchor, setSourceQuoteAnchor] = useState<{
    top: number
    left: number
  } | null>(null)
  const sourceQuotePillRef = useRef<HTMLButtonElement | null>(null)

  /**
   * Adaptive status bar: when the panel narrows, **segments are hidden by priority**; text never wraps.
   *
   * The old approach let each segment squeeze itself (spans default to white-space:normal), so a
   * narrow panel wrapped text onto two lines while the status bar has a fixed 22px height — the
   * second line was simply swallowed, which looked like "the content disappeared".
   * Now: every segment is shrink-0 + nowrap (never wraps); when width runs out they yield in the
   * order below, finally leaving the two most critical ones: "line/column + save state".
   */
  const statusBarRef = useRef<HTMLDivElement>(null)
  const statusSegEls = useRef<Map<string, HTMLElement>>(new Map())
  /** Cached natural width per segment (hidden segments cannot be measured, so the cache is only updated while visible) */
  const statusNaturalWidth = useRef<Map<string, number>>(new Map())
  const [hiddenSegments, setHiddenSegments] = useState<Set<string>>(new Set())

  const statusSegRef = useCallback(
    (key: string) => (el: HTMLElement | null) => {
      if (el) statusSegEls.current.set(key, el)
      else statusSegEls.current.delete(key)
    },
    []
  )

  /** Yield order: earlier entries are hidden first (chars and caret are peers — only one appears at a time) */
  const STATUS_DROP_ORDER = ['selection', 'chars', 'lines', 'language', 'pending']
  const STATUS_STICKY = ['caret', 'state']

  /** Segments that don't fit: hidden entirely (no wrapping, no half truncation) */
  const segStyle = useCallback(
    (key: string): React.CSSProperties | undefined =>
      hiddenSegments.has(key) ? { display: 'none' } : undefined,
    [hiddenSegments]
  )

  /**
   * Adaptive toolbar.
   *
   * There used to be compactToolbar logic that collapsed buttons to icon-only when narrow; the
   * 2026-09-22 requirement was simply "don't show text on any of the buttons above, icons are
   * enough" — the buttons are icon-only anyway, so that state machine lost its purpose (keeping
   * it would actually hide the whole button group on narrow panels). Only the status-bar yield
   * logic remains.
   */
  const toolbarRef = useRef<HTMLDivElement>(null)

  const recomputeStatusFit = useCallback(() => {
    const bar = statusBarRef.current
    if (!bar) return
    const styles = window.getComputedStyle(bar)
    const padX = parseFloat(styles.paddingLeft || '0') + parseFloat(styles.paddingRight || '0')
    const gap = parseFloat(styles.columnGap || styles.gap || '0') || 0
    const available = bar.clientWidth - padX
    if (available <= 0) return

    // 1) First compute how wide "show everything" needs to be, based on natural widths
    const widthOf = (key: string): number => {
      const el = statusSegEls.current.get(key)
      const measured = el ? el.offsetWidth : 0
      if (measured > 0) statusNaturalWidth.current.set(key, measured)
      return statusNaturalWidth.current.get(key) ?? 0
    }

    const keys = [...statusSegEls.current.keys()]
    /**
     * Flexible elements (the `flex-1` spacer) do not count as "segments": by definition they shrink to 0.
     *
     * The old implementation treated it as a fixed segment (`gap * shown.length`, where the extra
     * +1 was it), so every additional visible segment added an extra gap — measured on a 300px
     * panel, with only 170px of actual fixed content it computed 220px and started hiding
     * segments (the "content squishes together while dragging" the user saw).
     */
    const isFlex = (key: string): boolean => {
      const el = statusSegEls.current.get(key)
      return el ? parseFloat(window.getComputedStyle(el).flexGrow || '0') > 0 : false
    }
    const totalOf = (hidden: Set<string>): number => {
      const shown = keys.filter((k) => !hidden.has(k))
      if (shown.length === 0) return 0
      // One gap between each visible element: segment count + flexible element count − 1
      const gapCount = Math.max(0, shown.length - 1)
      return shown.reduce((sum, k) => sum + widthOf(k), 0) + gap * gapCount
    }

    // 2) If too narrow, hide in yield order (critical segments never yield)
    const next = new Set<string>()
    let guard = 0
    while (totalOf(next) > available && guard++ < keys.length + 1) {
      const candidate = STATUS_DROP_ORDER.find(
        (k) => keys.includes(k) && !next.has(k) && !isFlex(k)
      )
      if (!candidate) break
      next.add(candidate)
    }
    // Still doesn't fit (extremely narrow panel): drop non-critical segments too, leaving only the sticky ones
    let guard2 = 0
    while (totalOf(next) > available && guard2++ < keys.length + 1) {
      const candidate = keys.find((k) => !next.has(k) && !STATUS_STICKY.includes(k) && !isFlex(k))
      if (!candidate) break
      next.add(candidate)
    }

    setHiddenSegments((prev) => {
      if (prev.size === next.size && [...prev].every((k) => next.has(k))) return prev
      return next
    })
  }, [])

  // Recompute when the status bar size or content changes (ResizeObserver covers window and split-pane drags)
  useLayoutEffect(() => {
    const bar = statusBarRef.current
    if (!bar) {
      if (hiddenSegments.size > 0) setHiddenSegments(new Set())
    } else {
      recomputeStatusFit()
    }
    const ro = new ResizeObserver(() => recomputeStatusFit())
    if (bar) ro.observe(bar)
    return () => ro.disconnect()
  }, [recomputeStatusFit, hiddenSegments.size, activeFilePath, caret, activeFile?.isDirty])

  const palette = useMemo<EditorPaletteInput>(
    () => ({
      dark: isDarkMode,
      background: colorBgContainer,
      foreground: colorText,
      muted: colorTextTertiary,
      border: colorBorderSecondary,
      accent: token.colorPrimary
    }),
    [
      isDarkMode,
      colorBgContainer,
      colorText,
      colorTextTertiary,
      colorBorderSecondary,
      token.colorPrimary
    ]
  )

  const toggleWrap = useCallback(() => {
    setWrap((prev) => {
      const next = !prev
      localStorage.setItem('workspace-editor-wrap', next ? '1' : '0')
      return next
    })
  }, [])

  /** Quote the current CodeMirror selection (source editor). */
  const quoteSourceSelection = useCallback((): void => {
    if (!activeFile) return
    const view = editorViewRef.current
    if (!view) return
    const { from, to } = view.state.selection.main
    if (from === to) return
    const text = normalizeQuoteText(view.state.sliceDoc(from, to))
    if (!text) return
    const startLine = view.state.doc.lineAt(from).number
    const endLine = view.state.doc.lineAt(to > from ? to - 1 : to).number
    setSourceQuoteAnchor(null)
    onQuoteSelection?.({
      text,
      source: { kind: 'file', path: activeFile.path, startLine, endLine }
    })
  }, [activeFile, onQuoteSelection])

  /**
   * Quote a selection coming from the Markdown rich editor's bubble menu. The visible text is
   * mapped back to source lines; if it cannot be located, the quote still carries the file address
   * (just no line range).
   */
  const quoteMarkdownSelection = useCallback(
    (rawText: string): void => {
      if (!activeFile) return
      const text = normalizeQuoteText(rawText)
      if (!text) return
      const lines = findMarkdownQuoteRange(activeFile.content, text)
      onQuoteSelection?.({
        text,
        source: {
          kind: 'file',
          path: activeFile.path,
          startLine: lines?.startLine,
          endLine: lines?.endLine
        }
      })
    },
    [activeFile, onQuoteSelection]
  )

  /** Recompute the floating quote pill above the current CodeMirror selection. */
  const updateSourceQuoteAnchor = useCallback((): void => {
    const view = editorViewRef.current
    if (!view || markdownPreview || viewMode !== 'edit' || !caret?.selected) {
      setSourceQuoteAnchor(null)
      return
    }
    const selection = view.state.selection.main
    if (selection.empty) {
      setSourceQuoteAnchor(null)
      return
    }
    const coords = view.coordsAtPos(selection.from)
    const rect = view.dom.getBoundingClientRect()
    if (!coords || coords.bottom < rect.top || coords.top > rect.bottom) {
      setSourceQuoteAnchor(null)
      return
    }
    const width = QUOTE_TEXT_BUTTON_WIDTH
    const height = QUOTE_TEXT_BUTTON_HEIGHT
    const minLeft = rect.left + 4
    const maxLeft = Math.max(minLeft, rect.right - width - 4)
    const left = Math.min(Math.max(coords.left, minLeft), maxLeft)
    const above = coords.top - height - 6
    const top =
      above >= rect.top + 4 ? above : Math.min(coords.bottom + 6, rect.bottom - height - 4)
    setSourceQuoteAnchor({ top, left })
  }, [caret, markdownPreview, viewMode])

  // Keep the source-mode pill glued to the selection: recompute on selection changes (the effect
  // re-runs through `caret`), editor scrolls and window resizes. A document mousedown outside the
  // editor/pill hides it (the pill's own mousedown is prevented, so it stays clickable).
  useEffect(() => {
    if (markdownPreview) {
      setSourceQuoteAnchor(null)
      return
    }
    const view = editorViewRef.current
    if (!view) {
      setSourceQuoteAnchor(null)
      return
    }
    const update = (): void => updateSourceQuoteAnchor()
    update()
    const scrollEl = view.scrollDOM
    scrollEl.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    const onDocMouseDown = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (sourceQuotePillRef.current?.contains(target) || view.dom.contains(target)) return
      setSourceQuoteAnchor(null)
    }
    document.addEventListener('mousedown', onDocMouseDown, true)
    return () => {
      scrollEl.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      document.removeEventListener('mousedown', onDocMouseDown, true)
    }
  }, [markdownPreview, activeFilePath, viewMode, updateSourceQuoteAnchor])

  // Clear caret/quote-pill state when switching tabs or modes (the new editor fills it back in)
  useEffect(() => {
    setCaret(null)
    editorViewRef.current = null
    setSourceQuoteAnchor(null)
  }, [activeFilePath, viewMode])

  // No file tabs and no pinned explorer tab → nothing to render
  if (openFiles.length === 0 && !explorerTab) return null

  const toolbarBtn = (active = false): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
    height: 22,
    padding: '0 7px',
    fontSize: 11.5,
    borderRadius: 4,
    cursor: 'pointer',
    border: `1px solid ${active ? token.colorPrimary : 'transparent'}`,
    background: active
      ? isDarkMode
        ? 'rgba(255,255,255,0.06)'
        : 'rgba(0,0,0,0.04)'
      : 'transparent',
    color: active ? colorText : colorTextSecondary
  })

  const relPath = activeFile
    ? activeFile.path.replace(/\\/g, '/').split('/').slice(-3).join('/')
    : ''

  return (
    <div className="flex flex-col h-full overflow-hidden" style={{ background: colorBgContainer }}>
      {/* Floating "Quote text" pill over the source-editor selection (same style as the
          conversation quote action). Fixed positioning keeps it outside the editor's scroll clip. */}
      {onQuoteSelection && sourceQuoteAnchor && !markdownPreview ? (
        <QuoteTextButton
          ref={sourceQuotePillRef}
          marker="file"
          className="harness-file-quote-pill"
          label={t('harness.fileEditor.quoteText')}
          onClick={quoteSourceSelection}
          style={{ top: sourceQuoteAnchor.top, left: sourceQuoteAnchor.left, zIndex: 40 }}
        />
      ) : null}
      <style>{`
        /* Markdown WYSIWYG: the panel is much narrower than the home page, so drop the document
           editor's centered padding and let the toolbar wrap (otherwise buttons get pushed out in narrow panels) */
        .workspace-md-editor .tiptap-editor-body {
          max-width: none;
          padding: 14px 18px 48px;
        }
        .workspace-md-editor .tiptap-toolbar {
          flex-wrap: wrap;
          row-gap: 2px;
        }
        /* Editor area: the scrollbars belong to the editor itself; neither the host nor the panel scrolls */
        .cm-file-editor-host {
          height: 100%;
          overflow: hidden;
        }
        .cm-file-editor-host .cm-editor {
          height: 100%;
        }
      `}</style>

      <WorkspaceTabBar
        files={openFiles}
        activeFilePath={activeFilePath}
        explorerTab={explorerTab}
        pendingByPath={pendingByPath}
        isDarkMode={isDarkMode}
        colorBgContainer={colorBgContainer}
        colorText={colorText}
        colorTextSecondary={colorTextSecondary}
        colorTextTertiary={colorTextTertiary}
        colorBorderSecondary={token.colorBorderSecondary}
        colorPrimary={token.colorPrimary}
        onSelectFile={onSelectFile}
        onCloseFile={onCloseFile}
        onCloseOtherFiles={onCloseOtherFiles}
        onCloseFilesToRight={onCloseFilesToRight}
        onCloseAllFiles={onCloseAllFiles}
        onReorderFiles={onReorderFiles}
      />

      {/* Toolbar: path + view switch + wrap + reload.
          This row of buttons sits right under the tab bar, so tooltips all open **downward**
          (placement="bottom"): upward (antd's default) would cover the tab text above, while
          downward covers the top edge of the body and hides no action entry. */}
      {activeFile && !activeFile.tool && (
        <div
          ref={toolbarRef}
          data-testid="file-toolbar"
          className="flex items-center gap-1.5 px-2 shrink-0 overflow-hidden whitespace-nowrap"
          style={{
            height: 28,
            borderBottom: `1px solid ${colorBorderSecondary}`,
            background: isDarkMode ? 'rgba(255,255,255,0.015)' : 'rgba(0,0,0,0.010)'
          }}
        >
          <span
            className="text-[11.5px] truncate"
            style={{ color: colorTextTertiary, direction: 'rtl', textAlign: 'left' }}
            title={activeFile.path}
          >
            {relPath}
          </span>
          <div className="flex-1" />
          {activeFile.diskChanged && (
            <Tooltip title={t('harness.fileEditor.diskChangedTip')} placement="bottom">
              <span className="flex items-center gap-1 text-[11.5px]" style={{ color: '#c98a2b' }}>
                <RiFileWarningLine size={13} />
                {t('harness.fileEditor.diskChanged')}
              </span>
            </Tooltip>
          )}
          {/* Markdown: WYSIWYG / source switch (the diff view always uses source, since a diff must compare the raw text).
              Buttons are **icon only** (per the 2026-09-22 requirement "don't show text on any of the buttons above,
              icons are enough"); the text lives in the Tooltip. */}
          {isMarkdown && viewMode === 'edit' && !activeReadOnly && (
            <div className="flex items-center">
              <Tooltip title={t('harness.fileEditor.mdRichTip')} placement="bottom">
                <button
                  style={toolbarBtn(!activeFile.markdownSource)}
                  onClick={() => onSetMarkdownSource(activeFile.path, false)}
                >
                  <RiMarkdownLine size={13} />
                </button>
              </Tooltip>
              <Tooltip title={t('harness.fileEditor.mdSourceTip')} placement="bottom">
                <button
                  style={toolbarBtn(Boolean(activeFile.markdownSource))}
                  onClick={() => onSetMarkdownSource(activeFile.path, true)}
                >
                  <RiCodeSSlashLine size={13} />
                </button>
              </Tooltip>
            </div>
          )}
          {/* Edit/diff switch: available for every editable workspace text file — the diff view also
              exposes the file's change history, which must stay reachable after everything was kept
              (audit X09). Not offered for read-only tabs (tool details / missing-file snapshots).
              Markdown edit mode already has the rich/source switch above, so a separate "edit"
              button only duplicated its `</>` icon; keep the edit entry only where it is needed to
              leave the diff view. */}
          {!activeReadOnly && (
            <div className="flex items-center">
              {(!isMarkdown || viewMode === 'diff') && (
                <Tooltip title={t('harness.fileEditor.modeEdit')} placement="bottom">
                  <button
                    style={toolbarBtn(viewMode === 'edit')}
                    onClick={() => onChangeView(activeFile.path, 'edit')}
                  >
                    <RiCodeSSlashLine size={13} />
                  </button>
                </Tooltip>
              )}
              <Tooltip title={t('harness.fileEditor.modeDiff')} placement="bottom">
                <button
                  style={toolbarBtn(viewMode === 'diff')}
                  onClick={() => onChangeView(activeFile.path, 'diff')}
                >
                  <RiContrastLine size={13} />
                </button>
              </Tooltip>
            </div>
          )}
          {!activeReadOnly && (
            <Tooltip title={t('harness.fileEditor.reloadTip')} placement="bottom">
              <button style={toolbarBtn(false)} onClick={() => onReloadFile(activeFile.path)}>
                <RiArrowGoBackLine size={13} />
              </button>
            </Tooltip>
          )}
          <Tooltip title={t('harness.fileEditor.wrapTip')} placement="bottom">
            <button style={toolbarBtn(wrap)} onClick={toggleWrap}>
              <RiTextWrap size={13} />
            </button>
          </Tooltip>
        </div>
      )}

      {/* Explorer tab body: kept mounted while a file tab is active so the tree and its scroll
          position do not reload on every switch */}
      {explorerContent ? (
        <div
          className="flex-1 min-h-0 flex flex-col"
          style={{ display: explorerTab?.active ? 'flex' : 'none' }}
        >
          {explorerContent}
        </div>
      ) : null}

      {/* Tool result details tab (ls / glob / grep / execute): doesn't use the editor, renders in place by tool semantics */}
      {/* Pane-local boundary (HARNESS-U-02): a crash in the diff view / markdown editor /
          CodeMirror tab must stay inside the workspace panel instead of blanking the shell.
          Switching tab or view mode clears the failure (`resetKey`). */}
      <PanelErrorBoundary
        label={
          viewMode === 'diff' ? t('harness.fileEditor.modeDiff') : t('harness.fileEditor.modeEdit')
        }
        resetKey={`${activeFilePath ?? 'explorer'}:${viewMode}`}
        onClose={
          activeFilePath
            ? () => {
                if (activeFilePath) onCloseFile(activeFilePath)
              }
            : undefined
        }
      >
        {!explorerTab?.active &&
        (activeFile?.tool ? (
          <div className="flex-1 min-h-0">
            <ToolDetailView
              tab={activeFile.tool}
              style={{ isDarkMode, colorText, colorTextSecondary, colorTextTertiary }}
            />
          </div>
        ) : activeFile && viewMode === 'diff' ? (
          <div className="flex-1 min-h-0">
            {/* Frozen FileDiffView contract: the view resolves the displayed change from changeId +
              pending itself, loads missing snapshots (deleted files) from the record, and reports
              the caret of its own editor so the status bar is honest (audit U03). */}
            <FileDiffView
              filePath={activeFile.path}
              changeId={activeFile.changeId ?? null}
              pending={pendingByPath.get(activeFile.path) ?? []}
              value={activeFile.content}
              isDarkMode={isDarkMode}
              palette={palette}
              colorText={colorText}
              colorTextSecondary={colorTextSecondary}
              colorTextTertiary={colorTextTertiary}
              colorBorderSecondary={colorBorderSecondary}
              isDirty={activeFile.isDirty}
              wrap={wrap}
              onChange={(content) => onContentChange(activeFile.path, content)}
              onApplyReview={(content, changeIds) =>
                onApplyReview(activeFile.path, content, changeIds)
              }
              onKeep={onKeepChanges}
              onRevert={onRevertChange}
              onSelectChange={(id) => onSelectChange(activeFile.path, id)}
              onCaret={setCaret}
            />
          </div>
        ) : activeFile && markdownPreview ? (
          /* Markdown WYSIWYG: reuses the home page's document editor (TipTap v3 + tiptap-markdown);
           the toolbar adapts to the panel width. The diff view still uses source (a diff must compare the raw text) */
          <div className="flex-1 min-h-0 workspace-md-editor">
            <TipTapMarkdownEditor
              key={activeFile.path}
              value={activeFile.content}
              onChange={(markdown) => onContentChange(activeFile.path, markdown)}
              onSave={(markdown) => {
                onContentChange(activeFile.path, markdown)
                onSaveFile(activeFile.path)
              }}
              placeholder={t('harness.fileEditor.mdPlaceholder')}
              showToolbar
              showSourceToggle={false}
              onQuote={onQuoteSelection ? quoteMarkdownSelection : undefined}
            />
          </div>
        ) : (
          <div className="flex-1 min-h-0">
            {activeFile && (
              <CodeEditor
                key={activeFile.path}
                filePath={activeFile.path}
                value={activeFile.content}
                palette={palette}
                readOnly={activeReadOnly}
                wrap={wrap}
                onChange={(value) => {
                  if (!activeReadOnly) onContentChange(activeFile.path, value)
                }}
                onSave={() => onSaveFile(activeFile.path)}
                onCaret={setCaret}
                onViewReady={(view) => {
                  editorViewRef.current = view
                }}
                restore={restoreRef.current.get(activeFile.path) ?? null}
                onPersist={(state) => restoreRef.current.set(activeFile.path, state)}
              />
            )}
          </div>
        ))}
      </PanelErrorBoundary>

      {/* Status bar: line/column / line count / language / save state (matching the information density an editor should have) */}
      {activeFile && !activeFile.tool && (
        <div
          ref={statusBarRef}
          data-testid="file-status-bar"
          className="flex items-center gap-3 px-3 shrink-0 text-[11px] tabular-nums whitespace-nowrap overflow-hidden"
          style={{
            height: 22,
            color: colorTextTertiary,
            borderTop: `1px solid ${colorBorderSecondary}`
          }}
        >
          {markdownPreview ? (
            /* The rich-text view has no line/column caret concept, so report the character count instead */
            <span
              data-seg="chars"
              ref={statusSegRef('chars')}
              className="shrink-0"
              style={segStyle('chars')}
            >
              {t('harness.fileEditor.chars', { count: activeFile.content.length })}
            </span>
          ) : (
            <>
              <span
                data-seg="caret"
                ref={statusSegRef('caret')}
                className="shrink-0"
                style={segStyle('caret')}
              >
                {t('harness.fileEditor.caret', {
                  line: caret?.line ?? 1,
                  column: caret?.column ?? 1
                })}
              </span>
              {caret && caret.selected > 0 && (
                <span
                  data-seg="selection"
                  ref={statusSegRef('selection')}
                  className="shrink-0"
                  style={segStyle('selection')}
                >
                  {t('harness.fileEditor.selected', { count: caret.selected })}
                </span>
              )}
              <span
                data-seg="lines"
                ref={statusSegRef('lines')}
                className="shrink-0"
                style={segStyle('lines')}
              >
                {t('harness.fileEditor.lines', { count: caret?.lines ?? 0 })}
              </span>
            </>
          )}
          <span
            data-seg="language"
            ref={statusSegRef('language')}
            className="shrink-0"
            style={segStyle('language')}
          >
            {getLanguageLabel(activeFile.path)}
          </span>
          <div className="flex-1" data-seg="spacer" />
          {pendingOfActive.some((c) => c.status === 'pending') && (
            <span
              data-seg="pending"
              ref={statusSegRef('pending')}
              className="shrink-0 flex items-center gap-1"
              style={{ color: '#2f6b4f', ...segStyle('pending') }}
            >
              <RiCheckLine size={12} />
              {t('harness.fileEditor.pendingReview', {
                count: pendingOfActive.filter((c) => c.status === 'pending').length
              })}
            </span>
          )}
          <span
            data-seg="state"
            ref={statusSegRef('state')}
            className="shrink-0"
            style={segStyle('state')}
          >
            {activeReadOnly
              ? t('harness.fileEditor.readOnly')
              : activeFile.isDirty
                ? t('harness.fileEditor.modified')
                : t('harness.fileEditor.saved')}
          </span>
        </div>
      )}
    </div>
  )
}

export default FileEditor
