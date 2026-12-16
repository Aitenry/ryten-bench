import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { theme, App } from '@renderer/ui'
import type { Editor } from '@tiptap/react'
import { useMessage } from '@renderer/hooks/useMessage'
import { useTranslation } from '@renderer/i18n'
import { notesApi } from '../../api/notes'
import type {
  LibraryFolderRow,
  LibraryItemRow,
  LibraryRow,
  LibrarySnapshot,
  TodoItemRow
} from '../../../../shared/notes/types'
import TodoEditModal, { type TodoFormValues } from './todo/TodoEditModal'
import BreadcrumbBar, { type BreadcrumbItem } from './BreadcrumbBar'
import DocEditorPane, { type DocMeta } from './DocEditorPane'
import DocPropertiesModal from './DocPropertiesModal'
import TodoPane from './TodoPane'
import LibraryHome from './library/LibraryHome'
import LibrarySidebar from './library/LibrarySidebar'
import LibraryToolbar from './library/LibraryToolbar'
import {
  DeleteFolderDialog,
  FolderDialog,
  ManageLibrariesDialog,
  NewLibraryDialog
} from './library/LibraryDialogs'
import { useLibraryPrefs } from './library/useLibraryPrefs'
import {
  activeLibraryFromList,
  findEntryByItem,
  folderChain,
  parseLibraryTags,
  readStoredActiveLibraryId,
  storeActiveLibraryId
} from './library/library-types'
import { SkeletonDashboard, SkeletonGraph } from '@renderer/components/system/Skeleton'
import OutlinePanel from './OutlinePanel'
import GraphDetailPanel from './graph/GraphDetailPanel'
import type { Selection } from '../../types/notes'
import { consumePendingDocument } from '../../utils/notes/open-doc-request'
import { fetchAllTodoPages } from './todo-list-paging'
import { OPEN_LIBRARY_GRAPH_EVENT } from '../../providers/notes/build-progress'

const GraphView = lazy(() => import('./graph/GraphView'))

/** How long the create-document guard stays armed after a creation finishes (see handleNewDoc). */
const CREATE_COOLDOWN_MS = 500

type ItemSelection = { kind: 'doc'; docId: number } | { kind: 'todo'; todoId: number } | null

type FolderDialogState =
  | { mode: 'create'; parentId: number | null }
  | { mode: 'edit'; folder: LibraryFolderRow }

async function fetchAllTodos(): Promise<TodoItemRow[]> {
  const result = await fetchAllTodoPages((limit, offset) => notesApi.todoItems.getAll(limit, offset))
  if (result.truncated) {
    console.warn(
      `Todo list truncated after ${result.pages} pages (${result.items.length} rows); ` +
        'the page safety cap was reached.'
    )
  }
  return result.items
}

