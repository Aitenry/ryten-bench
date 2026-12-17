import React, {
  useState,
  useCallback,
  useRef,
  useEffect,
  useMemo,
  useImperativeHandle,
  forwardRef
} from 'react'
import { Modal } from '@renderer/ui'
import FileExplorer from './FileExplorer'
import FileEditor, { OpenFile } from './FileEditor'
import OpenWithModal from './OpenWithModal'
import type { ToolDetailTab } from './ToolDetailView'
import type { FileChangeView, RevertChangeResult } from '../../types/harness/file-change'
import { useMessage } from '@renderer/hooks/useMessage'
import { useTranslation } from '@renderer/i18n'
import { harnessApi } from '../../api/harness'
import { getMemoryScope } from '../../utils/harness/memory-scope'
import type { QuoteDraft } from '../../utils/harness/quote'
import { looksBinary, opensInSystemApp } from '../../utils/harness/fileKind'
import {
  normalizeWorkspacePathKey,
  type WorkspaceChangesApi
} from '../../hooks/harness/useWorkspaceChanges'
import {
  WORKSPACE_EXPLORER_TAB,
  activeTabAfterClose,
  canCloseExplorerTab
} from '../../utils/harness/workspaceTabs'
import { moveTabBefore } from '../../utils/harness/workspaceTabLayout'
import { isPathAtOrBelow, replacePathPrefix } from '../../utils/harness/workspaceTree'
import type {
  WorkspaceEntryKind,
  WorkspaceEntryNameIssue,
  WorkspaceEntryOpFailure,
  WorkspaceEntryOpResult
} from '@shared/harness/workspace-entry'

interface WorkspacePanelProps {
  workspacePath: string
  /** Page-level review state (pending list + review actions) — see useWorkspaceChanges */
  changes: WorkspaceChangesApi
  isDarkMode: boolean
  colorBgContainer: string
  borderRadiusLG: number
  colorText: string
  colorTextSecondary: string
  colorTextTertiary: string
  /** Quote a selection from the file editor into the composer (path + line range travel with it) */
  onQuoteSelection?: (quote: QuoteDraft) => void
  onHasOpenFilesChange?: (hasOpen: boolean) => void
  /** Hide the whole panel (the explorer tab's close button, offered once every file tab is closed) */
  onClosePanel: () => void
}

/** Public capabilities of the right-hand panel (invoked from chat-area tool cards via WorkspaceBridge) */
export interface WorkspacePanelHandle {
  /**
   * Open a file from a tool card (virtual path). Files inside the workspace open by real path
   * (saveable, explorer highlight kept in sync); files outside it (e.g. /memories/...) open as
   * read-only tabs.
   */
  openVirtualFile: (virtualPath: string, realPath: string | null) => void
  /**
   * Open the review view of one workspace file (the single "open a diff" entry): the newest
   * pending change is selected, a missing file opens a read-only change snapshot tab.
   */
  openChange: (realPath: string, changeId: number | null) => void
  /** Reveal and expand a directory in the explorer (real absolute path) */
  revealPath: (realPath: string) => void
  /** Open a tool result detail tab (ls / glob / grep / execute) */
  openToolDetail: (tab: Omit<ToolDetailTab, 'key' | 'name'>) => void
  /**
   * Close the panel request from the page: confirms first when tabs have unsaved edits, then runs
   * `onClose` (the panel unmounts and its tab state is dropped).
   */
  requestClose: (onClose: () => void) => void
}

/** Extract the file name from a path (handles both separators) */
function baseName(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] || filePath
}

/** Normalize an unexpected IPC rejection into the same typed failure shape as file operations */
function entryOpException(error: unknown): WorkspaceEntryOpFailure {
  return {
    ok: false,
    code: 'failed',
    message: error instanceof Error ? error.message : String(error)
  }
}

/**
 * Right-hand workspace panel: one tab strip owns the explorer and every open file tab.
 *
 * The explorer is the pinned leading tab (it used to be a separate always-visible pane beside the
 * editor); selecting a file tab swaps the body to that file. Closing the last file returns to the
 * explorer tab, whose close button only appears at that point (workspaceTabs.ts).
 *
 * Data flow (all pending-review data now comes from the page-level `changes` hook):
 * - `changes.pendingByPath` / `pendingCountByPath` drive tab and explorer badges;
 * - `changes.lastUpdate` drives the reactive side effects this panel needs — refresh the explorer
 *   directories of a recorded change, re-read a reverted tab, and switch an already-open tab of a
 *   newly changed file to the diff view (unless the user has unsaved edits; then it is flagged
 *   `diskChanged` and their content is preserved);
 * - Disk changes (`workspace-fs-changed`) are still handled here: open tabs are re-read and the
 *   affected explorer directories are refreshed;
 * - Review actions (keep / revert / apply review result) go through `changes.*` and then update
 *   the open tabs from the typed result.
 */
const WorkspacePanel = forwardRef<WorkspacePanelHandle, WorkspacePanelProps>(
  (
    {
      workspacePath,
      changes,
      isDarkMode,
      colorBgContainer,
      borderRadiusLG,
      colorText,
      colorTextSecondary,
      colorTextTertiary,
      onQuoteSelection,
      onHasOpenFilesChange,
      onClosePanel
    },
    ref
  ) => {
    const { t } = useTranslation()
    const { viewMessage } = useMessage()
    const [modal, modalContextHolder] = Modal.useModal()
    const refreshChanges = changes.refresh
    const [openFiles, setOpenFiles] = useState<OpenFile[]>([])
    /**
     * Active tab key: the pinned explorer tab or a file path.
     *
     * The explorer is no longer a separate pane beside the editor; it is the pinned leading tab
     * (see utils/harness/workspaceTabs.ts). When it is active, `activeFilePath` is null.
     */
    const [activeTab, setActiveTab] = useState<string>(WORKSPACE_EXPLORER_TAB)
    const activeFilePath = activeTab === WORKSPACE_EXPLORER_TAB ? null : activeTab
    /** File whose "choose an app" dialog is open (no default app for its extension) */
    const [openWithPath, setOpenWithPath] = useState<string | null>(null)
    /** Directory the explorer was asked to reveal (real path + incrementing nonce; a new nonce re-expands it) */
    const [revealRequest, setRevealRequest] = useState<{ path: string; nonce: number } | null>(null)
    const revealNonceRef = useRef(0)
    /** Disk change event (forwarded to the explorer to refresh affected directories) */
    const [fsEvent, setFsEvent] = useState<{ nonce: number; paths: string[] } | null>(null)
    const fsNonceRef = useRef(0)

    const hasOpenFiles = openFiles.length > 0
    /** Live snapshot of tab state: event callbacks need the latest value and cannot rely on closure capture */
    const openFilesRef = useRef(openFiles)
    openFilesRef.current = openFiles

    useEffect(() => {
      onHasOpenFilesChange?.(hasOpenFiles)
    }, [hasOpenFiles, onHasOpenFilesChange])

    const readFileContent = useCallback(async (filePath: string): Promise<string> => {
      return harnessApi.workspace.readFile(filePath)
    }, [])

    /**
     * Pending changes grouped by normalized path: the pending list's paths come from the main
     * process (real, canonicalized), while tabs can also be opened from explorer nodes and the
     * chat's virtual paths, so lookups must not rely on exact string equality (B08).
     */
    const pendingLookup = useMemo(() => {
      const map = new Map<string, FileChangeView[]>()
      for (const [path, list] of changes.pendingByPath) {
        map.set(normalizeWorkspacePathKey(path), list)
      }
      return map
    }, [changes.pendingByPath])

    /** Pending changes of a tab's file (ascending: oldest first) */
    const pendingForPath = useCallback(
      (filePath: string): FileChangeView[] => {
        return pendingLookup.get(normalizeWorkspacePathKey(filePath)) ?? []
      },
      [pendingLookup]
    )

    /** Newest pending change of a file (the one the review view selects by default) */
    const newestPendingForPath = useCallback(
      (filePath: string): FileChangeView | null => {
        const list = pendingForPath(filePath)
        return list.length > 0 ? list[list.length - 1] : null
      },
      [pendingForPath]
    )

    /** Open a tab (switch only if already open, avoiding a redundant file read) */
    const addTab = useCallback((tab: OpenFile) => {
      setOpenFiles((prev) => (prev.some((f) => f.path === tab.path) ? prev : [...prev, tab]))
      setActiveTab(tab.path)
    }, [])

    /**
     * Close a tab without asking (internal transitions: a revert deleted the file).
     *
     * Closing the active file activates the tab that takes its slot, and closing the last file
     * returns to the pinned explorer tab instead of leaving an empty editor.
     */
    const closeTab = useCallback((filePath: string) => {
      const openPaths = openFilesRef.current.map((file) => file.path)
      setOpenFiles((prev) => prev.filter((file) => file.path !== filePath))
      setActiveTab((current) =>
        activeTabAfterClose({ openPaths, closedPath: filePath, activeKey: current })
      )
    }, [])

    /**
     * Risk-confirmation promise wrapper (antd imperative confirm; resolves to the user's choice).
     * Card geometry, amber alert icon, close button and initial focus on Cancel come from the
     * design-system confirm defaults in `@renderer/ui`.
     */
    const confirmAction = useCallback(
      (options: {
        title: React.ReactNode
        content: React.ReactNode
        okText?: string
        cancelText?: string
        danger?: boolean
      }): Promise<boolean> =>
        new Promise((resolve) => {
          modal.confirm({
            title: options.title,
            content: options.content,
            okText: options.okText ?? t('common.action.confirm'),
            cancelText: options.cancelText ?? t('common.action.cancel'),
            okButtonProps: options.danger ? { danger: true } : undefined,
            onOk: () => resolve(true),
            onCancel: () => resolve(false)
          })
        }),
      [modal, t]
    )

    /**
     * Hand a file to the OS instead of the editor.
     *
     * Why (user 2026-12-01: "images, videos, audio and documents are not supported; opening them
     * shows mojibake. ... open them with the system default app, and if there is none, let the user
     * choose"): the editor is a text/code editor, so binary
     * files decoded as UTF-8 were a page of mojibake. Those files now open with the system default
     * app; when the extension has no association, the in-app chooser (`OpenWithModal`) opens so the
     * user can pick one.
     */
    const openExternally = useCallback(
      async (filePath: string): Promise<void> => {
        const result = await harnessApi.workspace
          .openExternal(filePath)
          .catch((err: unknown) => ({ ok: false, error: String(err), code: undefined }))
        if (result.ok) return
        if (result.code === 'no-association') {
          // No default app for this extension: let the user pick one (the system silently opens
          // nothing in that case, so an error toast would leave them stuck)
          setOpenWithPath(filePath)
          return
        }
        viewMessage(
          'workspace-open-file',
          'error',
          t('harness.fileExplorer.openExternalFailed', { reason: result.error ?? '' })
        )
      },
      [viewMessage, t]
    )

    /**
     * A deleted file's change still has to be inspectable: the diff view loads its before/after
     * images from the record, so the tab is opened read-only with empty content and `view:'diff'`.
     */
    const openChangeSnapshot = useCallback(
      (realPath: string, changeId: number | null) => {
        const existing = openFilesRef.current.find((f) => f.path === realPath)
        if (existing) {
          setActiveTab(realPath)
          setOpenFiles((prev) =>
            prev.map((f) =>
              f.path === realPath
                ? { ...f, view: 'diff', changeId: changeId ?? f.changeId ?? null }
                : f
            )
          )
          return
        }
        const newest = newestPendingForPath(realPath)
        addTab({
          path: realPath,
          name: baseName(realPath),
          content: '',
          isDirty: false,
          readOnly: true,
          view: 'diff',
          changeId: changeId ?? newest?.id ?? null
        })
      },
      [addTab, newestPendingForPath]
    )

    const handleOpenFile = useCallback(
      async (filePath: string, fileName: string) => {
        // Binary / media / documents: never read them as text — that is exactly the mojibake path
        if (opensInSystemApp(filePath)) {
          await openExternally(filePath)
          return
        }
        const existing = openFilesRef.current.find((f) => f.path === filePath)
        if (existing) {
          setActiveTab(filePath)
          // Opening a file that has an unreviewed change shows the diff (requirement); dirty
          // content is never replaced, the view switch only changes which pane is displayed
          const newest = newestPendingForPath(filePath)
          if (newest) {
            setOpenFiles((prev) =>
              prev.map((f) =>
                f.path === filePath ? { ...f, view: 'diff', changeId: newest.id } : f
              )
            )
          }
          return
        }
        try {
          const content = await readFileContent(filePath)
          // Unknown extension that still decodes to binary (or an extension that lies): same
          // handoff instead of opening a garbled tab
          if (looksBinary(content)) {
            await openExternally(filePath)
            return
          }
          const newest = newestPendingForPath(filePath)
          addTab({
            path: filePath,
            name: fileName,
            content,
            isDirty: false,
            view: newest ? 'diff' : 'edit',
            changeId: newest?.id ?? null
          })
        } catch (err) {
          console.error('Failed to open file:', err)
          const newest = newestPendingForPath(filePath)
          if (newest) {
            openChangeSnapshot(filePath, newest.id)
            return
          }
          viewMessage('workspace-open-file', 'error', t('harness.fileExplorer.openFailed'))
        }
      },
      [
        readFileContent,
        addTab,
        viewMessage,
        t,
        openExternally,
        newestPendingForPath,
        openChangeSnapshot
      ]
    )

    /**
     * Tool card / chat "open file": read by virtual path.
     *
     * Differs from opening through the explorer: this goes through the main-process mount
     * resolution (both the workspace and the memory directory are valid), so files such as
     * /memories/... that are not in the explorer can also be viewed; files inside the workspace
     * use the real path as the tab key (the same tab as opening from the explorer, and still
     * editable and saveable). When the file has a pending review, the tab opens in diff mode.
     */
    const handleOpenVirtualFile = useCallback(
      async (virtualPath: string, realPath: string | null) => {
        const key = realPath ?? virtualPath
        // Tool cards / work-summary files go through the same routing: clicking a read_image card
        // or a delivered PDF must open the real file with its system app, not decode it as text
        if (realPath && opensInSystemApp(realPath)) {
          await openExternally(realPath)
          return
        }
        const existing = openFilesRef.current.find((f) => f.path === key)
        if (existing) {
          setActiveTab(key)
          if (realPath) {
            const newest = newestPendingForPath(realPath)
            if (newest) {
              setOpenFiles((prev) =>
                prev.map((f) => (f.path === key ? { ...f, view: 'diff', changeId: newest.id } : f))
              )
            }
          }
          return
        }
        try {
          // `/memories/...` resolves against the current session's scope (a plugin session → that
          // plugin's own memory directory), matching the Runtime mount semantics used in chat
          const result = await harnessApi.harness.readVirtualFile(virtualPath, getMemoryScope())
          if ('error' in result) {
            viewMessage('workspace-open-file', 'error', result.error)
            return
          }
          if (realPath && looksBinary(result.content)) {
            await openExternally(realPath)
            return
          }
          const newest = realPath ? newestPendingForPath(realPath) : null
          addTab({
            path: key,
            name: baseName(virtualPath),
            content: result.content,
            isDirty: false,
            readOnly: !realPath,
            view: newest ? 'diff' : 'edit',
            changeId: newest?.id ?? null
          })
        } catch (err) {
          console.error('Failed to open virtual file:', err)
          const newest = realPath ? newestPendingForPath(realPath) : null
          if (realPath && newest) {
            openChangeSnapshot(realPath, newest.id)
            return
          }
          viewMessage('workspace-open-file', 'error', t('harness.fileExplorer.openFailed'))
        }
      },
      [addTab, viewMessage, t, openExternally, newestPendingForPath, openChangeSnapshot]
    )

    /**
     * Unified review entry: open the newest pending change of a real workspace path.
     *
     * - File exists → open/select its tab in diff mode (content is read from disk unless the tab is
     *   already open; an already-open tab keeps its content, only the view is switched);
     * - File is missing (revert-able delete record) → read-only change snapshot tab;
     * - No change at all → plain error toast; callers fall back to `openVirtualFile` for that case.
     */
    const handleOpenChange = useCallback(
      async (realPath: string, changeId: number | null) => {
        const existing = openFilesRef.current.find((f) => f.path === realPath)
        if (existing) {
          setActiveTab(realPath)
          setOpenFiles((prev) =>
            prev.map((f) =>
              f.path === realPath
                ? { ...f, view: 'diff', changeId: changeId ?? f.changeId ?? null }
                : f
            )
          )
          return
        }
        try {
          const content = await readFileContent(realPath)
          if (looksBinary(content)) {
            await openExternally(realPath)
            return
          }
          const newest = newestPendingForPath(realPath)
          addTab({
            path: realPath,
            name: baseName(realPath),
            content,
            isDirty: false,
            view: 'diff',
            changeId: changeId ?? newest?.id ?? null
          })
        } catch (err) {
          // The file no longer exists (a delete record): the record's snapshots are the only
          // source for the diff, so open the read-only change snapshot tab instead of failing
          const newest = newestPendingForPath(realPath)
          if (newest) {
            openChangeSnapshot(realPath, changeId ?? newest.id)
            return
          }
          console.error('Failed to open change:', err)
          viewMessage('workspace-open-file', 'error', t('harness.fileExplorer.openFailed'))
        }
      },
      [
        readFileContent,
        addTab,
        viewMessage,
        t,
        openExternally,
        newestPendingForPath,
        openChangeSnapshot
      ]
    )

    const handleOpenToolDetail = useCallback(
      (tab: Omit<ToolDetailTab, 'key' | 'name'>) => {
        const key = `tool:${tab.topicId}:${tab.callId}`
        const existing = openFilesRef.current.find((f) => f.path === key)
        if (existing) {
          setActiveTab(key)
          return
        }
        // Tab name: take the last segment for paths ('src'), the first 20 chars of the first line for commands/patterns (a whole command is too long and crowds out other tabs)
        const raw = tab.title.trim()
        const name = tab.kind === 'file' || tab.kind === 'dir' ? baseName(raw) : raw.slice(0, 20)
        const detail: ToolDetailTab = { ...tab, key, name: name || tab.kind }
        addTab({
          path: key,
          name: detail.name,
          content: '',
          isDirty: false,
          readOnly: true,
          tool: detail
        })
      },
      [addTab]
    )

    useImperativeHandle(
      ref,
      () => ({
        openVirtualFile: (virtualPath, realPath) => {
          void handleOpenVirtualFile(virtualPath, realPath)
        },
        openChange: (realPath, changeId) => {
          void handleOpenChange(realPath, changeId)
        },
        revealPath: (realPath) => {
          // Reveal needs the explorer tab: without activating it the expansion would happen in a
          // hidden tab while the user looks at an editor
          setActiveTab(WORKSPACE_EXPLORER_TAB)
          revealNonceRef.current += 1
          setRevealRequest({ path: realPath, nonce: revealNonceRef.current })
        },
        openToolDetail: (tab) => handleOpenToolDetail(tab),
        requestClose: (onClose) => {
          const dirty = openFilesRef.current.filter((f) => f.isDirty)
          if (dirty.length === 0) {
            onClose()
            return
          }
          void confirmAction({
            title: t('harness.fileEditor.closeDirtyTitle'),
            content: t('harness.fileEditor.closeDirtyBody', {
              count: dirty.length,
              files: dirty.map((f) => f.name).join(', ')
            }),
            danger: true
          }).then((confirmed) => {
            if (confirmed) onClose()
          })
        }
      }),
      [handleOpenVirtualFile, handleOpenChange, handleOpenToolDetail, confirmAction, t]
    )

    /** Close a tab: unsaved edits (and undecided diff review results) are confirmed first */
    const handleCloseFile = useCallback(
      (filePath: string) => {
        const file = openFilesRef.current.find((f) => f.path === filePath)
        if (!file || !file.isDirty) {
          closeTab(filePath)
          return
        }
        void confirmAction({
          title: t('harness.fileEditor.closeDirtyTitle'),
          content:
            file.view === 'diff'
              ? t('harness.fileEditor.discardReviewBody')
              : t('harness.fileEditor.closeDirtyBody', {
                  count: 1,
                  files: file.name
                }),
          danger: true
        }).then((confirmed) => {
          if (confirmed) closeTab(filePath)
        })
      },
      [closeTab, confirmAction, t]
    )

    const handleSelectFile = useCallback((filePath: string) => {
      setActiveTab(filePath)
    }, [])

    /**
     * Browser tab context-menu groups: confirm once when any closing tab has unsaved edits, then
     * apply the whole group (per-tab confirmations would ask the user several times in a row).
     */
    const confirmCloseTargets = useCallback(
      (targets: OpenFile[], commit: () => void): void => {
        if (targets.length === 0) return
        const dirty = targets.filter((file) => file.isDirty)
        if (dirty.length === 0) {
          commit()
          return
        }
        void confirmAction({
          title: t('harness.fileEditor.closeDirtyTitle'),
          content: t('harness.fileEditor.closeDirtyBody', {
            count: dirty.length,
            files: dirty.map((file) => file.name).join(', ')
          }),
          danger: true
        }).then((confirmed) => {
          if (confirmed) commit()
        })
      },
      [confirmAction, t]
    )

    const handleCloseOtherFiles = useCallback(
      (keepPath: string): void => {
        const keep = openFilesRef.current.find((file) => file.path === keepPath)
        if (!keep) return
        const targets = openFilesRef.current.filter((file) => file.path !== keepPath)
        confirmCloseTargets(targets, () => {
          setOpenFiles([keep])
          setActiveTab(keepPath)
        })
      },
      [confirmCloseTargets]
    )

    const handleCloseFilesToRight = useCallback(
      (filePath: string): void => {
        const all = openFilesRef.current
        const index = all.findIndex((file) => file.path === filePath)
        if (index < 0) return
        const targets = all.slice(index + 1)
        if (targets.length === 0) return
        confirmCloseTargets(targets, () => {
          const remaining = all.slice(0, index + 1)
          setOpenFiles(remaining)
          const closing = new Set(targets.map((file) => file.path))
          setActiveTab((current) => (closing.has(current) ? filePath : current))
        })
      },
      [confirmCloseTargets]
    )

    const handleCloseAllFiles = useCallback((): void => {
      const targets = openFilesRef.current
      confirmCloseTargets(targets, () => {
        setOpenFiles([])
        setActiveTab(WORKSPACE_EXPLORER_TAB)
      })
    }, [confirmCloseTargets])

    const handleReorderFiles = useCallback((fromPath: string, beforePath: string | null): void => {
      setOpenFiles((prev) => moveTabBefore(prev, fromPath, beforePath))
    }, [])

    const handleContentChange = useCallback((filePath: string, content: string) => {
      setOpenFiles((prev) =>
        prev.map((f) => (f.path === filePath ? { ...f, content, isDirty: true } : f))
      )
    }, [])

    const handleSaveFile = useCallback(
      async (filePath: string) => {
        const file = openFilesRef.current.find((f) => f.path === filePath)
        if (!file || file.readOnly || file.tool) return
        try {
          await harnessApi.workspace.saveFile(filePath, file.content)
          setOpenFiles((prev) =>
            prev.map((f) =>
              f.path === filePath ? { ...f, isDirty: false, diskChanged: false } : f
            )
          )
        } catch (err) {
          console.error('Failed to save file:', err)
          viewMessage('workspace-save-file', 'error', t('harness.fileExplorer.saveFailed'))
        }
      },
      [viewMessage, t]
    )

    /** Re-read a tab's content from disk (manual refresh / sync after a disk change) */
    const reloadTab = useCallback(
      async (filePath: string, options?: { force?: boolean }): Promise<void> => {
        const file = openFilesRef.current.find((f) => f.path === filePath)
        if (!file || file.readOnly || file.tool) return
        if (file.isDirty && !options?.force) {
          // Unsaved content exists: do not overwrite the user's input, only flag it (saving uses the local content)
          setOpenFiles((prev) =>
            prev.map((f) => (f.path === filePath ? { ...f, diskChanged: true } : f))
          )
          return
        }
        try {
          const content = await readFileContent(filePath)
          setOpenFiles((prev) =>
            prev.map((f) =>
              f.path === filePath ? { ...f, content, isDirty: false, diskChanged: false } : f
            )
          )
        } catch (err) {
          console.warn('Failed to reload file:', err)
          setOpenFiles((prev) =>
            prev.map((f) => (f.path === filePath ? { ...f, diskChanged: true } : f))
          )
        }
      },
      [readFileContent]
    )

    const handleReloadFile = useCallback(
      (filePath: string) => {
        void reloadTab(filePath, { force: true })
      },
      [reloadTab]
    )

    // --- Review actions ---

    /** Keep one/more changes (from the diff view or the explorer's global entry) */
    const handleKeepChanges = useCallback(
      async (ids: number[]) => {
        const result = await changes.keep(ids)
        if (!result.ok) {
          viewMessage(
            'workspace-keep-changes',
            'error',
            result.message ?? t('common.action.updateFailed')
          )
        }
      },
      [changes, viewMessage, t]
    )

    /** Apply a successful revert to the open tabs (delete → close; otherwise take the restored content) */
    const applyRevertToTabs = useCallback(
      (result: Extract<RevertChangeResult, { ok: true }>) => {
        if (result.deleted) {
          closeTab(result.path)
          return
        }
        setOpenFiles((prev) =>
          prev.map((f) =>
            f.path === result.path
              ? {
                  ...f,
                  content: result.content ?? '',
                  isDirty: false,
                  diskChanged: false,
                  readOnly: false,
                  view: 'edit',
                  changeId: null
                }
              : f
          )
        )
      },
      [closeTab]
    )

    /** Revert one change; a `file-changed` conflict asks whether to overwrite */
    const runRevert = useCallback(
      async (id: number, force: boolean): Promise<void> => {
        const result = await changes.revert(id, force)
        if (result.ok) {
          applyRevertToTabs(result)
          return
        }
        switch (result.code) {
          case 'file-changed': {
            const confirmed = await confirmAction({
              title: t('harness.fileDiff.confirmRevertTitle'),
              content: t('harness.fileDiff.revertConflict'),
              okText: t('harness.fileDiff.forceOverwrite'),
              danger: true
            })
            if (!confirmed) return
            const forced = await changes.revert(id, true)
            if (forced.ok) applyRevertToTabs(forced)
            else if (forced.code === 'write-failed')
              viewMessage(
                'workspace-revert-change',
                'error',
                forced.message ?? t('harness.fileDiff.revertFailed')
              )
            else viewMessage('workspace-revert-change', 'error', t('harness.fileDiff.revertFailed'))
            return
          }
          case 'no-snapshot':
          case 'not-found':
            viewMessage('workspace-revert-change', 'error', t('harness.fileDiff.noSnapshot'))
            return
          case 'write-failed':
          default:
            viewMessage(
              'workspace-revert-change',
              'error',
              result.message ?? t('harness.fileDiff.revertFailed')
            )
        }
      },
      [changes, applyRevertToTabs, confirmAction, viewMessage, t]
    )

    /**
     * Revert a change. Destructive, so it is always confirmed: reverting also invalidates every
     * later pending change of that file ("go back to before this change", no three-way merge).
     */
    const handleRevertChange = useCallback(
      async (id: number, force = false) => {
        if (force) {
          await runRevert(id, true)
          return
        }
        const change = changes.pending.find((item) => item.id === id) ?? null
        const list = change ? pendingForPath(change.path) : []
        // Reverting anything but the newest pending change also discards the later ones: use the
        // more explicit "revert up to here" wording for that case
        const newest = list.length > 0 ? list[list.length - 1].id : null
        const isNewest = newest === null || newest === id
        const confirmed = await confirmAction({
          title: t(
            isNewest
              ? 'harness.fileDiff.confirmRevertTitle'
              : 'harness.fileDiff.confirmRevertAllTitle'
          ),
          content: t('harness.fileDiff.confirmRevertBody'),
          danger: true
        })
        if (!confirmed) return
        await runRevert(id, false)
      },
      [changes, pendingForPath, confirmAction, runRevert, t]
    )

    /** Diff view Ctrl+S / apply: persist the review result, keep the tab (or switch it to edit) */
    const handleApplyReview = useCallback(
      async (filePath: string, content: string, changeIds: number[]) => {
        const result = await changes.applyReview(filePath, content, changeIds)
        if (!result.ok) {
          // Keep the tab open so the user can retry / copy the content
          viewMessage(
            'workspace-apply-review',
            'error',
            result.message ?? t('harness.fileDiff.applyFailed')
          )
          return
        }
        setOpenFiles((prev) =>
          prev.map((f) =>
            f.path === filePath
              ? { ...f, content, isDirty: false, diskChanged: false, view: 'edit', changeId: null }
              : f
          )
        )
      },
      [changes, viewMessage, t]
    )

    const handleChangeView = useCallback((filePath: string, view: 'edit' | 'diff') => {
      setOpenFiles((prev) => prev.map((f) => (f.path === filePath ? { ...f, view } : f)))
    }, [])

    const handleSelectChange = useCallback((filePath: string, changeId: number) => {
      setOpenFiles((prev) =>
        prev.map((f) => (f.path === filePath ? { ...f, view: 'diff', changeId } : f))
      )
    }, [])

    /** Markdown tab: WYSIWYG ↔ source */
    const handleSetMarkdownSource = useCallback((filePath: string, source: boolean) => {
      setOpenFiles((prev) =>
        prev.map((f) => (f.path === filePath ? { ...f, markdownSource: source } : f))
      )
    }, [])

    // --- Main-process events ---

    /**
     * Disk changes (model writes / command execution / external editors):
     * re-read open tabs and refresh the affected explorer directories.
     */
    useEffect(() => {
      const offFs = harnessApi.workspace.onFsChanged((data) => {
        const paths = data.changes.map((change) => change.path)
        fsNonceRef.current += 1
        setFsEvent({ nonce: fsNonceRef.current, paths })
        for (const change of data.changes) {
          if (change.isDirectory) continue
          void reloadTab(change.path)
        }
      })
      return () => offFs()
    }, [reloadTab])

    /**
     * React once to each change-review event (the payload itself only says "something changed";
     * the list comes from the hook):
     * - a recorded change: refresh the explorer entry and switch the open tab to its diff — unless
     *   the tab has unsaved edits, which are preserved and only flagged as `diskChanged`;
     * - a revert: the main process restored the content, re-read it (dirty tabs are flagged, not
     *   overwritten).
     */
    const lastHandledNonceRef = useRef(0)
    useEffect(() => {
      const update = changes.lastUpdate
      if (!update || update.nonce === lastHandledNonceRef.current) return
      lastHandledNonceRef.current = update.nonce
      if (!update.path) return
      const changedPath = update.path

      // Explorer: the tree row (new/deleted file) must be refreshed for any recorded/reverted change
      fsNonceRef.current += 1
      setFsEvent({ nonce: fsNonceRef.current, paths: [changedPath] })

      if (update.status === 'kept' || update.status === 'obsolete') return
      // Snapshot eviction is not a content change: the stale diff is handled by the diff panel
      if (update.reason === 'snapshot-pruned') return

      const file = openFilesRef.current.find(
        (open) => normalizeWorkspacePathKey(open.path) === normalizeWorkspacePathKey(changedPath)
      )
      if (!file || file.readOnly || file.tool) return

      if (update.status === 'reverted') {
        // Dirty tabs are only flagged (reloadTab does that); clean tabs take the restored content
        void reloadTab(file.path)
        return
      }

      if (file.isDirty) {
        setOpenFiles((prev) =>
          prev.map((open) => (open.path === file.path ? { ...open, diskChanged: true } : open))
        )
        return
      }
      const newestId =
        update.ids.length > 0 ? update.ids[update.ids.length - 1] : (file.changeId ?? null)
      void readFileContent(file.path)
        .then((content) => {
          setOpenFiles((prev) =>
            prev.map((open) =>
              open.path === file.path
                ? {
                    ...open,
                    content,
                    isDirty: false,
                    diskChanged: false,
                    view: 'diff',
                    changeId: newestId
                  }
                : open
            )
          )
        })
        .catch(() => undefined)
    }, [changes.lastUpdate, readFileContent, reloadTab])

    /**
     * Workspace switch: the tabs belong to the previous root and cannot be saved anymore, so they
     * are dropped — but unsaved edits are worth a confirmation instead of silently disappearing.
     */
    const previousWorkspaceRef = useRef(workspacePath)
    useEffect(() => {
      const previous = previousWorkspaceRef.current
      if (previous === workspacePath) return
      previousWorkspaceRef.current = workspacePath
      const dirty = openFilesRef.current.filter((file) => file.isDirty && !file.readOnly)
      if (dirty.length === 0) {
        setOpenFiles([])
        setActiveTab(WORKSPACE_EXPLORER_TAB)
        return
      }
      void confirmAction({
        title: t('harness.fileEditor.closeDirtyTitle'),
        content: t('harness.fileEditor.closeDirtyBody', {
          count: dirty.length,
          files: dirty.map((file) => file.name).join(', ')
        }),
        danger: true
      }).then((confirmed) => {
        if (confirmed) {
          setOpenFiles([])
          setActiveTab(WORKSPACE_EXPLORER_TAB)
          return
        }
        // Keep the content around for copying, but it belongs to the previous workspace: saving it
        // would target a path outside the new root, so the tabs become read-only
        setOpenFiles((prev) =>
          prev.map((file) => (file.isDirty ? { ...file, readOnly: true } : file))
        )
      })
    }, [workspacePath, confirmAction, t])

    // --- Explorer actions ---

    /** Global "keep all": confirm first, then clear every pending-review flag (disk stays as is) */
    const handleKeepAllPending = useCallback(async () => {
      const ids = changes.pending.map((change) => change.id)
      if (ids.length === 0) return
      const confirmed = await confirmAction({
        title: t('harness.fileDiff.confirmKeepAllTitle'),
        content: t('harness.fileDiff.confirmKeepAllBody', {
          count: changes.pendingTotal,
          files: changes.pendingFiles
        })
      })
      if (!confirmed) return
      await handleKeepChanges(ids)
    }, [changes, confirmAction, handleKeepChanges, t])

    /** Translate a typed file-operation failure into the toast detail copy */
    const entryFailureReason = useCallback(
      (result: WorkspaceEntryOpFailure, entryName?: string): string => {
        const nameIssue = (reason?: WorkspaceEntryNameIssue): string => {
          switch (reason) {
            case 'empty':
              return t('harness.fileExplorer.nameIssueEmpty')
            case 'separator':
              return t('harness.fileExplorer.nameIssueSeparator')
            case 'invalid-characters':
              return t('harness.fileExplorer.nameIssueInvalidCharacters')
            case 'too-long':
              return t('harness.fileExplorer.nameIssueTooLong')
            case 'reserved':
            default:
              return t('harness.fileExplorer.nameIssueReserved')
          }
        }
        switch (result.code) {
          case 'invalid-name':
            return nameIssue(result.reason)
          case 'exists':
            return t('harness.fileExplorer.alreadyExists', { name: entryName ?? '' })
          case 'not-found':
            return t('harness.fileExplorer.notFound')
          case 'not-allowed':
            return t('harness.fileExplorer.operationNotAllowed')
          case 'outside-workspace':
            return result.message || t('harness.fileExplorer.outsideWorkspace')
          case 'cancelled':
            return ''
          case 'failed':
          default:
            return result.message || t('common.message.operationFailed')
        }
      },
      [t]
    )

    const handleCreateEntry = useCallback(
      async (
        parentPath: string,
        name: string,
        kind: WorkspaceEntryKind
      ): Promise<WorkspaceEntryOpResult> => {
        const result = await harnessApi.workspace
          .createEntry(parentPath, name, kind)
          .catch(entryOpException)
        if (!result.ok) {
          viewMessage(
            'workspace-create-entry',
            'error',
            t('harness.fileExplorer.createFailed', {
              reason: entryFailureReason(result, name)
            })
          )
        }
        return result
      },
      [entryFailureReason, t, viewMessage]
    )

    const handleRenameEntry = useCallback(
      async (
        targetPath: string,
        newName: string,
        isDirectory: boolean
      ): Promise<WorkspaceEntryOpResult> => {
        const result = await harnessApi.workspace
          .renameEntry(targetPath, newName)
          .catch(entryOpException)
        if (!result.ok) {
          viewMessage(
            'workspace-rename-entry',
            'error',
            t('harness.fileExplorer.renameFailed', {
              reason: entryFailureReason(result, newName)
            })
          )
          return result
        }
        const oldPath = result.oldPath ?? targetPath
        const newPath = result.path
        const platform = window.api.platform
        setOpenFiles((prev) =>
          prev.map((file) => {
            const nextPath = replacePathPrefix(file.path, oldPath, newPath, isDirectory, platform)
            if (nextPath === file.path) return file
            return { ...file, path: nextPath, name: baseName(nextPath) }
          })
        )
        setActiveTab((current) =>
          replacePathPrefix(current, oldPath, newPath, isDirectory, platform)
        )
        void refreshChanges()
        return result
      },
      [entryFailureReason, refreshChanges, t, viewMessage]
    )

    const handleDeleteEntry = useCallback(
      async (
        targetPath: string,
        name: string,
        isDirectory: boolean
      ): Promise<WorkspaceEntryOpResult> => {
        const platform = window.api.platform
        const affected = (candidate: string): boolean =>
          isPathAtOrBelow(candidate, targetPath, isDirectory, platform)
        const openBefore = openFilesRef.current
        const affectedOpen = openBefore.filter((file) => affected(file.path))
        const hasDirty = affectedOpen.some((file) => file.isDirty)
        const details = [
          t(
            isDirectory
              ? 'harness.fileExplorer.deleteFolderBody'
              : 'harness.fileExplorer.deleteFileBody'
          )
        ]
        if (affectedOpen.length > 0) {
          details.push(t('harness.fileExplorer.deleteOpenTabsNote', { count: affectedOpen.length }))
        }
        if (hasDirty) details.push(t('harness.fileExplorer.deleteDirtyNote'))
        const confirmed = await confirmAction({
          title: t('harness.fileExplorer.deleteTitle', { name }),
          content: details.join(' '),
          okText: t('common.action.delete'),
          danger: true
        })
        if (!confirmed) return { ok: false, code: 'cancelled' }

        const result = await harnessApi.workspace.deleteEntry(targetPath).catch(entryOpException)
        if (!result.ok) {
          viewMessage(
            'workspace-delete-entry',
            'error',
            t('harness.fileExplorer.deleteFailed', {
              reason: entryFailureReason(result, name)
            })
          )
          return result
        }
        const remaining = openBefore.filter((file) => !affected(file.path))
        setOpenFiles(remaining)
        setActiveTab((current) => {
          if (!affected(current)) return current
          if (remaining.length === 0) return WORKSPACE_EXPLORER_TAB
          const index = openBefore.findIndex((file) => file.path === current)
          const nextIndex = index < 0 ? 0 : Math.min(index, remaining.length - 1)
          return remaining[nextIndex]?.path ?? WORKSPACE_EXPLORER_TAB
        })
        void refreshChanges()
        return result
      },
      [confirmAction, entryFailureReason, refreshChanges, t, viewMessage]
    )

    const handleRevealEntry = useCallback(
      async (targetPath: string): Promise<WorkspaceEntryOpResult> => {
        const result = await harnessApi.workspace.revealEntry(targetPath).catch(entryOpException)
        if (!result.ok) {
          viewMessage(
            'workspace-reveal-entry',
            'error',
            t('harness.fileExplorer.revealFailed', {
              reason: entryFailureReason(result)
            })
          )
        }
        return result
      },
      [entryFailureReason, t, viewMessage]
    )

    return (
      <div
        data-workspace-panel="1"
        className="h-full overflow-hidden"
        style={{
          background: colorBgContainer,
          borderRadius: borderRadiusLG
        }}
      >
        {modalContextHolder}
        {/* One tab strip owns the whole panel: the pinned explorer tab first, then the file tabs.
            The explorer is rendered as the tab body instead of a separate side pane. */}
        <FileEditor
          openFiles={openFiles}
          activeFilePath={activeFilePath}
          explorerTab={{
            label: t('harness.fileExplorer.tabTitle'),
            active: activeFilePath === null,
            closable: canCloseExplorerTab(openFiles.length),
            onSelect: () => setActiveTab(WORKSPACE_EXPLORER_TAB),
            onClose: onClosePanel
          }}
          explorerContent={
            <FileExplorer
              workspacePath={workspacePath}
              isDarkMode={isDarkMode}
              colorBgContainer={colorBgContainer}
              colorText={colorText}
              colorTextTertiary={colorTextTertiary}
              onOpenFile={handleOpenFile}
              activeFilePath={activeFilePath}
              revealRequest={revealRequest}
              pendingByPath={changes.pendingCountByPath}
              pendingTotal={changes.pendingTotal}
              /* File count is the primary metric: pendingTotal counts "change records", which accumulates when one file changes repeatedly */
              pendingFiles={changes.pendingFiles}
              onKeepAllPending={() => void handleKeepAllPending()}
              fsEvent={fsEvent}
              onCreateEntry={handleCreateEntry}
              onRenameEntry={handleRenameEntry}
              onDeleteEntry={handleDeleteEntry}
              onRevealEntry={handleRevealEntry}
            />
          }
          isDarkMode={isDarkMode}
          colorBgContainer={colorBgContainer}
          colorText={colorText}
          colorTextSecondary={colorTextSecondary}
          colorTextTertiary={colorTextTertiary}
          onQuoteSelection={onQuoteSelection}
          pendingByPath={changes.pendingByPath}
          onCloseFile={handleCloseFile}
          onSelectFile={handleSelectFile}
          onContentChange={handleContentChange}
          onSaveFile={handleSaveFile}
          onChangeView={handleChangeView}
          onSelectChange={handleSelectChange}
          onKeepChanges={handleKeepChanges}
          onRevertChange={handleRevertChange}
          onApplyReview={handleApplyReview}
          onReloadFile={handleReloadFile}
          onSetMarkdownSource={handleSetMarkdownSource}
          onCloseOtherFiles={handleCloseOtherFiles}
          onCloseFilesToRight={handleCloseFilesToRight}
          onCloseAllFiles={handleCloseAllFiles}
          onReorderFiles={handleReorderFiles}
        />

        {/* "No default app" chooser, opened from openExternally */}
        <OpenWithModal
          open={openWithPath !== null}
          filePath={openWithPath}
          onClose={() => setOpenWithPath(null)}
        />
      </div>
    )
  }
)

WorkspacePanel.displayName = 'WorkspacePanel'

export default WorkspacePanel