const NotesView: React.FC = () => {
  const { token } = theme.useToken()
  const { viewMessage } = useMessage()
  const { modal } = App.useApp()
  const { t } = useTranslation()

  /* ── Library data ── */
  const [libraries, setLibraries] = useState<LibraryRow[]>([])
  const [activeLibraryId, setActiveLibraryId] = useState<number | null>(null)
  const [snapshot, setSnapshot] = useState<LibrarySnapshot | null>(null)
  const [todos, setTodos] = useState<TodoItemRow[]>([])
  const [loading, setLoading] = useState(true)
  const activeLibraryIdRef = useRef<number | null>(null)
  activeLibraryIdRef.current = activeLibraryId

  /* ── Page / selection state ── */
  const [folderId, setFolderId] = useState<number | null>(null)
  const [selection, setSelection] = useState<ItemSelection>(null)
  const [graphScope, setGraphScope] = useState<{ folderId: number | null } | null>(null)
  const [graphDetailHost, setGraphDetailHost] = useState<HTMLDivElement | null>(null)
  const [libraryPrefs, updateLibraryPrefs] = useLibraryPrefs()
  const treeSearchRef = useRef<HTMLInputElement | null>(null)

  /* ── Dialogs ── */
  const [newLibraryOpen, setNewLibraryOpen] = useState(false)
  const [manageLibrariesOpen, setManageLibrariesOpen] = useState(false)
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<LibraryFolderRow | null>(null)
  const [folderDialog, setFolderDialog] = useState<FolderDialogState | null>(null)
  const [editTodo, setEditTodo] = useState<TodoItemRow | null>(null)
  const [editDocProps, setEditDocProps] = useState<{
    docId: number
    title: string
    summary: string | null
    tags: string | null
    image: string | null
  } | null>(null)
  const [todoRefreshKey, setTodoRefreshKey] = useState(0)

  /* ── Doc editor wiring ── */
  const [docEditor, setDocEditor] = useState<Editor | null>(null)
  const [docMeta, setDocMeta] = useState<DocMeta | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [todoEditor, setTodoEditor] = useState<Editor | null>(null)
  const [todoMeta, setTodoMeta] = useState<DocMeta | null>(null)
  const todoScrollRef = useRef<HTMLDivElement | null>(null)
  const [focusTitleDocId, setFocusTitleDocId] = useState<number | null>(null)
  const createDocLockRef = useRef(false)
  const snapshotRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  /* ── Panel widths (drag to resize) ── */
  const [treeWidth, setTreeWidth] = useState(288)
  const [outlineWidth, setOutlineWidth] = useState(248)
  const dragRef = useRef<{ type: 'tree' | 'outline'; startX: number; startW: number } | null>(null)

  const handleDragStart = useCallback(
    (type: 'tree' | 'outline') =>
      (e: React.MouseEvent): void => {
        e.preventDefault()
        dragRef.current = {
          type,
          startX: e.clientX,
          startW: type === 'tree' ? treeWidth : outlineWidth
        }
        document.body.classList.add('notes-resizing')
        const onMove = (ev: MouseEvent): void => {
          const drag = dragRef.current
          if (!drag) return
          const delta = ev.clientX - drag.startX
          if (drag.type === 'tree') {
            setTreeWidth(Math.min(420, Math.max(220, drag.startW + delta)))
          } else {
            setOutlineWidth(Math.min(420, Math.max(180, drag.startW - delta)))
          }
        }
        const onUp = (): void => {
          dragRef.current = null
          document.body.classList.remove('notes-resizing')
          window.removeEventListener('mousemove', onMove)
          window.removeEventListener('mouseup', onUp)
        }
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
      },
    [treeWidth, outlineWidth]
  )

  useEffect(() => {
    if (selection?.kind !== 'doc') setFocusTitleDocId(null)
    if (selection?.kind !== 'todo') {
      setTodoEditor(null)
      setTodoMeta(null)
    }
  }, [selection])

  useEffect(() => {
    return () => {
      if (snapshotRefreshTimerRef.current) clearTimeout(snapshotRefreshTimerRef.current)
    }
  }, [])

  // Build-progress notification click: open the graph for the requested library/folder scope.
  useEffect(() => {
    const onOpenGraphEvent = (event: Event): void => {
      const detail = (event as CustomEvent<{ scope?: { libraryId: number; folderId?: number | null } }>)
        .detail
      const scope = detail?.scope
      if (!scope) return
      void (async () => {
        if (scope.libraryId !== activeLibraryIdRef.current) {
          const nextSnapshot = await notesApi.library.snapshot(scope.libraryId)
          const libraryList = await notesApi.library.list()
          if (nextSnapshot) {
            setLibraries(libraryList)
            setActiveLibraryId(scope.libraryId)
            activeLibraryIdRef.current = scope.libraryId
            storeActiveLibraryId(scope.libraryId)
            setSnapshot(nextSnapshot)
          }
        }
        setSelection(null)
        setFolderId(scope.folderId ?? null)
        setGraphScope({ folderId: scope.folderId ?? null })
      })()
    }
    window.addEventListener(OPEN_LIBRARY_GRAPH_EVENT, onOpenGraphEvent)
    return () => window.removeEventListener(OPEN_LIBRARY_GRAPH_EVENT, onOpenGraphEvent)
  }, [])

  /* ── Data loading ── */
  const refreshActiveData = useCallback(async (libraryId?: number | null): Promise<void> => {
    try {
      const targetId = libraryId ?? activeLibraryIdRef.current
      const [libraryList, todoRows] = await Promise.all([notesApi.library.list(), fetchAllTodos()])
      const active = activeLibraryFromList(libraryList, targetId)
      if (!active) {
        setLibraries([])
        setActiveLibraryId(null)
        setSnapshot(null)
        setTodos(todoRows)
        return
      }
      const nextSnapshot = await notesApi.library.snapshot(active.id)
      setLibraries(libraryList)
      setActiveLibraryId(active.id)
      activeLibraryIdRef.current = active.id
      storeActiveLibraryId(active.id)
      setSnapshot(nextSnapshot)
      setTodos(todoRows)
    } catch (error) {
      console.error('Failed to load library data:', error)
    }
  }, [])

  const scheduleActiveRefresh = useCallback((): void => {
    if (snapshotRefreshTimerRef.current) clearTimeout(snapshotRefreshTimerRef.current)
    snapshotRefreshTimerRef.current = setTimeout(() => {
      snapshotRefreshTimerRef.current = null
      void refreshActiveData()
    }, 250)
  }, [refreshActiveData])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        // Wait for database readiness before querying the library (same warm-up guard as before).
        await window.api.systemSettings.getAll()
        if (cancelled) return
        const preferred = readStoredActiveLibraryId()
        await refreshActiveData(preferred)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [refreshActiveData])

  /* ── Cross-page handoff from chat deliverable cards ── */
  useEffect(() => {
    const pendingDocId = consumePendingDocument()
    if (pendingDocId === null) return
    void (async () => {
      try {
        const location = await notesApi.library.locateItem('doc', pendingDocId)
        if (location) {
          if (location.library_id !== activeLibraryIdRef.current) {
            const nextSnapshot = await notesApi.library.snapshot(location.library_id)
            const libraryList = await notesApi.library.list()
            setLibraries(libraryList)
            setActiveLibraryId(location.library_id)
            activeLibraryIdRef.current = location.library_id
            storeActiveLibraryId(location.library_id)
            setSnapshot(nextSnapshot)
          }
          setFolderId(location.folder_id)
        }
        setSelection((current) => current ?? { kind: 'doc', docId: pendingDocId })
      } catch (error) {
        console.error('Failed to resolve the pending document location:', error)
        setSelection((current) => current ?? { kind: 'doc', docId: pendingDocId })
      }
    })()
  }, [])

  /* ── Library switching / CRUD ── */
  const handleSwitchLibrary = useCallback(async (libraryId: number): Promise<void> => {
    if (libraryId === activeLibraryIdRef.current) return
    try {
      const [nextSnapshot, libraryList] = await Promise.all([
        notesApi.library.snapshot(libraryId),
        notesApi.library.list()
      ])
      if (!nextSnapshot) return
      setLibraries(libraryList)
      setActiveLibraryId(libraryId)
      activeLibraryIdRef.current = libraryId
      storeActiveLibraryId(libraryId)
      setSnapshot(nextSnapshot)
      setFolderId(null)
      setSelection(null)
      setGraphScope(null)
      setDocEditor(null)
      setDocMeta(null)
    } catch (error) {
      console.error('Failed to switch library:', error)
      viewMessage('library-switch', 'error', t('notes.library.loadFailed'))
    }
  }, [t, viewMessage])

  const handleCreateLibrary = useCallback(
    async (name: string): Promise<void> => {
      try {
        const newId = await notesApi.library.add({ name })
        setNewLibraryOpen(false)
        setManageLibrariesOpen(false)
        const [libraryList, nextSnapshot] = await Promise.all([
          notesApi.library.list(),
          notesApi.library.snapshot(newId)
        ])
        setLibraries(libraryList)
        setActiveLibraryId(newId)
        activeLibraryIdRef.current = newId
        storeActiveLibraryId(newId)
        setSnapshot(nextSnapshot)
        setFolderId(null)
        setSelection(null)
        setGraphScope(null)
        setDocEditor(null)
        setDocMeta(null)
        setTodos(await fetchAllTodos())
        viewMessage('library-create', 'success', t('notes.library.libraryCreated', { name }), 2)
      } catch (error) {
        console.error('Failed to create library:', error)
        viewMessage('library-create', 'error', t('notes.library.libraryCreateFailed'))
        throw error
      }
    },
    [t, viewMessage]
  )

  const handleDeleteLibrary = useCallback(
    (library: LibraryRow): void => {
      if (libraries.length <= 1) return
      modal.confirm({
        title: t('notes.library.deleteLibraryTitle', { name: library.name }),
        content: t('notes.library.deleteLibraryContent'),
        okText: t('common.action.delete'),
        okButtonProps: { danger: true },
        cancelText: t('common.action.cancel'),
        onOk: async () => {
          try {
            const deleted = await notesApi.library.delete(library.id)
            if (!deleted) return
            const libraryList = await notesApi.library.list()
            const nextActive = activeLibraryFromList(
              libraryList,
              library.id === activeLibraryIdRef.current ? null : activeLibraryIdRef.current
            )
            setLibraries(libraryList)
            if (nextActive) {
              setActiveLibraryId(nextActive.id)
              activeLibraryIdRef.current = nextActive.id
              storeActiveLibraryId(nextActive.id)
              setSnapshot(await notesApi.library.snapshot(nextActive.id))
              setTodos(await fetchAllTodos())
            }
            if (library.id === activeLibraryIdRef.current || !nextActive) {
              setFolderId(null)
              setSelection(null)
              setGraphScope(null)
              setDocEditor(null)
              setDocMeta(null)
            }
            viewMessage(
              'library-delete',
              'success',
              t('notes.library.libraryDeleted', { name: library.name }),
              2
            )
          } catch (error) {
            console.error('Failed to delete library:', error)
            viewMessage('library-delete', 'error', t('notes.library.libraryDeleteFailed'))
          }
        }
      })
    },
    [libraries.length, modal, t, viewMessage]
  )

  const handleRenameLibrary = useCallback(
    async (library: LibraryRow, name: string): Promise<void> => {
      try {
        const updated = await notesApi.library.update(library.id, { name })
        if (!updated) return
        await refreshActiveData(
          library.id === activeLibraryIdRef.current ? library.id : activeLibraryIdRef.current
        )
        viewMessage(
          'library-rename',
          'success',
          t('notes.library.libraryUpdated', { name }),
          2
        )
      } catch (error) {
        console.error('Failed to rename library:', error)
        viewMessage('library-rename', 'error', t('notes.library.libraryUpdateFailed'))
      }
    },
    [refreshActiveData, t, viewMessage]
  )

  /* ── Navigation ── */
  const handleRoot = useCallback((): void => {
    setSelection(null)
    setFolderId(null)
    setGraphScope(null)
  }, [])

  const handleOpenFolder = useCallback((nextFolderId: number): void => {
    setSelection(null)
    setFolderId(nextFolderId)
    setGraphScope(null)
  }, [])

  const handleOpenEntry = useCallback((entry: LibraryItemRow): void => {
    setFolderId(entry.folder_id)
    setGraphScope(null)
    if (entry.kind === 'doc') setSelection({ kind: 'doc', docId: entry.item_id })
    else setSelection({ kind: 'todo', todoId: entry.item_id })
  }, [])

  const handleOpenGraph = useCallback((targetFolderId: number | null): void => {
    setSelection(null)
    setFolderId(targetFolderId)
    setGraphScope({ folderId: targetFolderId })
  }, [])

  const handleGraphOpenDoc = useCallback(
    async (docId: number): Promise<void> => {
      try {
        const location = await notesApi.library.locateItem('doc', docId)
        if (location) setFolderId(location.folder_id)
      } catch {
        // Open the document even when its location lookup fails.
      }
      setGraphScope(null)
      setSelection({ kind: 'doc', docId })
    },
    []
  )

  /* ── Create content ── */
  const handleNewDoc = useCallback(
    async (targetFolderId: number | null = folderId): Promise<void> => {
      if (createDocLockRef.current) return
      createDocLockRef.current = true
      const libraryId = activeLibraryIdRef.current
      if (libraryId == null) {
        createDocLockRef.current = false
        return
      }
      const messageKey = 'notes-new-doc'
      try {
        viewMessage(messageKey, 'loading', t('notes.doc.creating'))
        const docId = await notesApi.library.createDoc({
          libraryId,
          folderId: targetFolderId,
          title: t('notes.doc.untitled'),
          summary: null,
          tags: null,
          content: ''
        })
        viewMessage(messageKey, 'success', t('notes.doc.createSuccess'), 1)
        await refreshActiveData(libraryId)
        setFolderId(targetFolderId)
        setSelection({ kind: 'doc', docId })
        setFocusTitleDocId(docId)
      } catch (error) {
        console.error('Failed to create doc:', error)
        viewMessage(messageKey, 'error', t('notes.doc.createFailed'))
      } finally {
        window.setTimeout(() => {
          createDocLockRef.current = false
        }, CREATE_COOLDOWN_MS)
      }
    },
    [folderId, refreshActiveData, t, viewMessage]
  )

  const handleNewTodo = useCallback(
    async (targetFolderId: number | null = folderId): Promise<void> => {
      const libraryId = activeLibraryIdRef.current
      if (libraryId == null) return
      const messageKey = 'notes-new-todo'
      try {
        viewMessage(messageKey, 'loading', t('notes.todo.creating'))
        const todoId = await notesApi.library.createTodo({
          libraryId,
          folderId: targetFolderId,
          title: t('notes.todo.untitled'),
          content: ''
        })
        viewMessage(messageKey, 'success', t('notes.todo.createSuccess'), 2)
        await refreshActiveData(libraryId)
        setFolderId(targetFolderId)
        setSelection({ kind: 'todo', todoId })
      } catch (error) {
        console.error('Failed to create todo:', error)
        viewMessage(messageKey, 'error', t('notes.todo.createFailed'))
      }
    },
    [folderId, refreshActiveData, t, viewMessage]
  )

  /* ── Folder CRUD ── */
  const handleFolderDialogSave = useCallback(
    async (values: {
      name: string
      summary: string | null
      tags: string[]
    }): Promise<void> => {
      const libraryId = activeLibraryIdRef.current
      if (!folderDialog || libraryId == null) return
      const tags = values.tags.length > 0 ? JSON.stringify(values.tags) : null
      try {
        if (folderDialog.mode === 'create') {
          const newFolderId = await notesApi.library.addFolder({
            libraryId,
            parentId: folderDialog.parentId,
            name: values.name,
            summary: values.summary,
            tags
          })
          await refreshActiveData(libraryId)
          setSelection(null)
          setFolderId(newFolderId)
          viewMessage('folder-create', 'success', t('notes.library.folderCreated', { name: values.name }), 2)
        } else {
          await notesApi.library.updateFolder(folderDialog.folder.id, {
            name: values.name,
            summary: values.summary,
            tags
          })
          await refreshActiveData(libraryId)
          viewMessage('folder-rename', 'success', t('notes.library.folderUpdated'), 2)
        }
        setFolderDialog(null)
      } catch (error) {
        console.error('Failed to save folder:', error)
        viewMessage('folder-save', 'error', t('notes.library.folderSaveFailed'))
        throw error
      }
    },
    [folderDialog, refreshActiveData, t, viewMessage]
  )

  const handleDeleteFolder = useCallback(
    (folder: LibraryFolderRow): void => {
      setDeleteFolderTarget(folder)
    },
    []
  )

  const handleDeleteFolderConfirm = useCallback(
    async (deleteContents: boolean): Promise<boolean> => {
      const folder = deleteFolderTarget
      if (!folder) return false
      try {
        const deleted = await notesApi.library.deleteFolder(folder.id, { deleteContents })
        if (!deleted) {
          viewMessage('folder-delete', 'error', t('notes.library.folderDeleteFailed'))
          return false
        }
        const foldersBefore = snapshot?.folders ?? []
        const inSubtree = (id: number | null): boolean => {
          let current = id
          const seen = new Set<number>()
          while (current != null && !seen.has(current)) {
            seen.add(current)
            if (current === folder.id) return true
            current = foldersBefore.find((item) => item.id === current)?.parent_id ?? null
          }
          return false
        }
        if (deleteContents) {
          setSelection((previous) => {
            if (!previous) return previous
            const entry = snapshot?.entries.find((item) =>
              previous.kind === 'doc'
                ? item.kind === 'doc' && item.item_id === previous.docId
                : item.kind === 'todo' && item.item_id === previous.todoId
            )
            return entry && inSubtree(entry.folder_id) ? null : previous
          })
          setFolderId((current) => (inSubtree(current) ? folder.parent_id : current))
        } else {
          setFolderId((current) => (current === folder.id ? folder.parent_id : current))
        }
        const libraryId = activeLibraryIdRef.current
        await refreshActiveData(libraryId)
        viewMessage(
          'folder-delete',
          'success',
          t(
            deleteContents
              ? 'notes.library.folderDeletedWithContents'
              : 'notes.library.folderDeleted',
            { name: folder.name }
          ),
          2
        )
        setDeleteFolderTarget(null)
        return true
      } catch (error) {
        console.error('Failed to delete folder:', error)
        viewMessage('folder-delete', 'error', t('notes.library.folderDeleteFailed'))
        return false
      }
    },
    [deleteFolderTarget, snapshot, refreshActiveData, t, viewMessage]
  )

  /* ── Item deletion / todo updates ── */
  const handleDeleteEntry = useCallback(
    (entry: LibraryItemRow): void => {
      const isTodo = entry.kind === 'todo'
      modal.confirm({
        title: isTodo
          ? t('notes.todo.deleteTitle')
          : t('notes.doc.deleteTitle', { name: entry.title }),
        content: t('common.message.irreversible'),
        okText: t('common.action.delete'),
        okButtonProps: { danger: true },
        cancelText: t('common.action.cancel'),
        onOk: async () => {
          const messageKey = isTodo ? 'notes-delete-todo' : 'notes-delete-doc'
          try {
            viewMessage(messageKey, 'loading', t('common.action.deleting'))
            if (isTodo) await notesApi.todoItems.delete(entry.item_id)
            else await notesApi.docs.delete(entry.item_id)
            viewMessage(messageKey, 'success', t('common.action.deleteSuccess'), 2)
            setSelection((current) => {
              if (current?.kind === 'doc' && !isTodo && current.docId === entry.item_id) return null
              if (current?.kind === 'todo' && isTodo && current.todoId === entry.item_id) return null
              return current
            })
            if (isTodo) setTodoRefreshKey((key) => key + 1)
            await refreshActiveData(activeLibraryIdRef.current)
          } catch (error) {
            console.error('Failed to delete item:', error)
            viewMessage(messageKey, 'error', t('common.action.deleteFailed'))
          }
        }
      })
    },
    [modal, refreshActiveData, t, viewMessage]
  )

  const handleEditEntryProperties = useCallback(
    async (entry: LibraryItemRow): Promise<void> => {
      const messageKey = 'notes-edit-properties'
      try {
        if (entry.kind === 'todo') {
          const rows = await notesApi.todoItems.getById(entry.item_id)
          if (!rows.length) {
            viewMessage(messageKey, 'error', t('notes.todo.notFound'))
            return
          }
          setEditTodo(rows[0])
          return
        }
        const doc = await notesApi.docs.getById(entry.item_id)
        if (!doc) {
          viewMessage(messageKey, 'error', t('notes.doc.notFound'))
          return
        }
        setEditDocProps({
          docId: doc.id,
          title: doc.title,
          summary: doc.summary,
          tags: doc.tags,
          image: doc.image
        })
      } catch (error) {
        console.error('Failed to load item properties:', error)
        viewMessage(messageKey, 'error', t('common.action.updateFailed'))
      }
    },
    [t, viewMessage]
  )

  const handleDocPropsSave = useCallback(
    async (data: { image: string | null; summary: string | null; tags: string[] }): Promise<void> => {
      const target = editDocProps
      if (!target) return
      const messageKey = 'doc-card-props'
      try {
        await notesApi.docs.update(target.docId, {
          summary: data.summary,
          tags: data.tags.length > 0 ? JSON.stringify(data.tags) : null,
          image: data.image
        })
        viewMessage(messageKey, 'success', t('notes.doc.propsSaved'), 2)
        setEditDocProps(null)
        await refreshActiveData(activeLibraryIdRef.current)
      } catch (error) {
        console.error('Failed to save doc properties:', error)
        viewMessage(messageKey, 'error', t('notes.doc.propsSaveFailed'))
      }
    },
    [editDocProps, refreshActiveData, t, viewMessage]
  )

  const setTodoStatus = useCallback(
    async (todoId: number, status: number): Promise<void> => {
      const messageKey = 'notes-todo-status'
      try {
        viewMessage(messageKey, 'loading', t('notes.todo.updatingStatus'))
        await notesApi.todoItems.update(todoId, { status })
        viewMessage(
          messageKey,
          'success',
          status === 2
            ? t('notes.status.done')
            : status === 1
              ? t('notes.todo.markedDoing')
              : t('notes.todo.reactivated'),
          2
        )
        await refreshActiveData(activeLibraryIdRef.current)
        setTodoRefreshKey((key) => key + 1)
      } catch (error) {
        console.error('Failed to update todo status:', error)
        viewMessage(messageKey, 'error', t('notes.todo.statusUpdateFailed'))
      }
    },
    [refreshActiveData, t, viewMessage]
  )

  const handleEditTodoSave = useCallback(
    async (values: TodoFormValues): Promise<void> => {
      if (!editTodo) return
      const messageKey = 'notes-edit-todo'
      try {
        viewMessage(messageKey, 'loading', t('notes.todo.saving'))
        await notesApi.todoItems.update(editTodo.id, {
          title: values.title,
          due_date: values.due_date,
          priority: values.priority,
          status: values.status,
          summary: values.summary,
          tags: values.tags.length > 0 ? JSON.stringify(values.tags) : null,
          image: values.image
        })
        viewMessage(messageKey, 'success', t('notes.todo.updated'), 2)
        setEditTodo(null)
        await refreshActiveData(activeLibraryIdRef.current)
        setTodoRefreshKey((key) => key + 1)
      } catch (error) {
        console.error('Failed to update todo:', error)
        viewMessage(messageKey, 'error', t('notes.todo.saveFailed'))
      }
    },
    [editTodo, refreshActiveData, t, viewMessage]
  )

  /* ── Editor callbacks ── */
  const handleDocSaved = useCallback(
    (docId: number, title: string): void => {
      setSnapshot((current) => {
        if (!current) return current
        return {
          ...current,
          entries: current.entries.map((entry) =>
            entry.kind === 'doc' && entry.item_id === docId
              ? { ...entry, title, updated_at: new Date().toISOString() }
              : entry
          )
        }
      })
      // Cover/summary/word-count edits are persisted asynchronously; refresh the card snapshot after idle.
      scheduleActiveRefresh()
    },
    [scheduleActiveRefresh]
  )

  const handleTodoTitleSaved = useCallback(
    (todoId: number, title: string): void => {
      setSnapshot((current) => {
        if (!current) return current
        return {
          ...current,
          entries: current.entries.map((entry) =>
            entry.kind === 'todo' && entry.item_id === todoId
              ? { ...entry, title, updated_at: new Date().toISOString() }
              : entry
          )
        }
      })
      setTodos((prev) => prev.map((todo) => (todo.id === todoId ? { ...todo, title } : todo)))
      scheduleActiveRefresh()
    },
    [scheduleActiveRefresh]
  )

  /* ── Breadcrumbs ── */
  const breadcrumbItems = useMemo((): BreadcrumbItem[] => {
    const libraryName =
      snapshot?.library.name ??
      libraries.find((library) => library.id === activeLibraryId)?.name ??
      t('notes.term.library')
    const items: BreadcrumbItem[] = [{ label: libraryName, onClick: handleRoot }]
    const folders = snapshot?.folders ?? []
    let contextFolderId: number | null = folderId
    if (graphScope) contextFolderId = graphScope.folderId
    let selectedEntry: LibraryItemRow | null = null
    if (selection?.kind === 'doc') {
      selectedEntry = findEntryByItem(snapshot?.entries ?? [], 'doc', selection.docId)
    } else if (selection?.kind === 'todo') {
      selectedEntry = findEntryByItem(snapshot?.entries ?? [], 'todo', selection.todoId)
    }
    if (selectedEntry) contextFolderId = selectedEntry.folder_id

    if (contextFolderId != null) {
      for (const folder of folderChain(folders, contextFolderId)) {
        items.push({ label: folder.name, onClick: () => handleOpenFolder(folder.id) })
      }
    }
    if (selection?.kind === 'doc') {
      items.push({
        label:
          selectedEntry?.title ??
          t('notes.breadcrumb.docWithId', { id: selection.docId })
      })
    } else if (selection?.kind === 'todo') {
      items.push({
        label:
          selectedEntry?.title ??
          t('notes.breadcrumb.todoWithId', { id: selection.todoId })
      })
    } else if (graphScope) {
      items.push({ label: t('notes.library.graphBreadcrumb') })
    }
    return items
  }, [
    snapshot,
    libraries,
    activeLibraryId,
    folderId,
    selection,
    graphScope,
    t,
    handleRoot,
    handleOpenFolder
  ])

  const renderCenter = (): React.ReactNode => {
    if (loading) return <SkeletonDashboard />
    if (!snapshot) {
      return (
        <div className="notes-lib-view">
          <div className="notes-lib-inner">
            <div className="notes-lib-tree-empty">{t('notes.library.loadFailed')}</div>
          </div>
        </div>
      )
    }
    if (graphScope) {
      const folders = snapshot.folders
      const chain = graphScope.folderId != null ? folderChain(folders, graphScope.folderId) : []
      const title = [snapshot.library.name, ...chain.map((folder) => folder.name)].join(' / ')
      return (
        <Suspense fallback={<SkeletonGraph />}>
          <GraphView
            libraryId={snapshot.library.id}
            folderId={graphScope.folderId}
            title={title}
            detailHost={graphDetailHost}
            onBack={() =>
              graphScope.folderId != null
                ? handleOpenFolder(graphScope.folderId)
                : handleRoot()
            }
            onOpenDocInEditor={(docId) => void handleGraphOpenDoc(docId)}
          />
        </Suspense>
      )
    }
    if (!selection) {
      return (
        <LibraryHome
          snapshot={snapshot}
          folderId={folderId}
          prefs={libraryPrefs}
          onCreateDoc={(targetFolderId) => void handleNewDoc(targetFolderId)}
          onCreateTodo={(targetFolderId) => void handleNewTodo(targetFolderId)}
          onCreateFolder={(parentId) => setFolderDialog({ mode: 'create', parentId })}
          onOpenFolder={handleOpenFolder}
          onOpenEntry={handleOpenEntry}
          onEditEntryProperties={(entry) => void handleEditEntryProperties(entry)}
          onDeleteEntry={handleDeleteEntry}
          onSetTodoStatus={(entry, status) => void setTodoStatus(entry.item_id, status)}
          onEditFolder={(folder) => setFolderDialog({ mode: 'edit', folder })}
          onDeleteFolder={handleDeleteFolder}
          onOpenGraph={handleOpenGraph}
        />
      )
    }
    if (selection.kind === 'doc') {
      return (
        <DocEditorPane
          key={selection.docId}
          docId={selection.docId}
          onSaved={handleDocSaved}
          onMetaChange={setDocMeta}
          onEditorReady={setDocEditor}
          scrollRef={scrollRef}
          autofocusTitle={focusTitleDocId === selection.docId}
        />
      )
    }
    return (
      <TodoPane
        key={selection.todoId}
        todoId={selection.todoId}
        allTodos={todos}
        reloadToken={todoRefreshKey}
        onSetStatus={(todo, status) => setTodoStatus(todo.id, status)}
        onOpenProperties={setEditTodo}
        onTitleSaved={handleTodoTitleSaved}
        onEditorReady={setTodoEditor}
        onMetaChange={setTodoMeta}
        scrollRef={todoScrollRef}
      />
    )
  }

  const toolbarActions = (
    <LibraryToolbar
      prefs={libraryPrefs}
      onChange={updateLibraryPrefs}
      showViewMenu
      onNewDoc={() => void handleNewDoc(folderId)}
      onNewTodo={() => void handleNewTodo(folderId)}
      onNewFolder={() => setFolderDialog({ mode: 'create', parentId: folderId })}
      onManageLibraries={() => setManageLibrariesOpen(true)}
      onRefresh={() => void refreshActiveData()}
      onOpenGraph={() => handleOpenGraph(null)}
    />
  )

  const sidebarSelection: Selection = selection

  return (
    <div
      className="notes-lib-shell"
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        background: 'transparent',
        boxSizing: 'border-box',
        minHeight: 0
      }}
    >
      <LibrarySidebar
        width={treeWidth}
        libraries={libraries}
        activeLibraryId={activeLibraryId}
        snapshot={snapshot}
        selection={sidebarSelection}
        currentFolderId={folderId}
        searchInputRef={treeSearchRef}
        onSwitchLibrary={(id) => void handleSwitchLibrary(id)}
        onOpenNewLibrary={() => setNewLibraryOpen(true)}
        onOpenManageLibraries={() => setManageLibrariesOpen(true)}
        onOpenFolder={handleOpenFolder}
        onOpenEntry={handleOpenEntry}
        onNewDoc={(targetFolderId) => void handleNewDoc(targetFolderId)}
        onNewTodo={(targetFolderId) => void handleNewTodo(targetFolderId)}
        onNewFolder={(parentId) => setFolderDialog({ mode: 'create', parentId })}
        onDeleteFolder={handleDeleteFolder}
        onDeleteEntry={handleDeleteEntry}
        onSetTodoStatus={(entry, status) => void setTodoStatus(entry.item_id, status)}
        onOpenGraph={handleOpenGraph}
      />
      <div className="notes-col-resizer" onMouseDown={handleDragStart('tree')} />

      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          background: token.colorBgContainer,
          overflow: 'hidden'
        }}
      >
        <BreadcrumbBar items={breadcrumbItems} actions={toolbarActions} />
        {renderCenter()}
      </div>

      {graphScope && (
        <>
          <div className="notes-col-resizer" onMouseDown={handleDragStart('outline')} />
          <GraphDetailPanel width={outlineWidth} bodyRef={setGraphDetailHost} />
        </>
      )}
      {selection?.kind === 'doc' && docEditor && (
        <>
          <div className="notes-col-resizer" onMouseDown={handleDragStart('outline')} />
          <OutlinePanel
            key={selection.docId}
            width={outlineWidth}
            editor={docEditor}
            scrollRef={scrollRef}
            meta={docMeta ?? undefined}
          />
        </>
      )}
      {selection?.kind === 'todo' && todoEditor && (
        <>
          <div className="notes-col-resizer" onMouseDown={handleDragStart('outline')} />
          <OutlinePanel
            key={`todo-${selection.todoId}`}
            width={outlineWidth}
            editor={todoEditor}
            scrollRef={todoScrollRef}
            meta={todoMeta ?? undefined}
          />
        </>
      )}

      <NewLibraryDialog
        open={newLibraryOpen}
        onCancel={() => setNewLibraryOpen(false)}
        onCreate={handleCreateLibrary}
      />
      <ManageLibrariesDialog
        open={manageLibrariesOpen}
        libraries={libraries}
        activeLibraryId={activeLibraryId}
        onCancel={() => setManageLibrariesOpen(false)}
        onSelect={(id) => {
          setManageLibrariesOpen(false)
          void handleSwitchLibrary(id)
        }}
        onDeleteLibrary={handleDeleteLibrary}
        onRenameLibrary={handleRenameLibrary}
      />
      <FolderDialog
        key={
          folderDialog
            ? folderDialog.mode === 'edit'
              ? `edit-${folderDialog.folder.id}`
              : `create-${folderDialog.parentId ?? 'root'}`
            : 'closed'
        }
        open={folderDialog !== null}
        mode={folderDialog?.mode ?? 'create'}
        initialName={folderDialog?.mode === 'edit' ? folderDialog.folder.name : ''}
        initialSummary={
          folderDialog?.mode === 'edit' ? (folderDialog.folder.summary ?? '') : ''
        }
        initialTags={
          folderDialog?.mode === 'edit' ? parseLibraryTags(folderDialog.folder.tags) : []
        }
        onCancel={() => setFolderDialog(null)}
        onSave={handleFolderDialogSave}
      />
      <DeleteFolderDialog
        open={deleteFolderTarget !== null}
        folderName={deleteFolderTarget?.name ?? ''}
        onCancel={() => setDeleteFolderTarget(null)}
        onConfirm={handleDeleteFolderConfirm}
      />
      <TodoEditModal
        editModalOpen={editTodo !== null}
        currentTodo={editTodo}
        currentCover={
          editTodo
            ? (snapshot?.entries.find(
                (entry) => entry.kind === 'todo' && entry.item_id === editTodo.id
              )?.cover ?? null)
            : null
        }
        onEditClose={() => setEditTodo(null)}
        onEditSave={handleEditTodoSave}
      />
      <DocPropertiesModal
        open={editDocProps !== null}
        doc={
          editDocProps
            ? {
                title: editDocProps.title,
                summary: editDocProps.summary,
                tags: editDocProps.tags,
                image: editDocProps.image
              }
            : null
        }
        onClose={() => setEditDocProps(null)}
        onSave={handleDocPropsSave}
      />
    </div>
  )
}

export default NotesView
