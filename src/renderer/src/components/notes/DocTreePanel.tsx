import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { theme, Tooltip, Empty, Dropdown, Modal, Input, App } from '@renderer/ui'
import { SkeletonBlock } from '@renderer/components/system/Skeleton'
import type { MenuProps } from '@renderer/ui'
import {
  RiFileTextLine,
  RiCheckboxCircleLine,
  RiBook2Line,
  RiArchiveStackLine,
  RiFolder2Line,
  RiAddLine,
  RiSearchLine,
  RiArrowRightSLine,
  RiTodoLine,
  RiPlayCircleLine,
  RiCheckboxBlankCircleLine,
  RiPlayLine,
  RiCheckLine,
  RiRefreshLine,
  RiMore2Line,
  RiDeleteBinLine,
  RiEditLine,
  RiInboxArchiveLine,
  RiFolderAddLine,
  RiFileAddLine,
  RiFolderTransferLine,
  RiExternalLinkLine,
  RiUpload2Line,
  RiMindMap
} from '@remixicon/react'
import { useMessage } from '@renderer/hooks/useMessage'
import { useTranslation } from '@renderer/i18n'
import { notesApi } from '../../api/notes'
import type {
  DocListItem,
  TodoItemRow,
  WikiDirectoryRow,
  WikiRow
} from '../../../../shared/notes/types'
import type { Selection } from '../../types/notes'
import { directoryAncestorIds, toDocSource } from '../../utils/notes/doc-location'

/* ──────────── Internal types ──────────── */

interface WikiTreeData {
  dirs: WikiDirectoryRow[]
  /** Document ids under a directory (titles are resolved live from docs and update after saving) */
  notesByDir: Map<number, number[]>
}

/** Todo status is only used for colors; display names come from i18n keys (notes.status.*) */
const TODO_STATUS_META: Record<number, { color: string }> = {
  0: { color: '#1677ff' },
  1: { color: '#fa8c16' },
  2: { color: '#52c41a' }
}

/* ──────────── Indent grid ──────────── */

/** Indent per level (px) */
const INDENT_STEP = 16
/** Lead arrow slot 18 + inline gap 6: rows with an arrow (or arrow placeholder) place icons in the
 *  column at "row left padding + 24" */
const LEAD_SLOT = 24

/* ──────────── Props ──────────── */

export interface DocTreePanelProps {
  /** Unarchived documents (shown in the document-library section) */
  docs: DocListItem[]
  /** All documents (title resolution and search inside the tree) */
  allDocs: DocListItem[]
  todos: TodoItemRow[]
  wikis: WikiRow[]
  selection: Selection
  onSelect: (selection: Selection) => void
  onCreateDoc: () => void
  onCreateTodo: () => void
  onCreateWiki: () => void
  /** Edit a wiki (⋯ menu) */
  onEditWiki: (wiki: WikiRow) => void
  /** Delete a wiki (⋯ menu) */
  onDeleteWiki: (wiki: WikiRow) => void
  /** Open the wiki graph view (⋯ menu) */
  onOpenGraph: (wiki: WikiRow) => void
  /** Open the graph subgraph of a single document (⋯ menu) */
  onOpenDocGraph: (wikiId: number, docId: number) => void
  /** Delete a document (⋯ menu) */
  onDeleteDoc: (doc: DocListItem) => void
  /** Edit todo metadata (todo row ⋯ menu → dialog) */
  onEditTodo: (todo: TodoItemRow) => void
  /** Delete a todo (todo row ⋯ menu) */
  onDeleteTodo: (todo: TodoItemRow) => void
  /** Todo status transition (todo row ⋯ menu: start / complete / reactivate) */
  onSetTodoStatus: (todo: TodoItemRow, status: number) => void
  /** Archive a document (⋯ menu) */
  onArchiveDoc: (doc: DocListItem) => void
  /** Create a document inside a directory (⋯ menu) */
  onCreateDocInDirectory: (
    directoryId: number,
    context?: { wikiId: number; dirName: string }
  ) => void
  /** Import a local file as a document into a directory (⋯ menu) */
  onImportDocToDirectory?: (
    directoryId: number,
    context?: { wikiId: number; dirName: string }
  ) => void
  /** Notify the parent to refresh the document list after directory/document links change
   *  (directory deleted, document removed from directory) */
  onDocsChanged?: () => void
  /** Incremented after data changes; refreshes expanded wiki trees while keeping expansion state */
  refreshKey?: number
  /** Panel width (drag-resizable) */
  width?: number
}

/* ──────────── Component ──────────── */

const DocTreePanel: React.FC<DocTreePanelProps> = ({
  docs,
  allDocs,
  todos,
  wikis,
  selection,
  onSelect,
  onCreateDoc,
  onCreateTodo,
  onCreateWiki,
  onEditWiki,
  onDeleteWiki,
  onOpenGraph,
  onOpenDocGraph,
  onDeleteDoc,
  onEditTodo,
  onDeleteTodo,
  onSetTodoStatus,
  onArchiveDoc,
  onCreateDocInDirectory,
  onImportDocToDirectory,
  onDocsChanged,
  refreshKey = 0,
  width = 252
}) => {
  const { token } = theme.useToken()
  const { viewMessage } = useMessage()
  const { modal } = App.useApp()
  const { t } = useTranslation()

  const [search, setSearch] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)
  /** Full-text/semantic hits for the search box (title-only local filtering stays as a fallback). */
  const [hybridHits, setHybridHits] = useState<
    Array<{ docId: number; title: string; snippet: string; score: number }>
  >([])
  const [hybridLoading, setHybridLoading] = useState(false)
  /**
   * True when the hybrid search's keyword (SQL) leg failed and only semantic results are available.
   * The IPC promise still resolves, so without this flag a degraded search looks like "No matches"
   * (SEARCH-02).
   */
  const [searchDegraded, setSearchDegraded] = useState(false)
  const [sectionOpen, setSectionOpen] = useState<Record<string, boolean>>({
    docs: true,
    todos: true,
    wikis: true
  })
  const [expandedWikis, setExpandedWikis] = useState<Set<number>>(new Set())
  const [expandedDirs, setExpandedDirs] = useState<Set<number>>(new Set())
  const [treeCache, setTreeCache] = useState<Record<number, WikiTreeData>>({})
  const [loadingWikis, setLoadingWikis] = useState<Set<number>>(new Set())

  /* ── Directory edit dialog ── */
  const [dirModalOpen, setDirModalOpen] = useState(false)
  const [dirModalTitle, setDirModalTitle] = useState(t('notes.dir.create'))
  const [dirName, setDirName] = useState(t('notes.dir.defaultName'))
  const [dirTarget, setDirTarget] = useState<{
    wikiId: number
    parent: WikiDirectoryRow | null
  } | null>(null)
  const [editingDir, setEditingDir] = useState<WikiDirectoryRow | null>(null)
  const [dirSaving, setDirSaving] = useState(false)

  const docTitle = useCallback(
    (docId: number): string =>
      allDocs.find((d) => d.id === docId)?.title ?? t('notes.doc.titleWithId', { id: docId }),
    [allDocs, t]
  )

  /* ── Load / refresh the wiki directory tree ── */
  const treeCacheRef = useRef(treeCache)
  treeCacheRef.current = treeCache
  /** Force-refresh requests received while loading (auto-replayed after the current load finishes,
   *  so they are not silently swallowed by the loading guard) */
  const pendingForceRef = useRef(new Set<number>())
  const loadWikiTree = useCallback(
    async (wikiId: number, force = false) => {
      if (treeCache[wikiId] && !force) return
      if (loadingWikis.has(wikiId)) {
        // Fix: a force refresh received while loading (after creating/renaming a directory) used to be
        // silently dropped — record it for retry
        if (force) pendingForceRef.current.add(wikiId)
        return
      }
      setLoadingWikis((prev) => new Set(prev).add(wikiId))
      try {
        const dirs = await notesApi.wikis.getDirectories(wikiId)
        const notesByDir = new Map<number, number[]>()
        for (const dir of dirs) {
          const notes = await notesApi.wikis.getNotesByDirectory(dir.id)
          notesByDir.set(
            dir.id,
            notes.map((n) => n.doc_id)
          )
        }
        /* First load: expand all directories; refresh: expand only newly added directories,
           preserving the user's collapse state */
        const oldIds = new Set((treeCacheRef.current[wikiId]?.dirs ?? []).map((d) => d.id))
        const newIds = dirs.filter((d) => !oldIds.has(d.id)).map((d) => d.id)
        setTreeCache((prev) => ({ ...prev, [wikiId]: { dirs, notesByDir } }))
        if (newIds.length > 0) {
          setExpandedDirs((p) => {
            const next = new Set(p)
            newIds.forEach((id) => next.add(id))
            return next
          })
        }
      } catch (error) {
        console.error('Failed to load wiki tree:', error)
      } finally {
        setLoadingWikis((prev) => {
          const next = new Set(prev)
          next.delete(wikiId)
          return next
        })
        if (pendingForceRef.current.delete(wikiId)) {
          loadWikiTreeRef.current(wikiId, true).then()
        }
      }
    },
    [treeCache, loadingWikis]
  )

  /* Data changed: reload only the expanded wikis that still exist.
     Note: this effect must depend only on refreshKey, never on loadWikiTree —
     otherwise every treeCache update rebuilds loadWikiTree, retriggering the effect and forming an
     infinite request loop with the force reloads that freezes the UI. */
  const loadWikiTreeRef = useRef(loadWikiTree)
  loadWikiTreeRef.current = loadWikiTree
  const expandedWikisRef = useRef<Set<number>>(new Set())
  expandedWikisRef.current = expandedWikis
  useEffect(() => {
    if (refreshKey <= 0) return
    const aliveIds = new Set(wikis.map((w) => w.id))
    /* Drop leftover expansion state for deleted wikis */
    setExpandedWikis((prev) => {
      const next = new Set([...prev].filter((id) => aliveIds.has(id)))
      return next.size === prev.size ? prev : next
    })
    ;[...expandedWikisRef.current].forEach((wikiId) => {
      if (aliveIds.has(wikiId)) {
        loadWikiTreeRef.current(wikiId, true).then()
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  /* A document opened from outside the tree (chat deliverable card, search row) carries its archive
     directory as the selection source: expand that knowledge base and load its subtree so the
     selected row is actually visible instead of the document only appearing as a library document. */
  useEffect(() => {
    if (selection?.kind !== 'doc' || !selection.source) return
    const wikiId = selection.source.wikiId
    if (!expandedWikisRef.current.has(wikiId)) {
      setExpandedWikis((prev) => {
        if (prev.has(wikiId)) return prev
        const next = new Set(prev)
        next.add(wikiId)
        return next
      })
    }
    if (!treeCacheRef.current[wikiId]) {
      loadWikiTreeRef.current(wikiId).then()
    }
  }, [selection])

  /* The wiki subtree loads asynchronously: expand the selected directory's ancestors as soon as the
     data arrives, preserving any directories the user already expanded. */
  useEffect(() => {
    if (selection?.kind !== 'doc' || !selection.source) return
    const { wikiId, dirId } = selection.source
    if (dirId == null) return
    const dirs = treeCache[wikiId]?.dirs
    if (!dirs) return
    const chain = directoryAncestorIds(dirs, dirId)
    if (chain.length === 0) return
    setExpandedDirs((prev) => {
      const missing = chain.filter((id) => !prev.has(id))
      if (missing.length === 0) return prev
      const next = new Set(prev)
      missing.forEach((id) => next.add(id))
      return next
    })
  }, [selection, treeCache])

  const toggleWiki = useCallback(
    (wikiId: number) => {
      // Fix: network loading was moved out of the setState updater (updaters must stay pure;
      // StrictMode's double invocation triggered loadWikiTree twice, causing duplicate requests)
      const willExpand = !expandedWikisRef.current.has(wikiId)
      setExpandedWikis((prev) => {
        const next = new Set(prev)
        if (next.has(wikiId)) {
          next.delete(wikiId)
        } else {
          next.add(wikiId)
        }
        return next
      })
      if (willExpand) {
        loadWikiTree(wikiId).then()
      }
    },
    [loadWikiTree]
  )

  const toggleDir = useCallback((dirId: number) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(dirId)) next.delete(dirId)
      else next.add(dirId)
      return next
    })
  }, [])

  /* ── Directory CRUD ── */
  const openCreateDir = useCallback(
    (wikiId: number, parent: WikiDirectoryRow | null) => {
      setEditingDir(null)
      setDirTarget({ wikiId, parent })
      setDirName(t('notes.dir.defaultName'))
      setDirModalTitle(
        parent ? t('notes.dir.createSubTitle', { name: parent.name }) : t('notes.dir.create')
      )
      setDirModalOpen(true)
    },
    [t]
  )

  const openRenameDir = useCallback(
    (dir: WikiDirectoryRow) => {
      setEditingDir(dir)
      setDirTarget({ wikiId: dir.wiki_id, parent: null })
      setDirName(dir.name)
      setDirModalTitle(t('notes.dir.renameTitle'))
      setDirModalOpen(true)
    },
    [t]
  )

  const handleDirModalOk = useCallback(async (): Promise<void> => {
    const messageKey = 'dir-save'
    setDirSaving(true)
    try {
      if (editingDir) {
        viewMessage(messageKey, 'loading', t('notes.dir.saving'))
        await notesApi.wikis.updateDirectory(editingDir.id, { name: dirName })
        viewMessage(messageKey, 'success', t('notes.dir.saved'), 2)
        await loadWikiTree(editingDir.wiki_id, true)
      } else if (dirTarget) {
        viewMessage(messageKey, 'loading', t('notes.dir.creating'))
        await notesApi.wikis.addDirectory({
          wiki_id: dirTarget.wikiId,
          parent_id: dirTarget.parent?.id ?? null,
          name: dirName,
          sort_order: 0,
          // level column is nullable (DEFAULT 0); treat null as 0
          level: dirTarget.parent ? (dirTarget.parent.level ?? 0) + 1 : 0
        })
        viewMessage(messageKey, 'success', t('notes.dir.createSuccess'), 2)
        await loadWikiTree(dirTarget.wikiId, true)
      }
      setDirModalOpen(false)
    } catch (error) {
      console.error('Failed to save directory:', error)
      viewMessage(messageKey, 'error', t('notes.dir.saveFailed'))
    } finally {
      setDirSaving(false)
    }
  }, [viewMessage, loadWikiTree, editingDir, dirTarget, dirName, t])

  const handleDeleteDir = useCallback(
    (dir: WikiDirectoryRow) => {
      modal.confirm({
        title: t('notes.dir.deleteTitle', { name: dir.name }),
        content: t('notes.dir.deleteContent'),
        okText: t('common.action.delete'),
        okButtonProps: { danger: true },
        cancelText: t('common.action.cancel'),
        onOk: async () => {
          const messageKey = 'dir-delete'
          try {
            viewMessage(messageKey, 'loading', t('notes.dir.deleting'))
            await notesApi.wikis.deleteDirectory(dir.id)
            viewMessage(messageKey, 'success', t('notes.dir.deleteSuccess'), 2)
            await loadWikiTree(dir.wiki_id, true)
            /* Documents in a deleted directory become unlinked and return to the document library;
               notify the parent to refresh the list */
            onDocsChanged?.()
          } catch (error) {
            console.error('Failed to delete directory:', error)
            viewMessage(messageKey, 'error', t('notes.dir.deleteFailed'))
          }
        }
      })
    },
    [viewMessage, loadWikiTree, onDocsChanged, modal, t]
  )

  const handleRemoveDocFromDir = useCallback(
    (wikiId: number, dir: WikiDirectoryRow, docId: number, docName: string) => {
      modal.confirm({
        title: t('notes.dir.removeDocTitle', { dir: dir.name, name: docName }),
        content: t('notes.dir.removeDocContent'),
        okText: t('common.action.remove'),
        cancelText: t('common.action.cancel'),
        onOk: async () => {
          const messageKey = 'remove-doc'
          try {
            viewMessage(messageKey, 'loading', t('notes.dir.removing'))
            await notesApi.wikis.removeNoteFromDirectory(dir.id, docId)
            viewMessage(messageKey, 'success', t('notes.dir.removed'), 2)
            await loadWikiTree(wikiId, true)
            /* After unlinking the document returns to the document library; notify the parent to
               refresh the list */
            onDocsChanged?.()
          } catch (error) {
            console.error('Failed to remove doc from directory:', error)
            viewMessage(messageKey, 'error', t('notes.dir.removeFailed'))
          }
        }
      })
    },
    [viewMessage, loadWikiTree, onDocsChanged, modal, t]
  )

  /* ── Data grouping (time fields may be Date/number at runtime; convert to strings for comparison) ── */
  const sortedDocs = useMemo(
    () =>
      [...docs].sort((a, b) =>
        String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''))
      ),
    [docs]
  )
  const todoGroups = useMemo(() => {
    const pending = todos.filter((t) => t.status === 0)
    const doing = todos.filter((t) => t.status === 1)
    const done = todos.filter((t) => t.status === 2)
    const byDue = (a: TodoItemRow, b: TodoItemRow): number =>
      String(a.due_date ?? '9999').localeCompare(String(b.due_date ?? '9999'))
    return {
      pending: pending.sort(byDue),
      doing: doing.sort(byDue),
      done: done.sort(byDue)
    }
  }, [todos])

  const searchLower = search.trim().toLowerCase()

  /* Full-text / semantic document search (debounced). One character still uses the instant local
     title filter; two or more are worth an IPC round-trip and surface body matches. */
  useEffect(() => {
    const query = search.trim()
    if (query.length < 2) {
      setHybridHits([])
      setHybridLoading(false)
      setSearchDegraded(false)
      return
    }
    let cancelled = false
    setHybridHits([])
    setHybridLoading(true)
    setSearchDegraded(false)
    const timer = setTimeout(() => {
      void notesApi.docs
        .searchHybrid(query, 1, 30)
        .then((result) => {
          if (!cancelled) {
            setHybridHits(
              result.hits.map((hit) => ({
                docId: hit.docId,
                title: hit.title,
                snippet: hit.snippet,
                score: hit.score
              }))
            )
            // `lexicalFailed` is the result contract's degradation flag; the renderer API wrapper
            // type predates it, so widen locally instead of duplicating the IPC result type here.
            setSearchDegraded(
              (result as typeof result & { lexicalFailed?: boolean }).lexicalFailed === true
            )
          }
        })
        .catch((error) => {
          console.error('Failed to search documents:', error)
        })
        .finally(() => {
          if (!cancelled) setHybridLoading(false)
        })
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [search])

  /* ── Row styles ── */
  const rowStyle = (selected: boolean, indent = 0, isDoc = false): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: isDoc ? 6.5 : 6,
    height: 28,
    padding: `0 7px 0 ${8 + indent * INDENT_STEP}px`,
    borderRadius: 6,
    cursor: 'pointer',
    /* Unified panel font size: section titles / group titles / tree rows are all 12.5; hierarchy
       comes from weight and color */
    fontSize: 12.5,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    color: selected ? token.colorPrimary : token.colorText,
    background: selected ? token.colorPrimaryBg : 'transparent',
    position: 'relative'
  })

  const accentBar = (visible: boolean): React.ReactNode =>
    visible ? (
      <span
        style={{
          position: 'absolute',
          left: 0,
          top: 6,
          bottom: 6,
          width: 2.5,
          borderRadius: 2,
          background: token.colorPrimary
        }}
      />
    ) : null

  /* ── Collapse arrow (row lead, independent click area) ── */
  const toggleArrow = (open: boolean, onToggle: () => void): React.ReactNode => (
    <span
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 18,
        height: 18,
        flexShrink: 0,
        borderRadius: 4,
        color: token.colorTextTertiary,
        cursor: 'pointer'
      }}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = token.colorFillTertiary
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = 'transparent'
      }}
    >
      <RiArrowRightSLine
        size={14}
        style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}
      />
    </span>
  )

  /** Placeholder (document rows have no arrow; keeps icons aligned) */
  const arrowPlaceholder = <span style={{ width: 18, height: 18, flexShrink: 0 }} aria-hidden />

  /** Todo rows: the todo section has no arrow column, so padding places the status icon directly in
   *  the secondary icon column (8 + 16 indent + 24 arrow slot = 48px). Previously an 18px empty
   *  placeholder span held the space, which added a dead node and misaligned the row lead against
   *  the group label's left edge */
  const todoRowStyle = (selected: boolean): React.CSSProperties => ({
    ...rowStyle(selected, 1),
    padding: `0 7px 0 ${8 + INDENT_STEP + LEAD_SLOT}px`
  })

  /** Whether this todo is the current selection (highlighted in the tree with a left accent bar,
   *  matching document rows) */
  const isTodoSelected = (todoId: number): boolean =>
    selection?.kind === 'todo' && selection.todoId === todoId

  /* ── Group headers ──
   *  Shares the horizontal grid with section headers: a 6px status dot starts at 14px from the left
   *  (center at 17px = the center of the collapse arrow column), followed by the status icon + group
   *  name (icon column 32px / text column 50px, same columns as the section header icon and text);
   *  a hairline on the right divides the whole group horizontally, and the count sits at the right as
   *  a small pill on a light background */
  const renderGroupHeader = (
    color: string,
    icon: React.ReactNode,
    label: string,
    count: number
  ): React.ReactNode => (
    <div
      style={{
        padding: '0 8px 0 14px',
        userSelect: 'none',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        height: 22
      }}
    >
      <span
        style={{ width: 6, height: 6, borderRadius: '50%', flexShrink: 0, background: color }}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12.5 }}>
        {icon}
        <span style={{ letterSpacing: '0.04em', color: token.colorTextTertiary }}>{label}</span>
      </div>
      <span style={{ flex: 1, height: 1, background: token.colorBorderSecondary }} />
      <span
        style={{
          fontSize: 10,
          lineHeight: '14px',
          padding: '0 5px',
          borderRadius: 4,
          color: token.colorTextTertiary,
          background: token.colorFillTertiary
        }}
      >
        {count}
      </span>
    </div>
  )

  /* ── Todo row-end "⋯": all todo actions are collected here,
   *   the page keeps only content editing and no longer shows a row of buttons ── */
  const todoMenu = (todo: TodoItemRow): React.ReactNode => {
    const status = todo.status ?? 0
    /** One status action per step, only one shown at a time:
     *  todo —start→ in progress —complete→ done —reactivate→ todo */
    const step =
      status === 0
        ? {
            key: 'start',
            label: t('notes.todo.actionStart'),
            icon: <RiPlayLine size={14} />,
            next: 1
          }
        : status === 1
          ? {
              key: 'done',
              label: t('notes.todo.actionComplete'),
              icon: <RiCheckLine size={14} />,
              next: 2
            }
          : {
              key: 'reactivate',
              label: t('notes.todo.actionReactivate'),
              icon: <RiRefreshLine size={14} />,
              next: 0
            }

    const items: MenuProps['items'] = [
      {
        key: step.key,
        label: step.label,
        icon: step.icon,
        onClick: () => onSetTodoStatus(todo, step.next)
      },
      { type: 'divider' },
      {
        key: 'edit',
        label: t('common.action.edit'),
        icon: <RiEditLine size={14} />,
        onClick: () => onEditTodo(todo)
      },
      {
        key: 'delete',
        label: t('common.action.delete'),
        icon: <RiDeleteBinLine size={14} />,
        danger: true,
        onClick: () => onDeleteTodo(todo)
      }
    ]
    return rowMenu(items)
  }

  /* ── Row-end "⋯" action menu ── */
  const rowMenu = (items: MenuProps['items']): React.ReactNode => (
    <Dropdown
      trigger={['click']}
      placement="bottomRight"
      menu={{
        items,
        onClick: ({ domEvent }) => {
          domEvent.stopPropagation()
        }
      }}
    >
      <span
        className="tree-more-btn"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 18,
          height: 18,
          flexShrink: 0,
          borderRadius: 4,
          color: token.colorTextTertiary,
          cursor: 'pointer'
        }}
        onClick={(e) => e.stopPropagation()}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = token.colorFillTertiary
          e.currentTarget.style.color = token.colorText
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'transparent'
          e.currentTarget.style.color = token.colorTextTertiary
        }}
      >
        <RiMore2Line size={14} />
      </span>
    </Dropdown>
  )

  /* ── Section headers ── */
  const renderSectionHeader = (
    key: string,
    icon: React.ReactNode,
    label: string,
    count: number,
    onCreate: () => void
  ): React.ReactNode => {
    const open = sectionOpen[key]
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          height: 30,
          /* Same left padding as the tree row rowStyle(indent=0) so arrows/icons/text align
             horizontally */
          padding: '0 6px 0 8px',
          cursor: 'pointer',
          userSelect: 'none'
        }}
        onClick={() => setSectionOpen((prev) => ({ ...prev, [key]: !prev[key] }))}
      >
        {/* Reuse the tree row's collapse arrow (18px container) so it aligns with the row leads below */}
        {toggleArrow(open, () => setSectionOpen((prev) => ({ ...prev, [key]: !prev[key] })))}
        <span
          style={{
            color: token.colorTextSecondary,
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 12.5,
            fontWeight: 600
          }}
        >
          {icon}
          {label}
        </span>
        <span style={{ marginLeft: 2, fontSize: 11, color: token.colorTextTertiary }}>{count}</span>
        <span style={{ flex: 1 }} />
        {/* Tooltip opens to the right (user 2026-09-26): this + sits in the left tree column, and
            opening upward would cover the section header/count of the row above in the same column,
            while right-opening lands on the main area and hides nothing here */}
        <Tooltip title={t('notes.tree.createNamed', { name: label })} placement="right">
          <button
            style={{
              width: 20,
              height: 20,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 'none',
              borderRadius: 5,
              background: 'transparent',
              color: token.colorTextTertiary,
              cursor: 'pointer'
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = token.colorFillTertiary
              e.currentTarget.style.color = token.colorText
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'transparent'
              e.currentTarget.style.color = token.colorTextTertiary
            }}
            onClick={(e) => {
              e.stopPropagation()
              onCreate()
            }}
          >
            <RiAddLine size={14} />
          </button>
        </Tooltip>
      </div>
    )
  }

  /* ── Wiki subtree ── */
  const renderWikiChildren = (wikiId: number, tree: WikiTreeData): React.ReactNode => {
    const wikiTitle = wikis.find((w) => w.id === wikiId)?.title
    const dirsByParent = new Map<number | null, WikiDirectoryRow[]>()
    tree.dirs.forEach((d) => {
      const list = dirsByParent.get(d.parent_id) ?? []
      list.push(d)
      dirsByParent.set(d.parent_id, list)
    })
    const renderDirs = (parentId: number | null, depth: number): React.ReactNode[] => {
      // sort_order column is nullable (DEFAULT 0); null participates in sorting as the default
      const dirs = (dirsByParent.get(parentId) ?? []).sort(
        (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)
      )
      return dirs.flatMap((dir) => {
        const dirOpen = expandedDirs.has(dir.id)
        const noteIds = tree.notesByDir.get(dir.id) ?? []
        const dirRow = (
          <div key={`dir-${dir.id}`} style={rowStyle(false, 1 + depth)}>
            {depth > 0 && (
              <span
                style={{
                  position: 'absolute',
                  left: 8 + (1 + depth - 1) * 16 + 9,
                  top: 0,
                  bottom: 0,
                  borderLeft: `1px dashed ${token.colorBorderSecondary}`
                }}
              />
            )}
            {toggleArrow(dirOpen, () => toggleDir(dir.id))}
            <RiFolder2Line size={14} style={{ color: token.colorWarning, flexShrink: 0 }} />
            <span
              style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
              onClick={() => toggleDir(dir.id)}
            >
              {dir.name}
            </span>
            {noteIds.length > 0 && (
              <span
                style={{
                  fontSize: 10,
                  color: token.colorTextTertiary,
                  background: token.colorFillTertiary,
                  borderRadius: 8,
                  padding: '0 5px',
                  lineHeight: '15px',
                  flexShrink: 0
                }}
              >
                {noteIds.length}
              </span>
            )}
            {rowMenu([
              {
                key: 'new-doc',
                label: t('notes.doc.create'),
                icon: <RiFileAddLine size={14} />,
                onClick: () => onCreateDocInDirectory(dir.id, { wikiId, dirName: dir.name })
              },
              ...(onImportDocToDirectory
                ? [
                    {
                      key: 'import-doc',
                      label: t('notes.doc.import'),
                      icon: <RiUpload2Line size={14} />,
                      onClick: () => onImportDocToDirectory(dir.id, { wikiId, dirName: dir.name })
                    }
                  ]
                : []),
              {
                key: 'new-subdir',
                label: t('notes.dir.createChild'),
                icon: <RiFolderAddLine size={14} />,
                onClick: () => openCreateDir(wikiId, dir)
              },
              { type: 'divider' },
              {
                key: 'rename',
                label: t('common.action.rename'),
                icon: <RiEditLine size={14} />,
                onClick: () => openRenameDir(dir)
              },
              {
                key: 'delete',
                label: t('notes.dir.delete'),
                danger: true,
                icon: <RiDeleteBinLine size={14} />,
                onClick: () => handleDeleteDir(dir)
              }
            ])}
          </div>
        )
        const children: React.ReactNode[] = [dirRow]
        if (dirOpen) {
          children.push(...renderDirs(dir.id, depth + 1))
          noteIds.forEach((noteId) => {
            const isSel = selection?.kind === 'doc' && selection.docId === noteId
            const title = docTitle(noteId)
            children.push(
              <div key={`doc-${noteId}`} style={rowStyle(isSel, 1 + depth, true)}>
                {accentBar(isSel)}
                <span
                  style={{
                    position: 'absolute',
                    left: 8 + (1 + depth - 1) * 16 + 9,
                    top: 0,
                    bottom: 0,
                    borderLeft: `1px dashed ${token.colorBorderSecondary}`
                  }}
                />
                {arrowPlaceholder}
                <RiFileTextLine
                  size={13}
                  style={{ color: token.colorTextTertiary, flexShrink: 0 }}
                />
                <span
                  style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
                  onClick={() =>
                    onSelect({
                      kind: 'doc',
                      docId: noteId,
                      source: toDocSource(dir, wikiTitle)
                    })
                  }
                >
                  {title}
                </span>
                {rowMenu([
                  {
                    key: 'open',
                    label: t('common.action.open'),
                    icon: <RiExternalLinkLine size={14} />,
                    onClick: () =>
                      onSelect({
                        kind: 'doc',
                        docId: noteId,
                        source: toDocSource(dir, wikiTitle)
                      })
                  },
                  {
                    key: 'doc-graph',
                    label: t('notes.graph.view'),
                    icon: <RiMindMap size={14} />,
                    onClick: () => onOpenDocGraph(wikiId, noteId)
                  },
                  {
                    key: 'remove',
                    label: t('notes.dir.removeDoc'),
                    icon: <RiFolderTransferLine size={14} />,
                    onClick: () => handleRemoveDocFromDir(wikiId, dir, noteId, title)
                  },
                  {
                    key: 'archive',
                    label: t('notes.doc.archiveToOtherDir'),
                    icon: <RiInboxArchiveLine size={14} />,
                    onClick: () => {
                      /* Documents inside a directory are not in docs (the unarchived list), so they
                         must be looked up from allDocs */
                      const doc = allDocs.find((d) => d.id === noteId)
                      if (doc) onArchiveDoc(doc)
                    }
                  },
                  { type: 'divider' },
                  {
                    key: 'delete',
                    label: t('notes.doc.deleteHard'),
                    danger: true,
                    icon: <RiDeleteBinLine size={14} />,
                    onClick: () => {
                      /* Documents inside a directory are not in docs (the unarchived list), so they
                         must be looked up from allDocs */
                      const doc = allDocs.find((d) => d.id === noteId)
                      if (doc) onDeleteDoc(doc)
                    }
                  }
                ])}
              </div>
            )
          })
        }
        return children
      })
    }
    return renderDirs(null, 0)
  }

  /* ── Search mode ── */
  /** Inline warning when keyword search is degraded (semantic-only results may be incomplete). */
  const renderSearchDegradedHint = (): React.ReactNode =>
    searchDegraded ? (
      <div
        role="status"
        style={{
          marginTop: 10,
          padding: '0 8px',
          fontSize: 11,
          lineHeight: 1.5,
          color: token.colorWarning
        }}
      >
        {t('notes.search.degraded')}
      </div>
    ) : null

  const renderSearchResults = (): React.ReactNode => {
    const titleMatches = [...allDocs]
      .sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))
      .filter((d) => d.title.toLowerCase().includes(searchLower))
    const seenDocIds = new Set(titleMatches.map((doc) => doc.id))
    const hybridOnly = hybridHits
      .filter((hit) => !seenDocIds.has(hit.docId))
      .map((hit) => allDocs.find((doc) => doc.id === hit.docId))
      .filter((doc): doc is DocListItem => doc != null)
    const matchedDocs = [...titleMatches, ...hybridOnly]
    const hybridById = new Map(hybridHits.map((hit) => [hit.docId, hit]))
    const matchedTodos = todos.filter((t) => t.title.toLowerCase().includes(searchLower))
    const matchedWikis = wikis.filter((w) => w.title.toLowerCase().includes(searchLower))
    const total = matchedDocs.length + matchedTodos.length + matchedWikis.length
    if (total === 0) {
      if (hybridLoading) {
        return (
          <div
            style={{
              marginTop: 32,
              textAlign: 'center',
              fontSize: 12,
              color: token.colorTextTertiary
            }}
          >
            {t('common.state.loading')}
          </div>
        )
      }
      return (
        <>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t('notes.search.noResults')}
            style={{ marginTop: 32 }}
          />
          {renderSearchDegradedHint()}
        </>
      )
    }
    return (
      <>
        {renderSearchDegradedHint()}
        {matchedDocs.length > 0 && (
          <>
            {renderGroupHeader(
              token.colorTextQuaternary,
              <RiFileTextLine size={13} />,
              t('notes.term.doc'),
              matchedDocs.length
            )}
            {matchedDocs.map((d) => {
              const isSel = selection?.kind === 'doc' && selection.docId === d.id
              const hit = hybridById.get(d.id)
              return (
                <div
                  key={`doc-${d.id}`}
                  title={hit?.snippet || undefined}
                  style={rowStyle(isSel, 1)}
                  onClick={() => onSelect({ kind: 'doc', docId: d.id })}
                  onMouseEnter={(e) => {
                    if (!isSel) e.currentTarget.style.background = token.colorFillQuaternary
                  }}
                  onMouseLeave={(e) => {
                    if (!isSel) e.currentTarget.style.background = 'transparent'
                  }}
                >
                  {accentBar(isSel)}
                  {arrowPlaceholder}
                  <RiFileTextLine
                    size={13}
                    style={{ color: token.colorTextTertiary, flexShrink: 0 }}
                  />
                  <span
                    style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
                  >
                    {d.title}
                    {hit?.snippet && !d.title.toLowerCase().includes(searchLower) ? (
                      <span style={{ color: token.colorTextTertiary }}> — {hit.snippet}</span>
                    ) : null}
                  </span>
                  {rowMenu([
                    {
                      key: 'open',
                      label: t('common.action.open'),
                      onClick: () => onSelect({ kind: 'doc', docId: d.id })
                    },
                    {
                      key: 'archive',
                      label: t('notes.doc.archiveToWiki'),
                      onClick: () => onArchiveDoc(d)
                    },
                    { type: 'divider' },
                    {
                      key: 'delete',
                      label: t('notes.doc.delete'),
                      danger: true,
                      onClick: () => onDeleteDoc(d)
                    }
                  ])}
                </div>
              )
            })}
          </>
        )}
        {matchedTodos.length > 0 && (
          <>
            {renderGroupHeader(
              token.colorTextQuaternary,
              <RiTodoLine size={13} />,
              t('notes.term.todo'),
              matchedTodos.length
            )}
            {matchedTodos.map((t) => (
              <div
                key={`todo-${t.id}`}
                style={rowStyle(false, 1)}
                onClick={() => onSelect({ kind: 'todo', todoId: t.id })}
              >
                {arrowPlaceholder}
                <RiTodoLine
                  size={13}
                  style={{ color: TODO_STATUS_META[t.status ?? 0]?.color, flexShrink: 0 }}
                />
                <span
                  style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
                >
                  {t.title}
                </span>
                {todoMenu(t)}
              </div>
            ))}
          </>
        )}
        {matchedWikis.length > 0 && (
          <>
            {renderGroupHeader(
              token.colorTextQuaternary,
              <RiBook2Line size={13} />,
              t('notes.term.wiki'),
              matchedWikis.length
            )}
            {matchedWikis.map((w) => {
              // Fix: the search view does not render the wiki subtree, so clicking a row/arrow only
              // flipped state and fired network requests with no visible feedback — instead, exit
              // search and expand that wiki (visible in the normal tree)
              const openWikiFromSearch = (): void => {
                setSearch('')
                if (!expandedWikis.has(w.id)) {
                  toggleWiki(w.id)
                }
              }
              return (
                <div key={`wiki-${w.id}`} style={rowStyle(false, 1)} onClick={openWikiFromSearch}>
                  {toggleArrow(expandedWikis.has(w.id), openWikiFromSearch)}
                  <RiBook2Line size={13} style={{ color: token.colorWarning, flexShrink: 0 }} />
                  <span
                    style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
                  >
                    {w.title}
                  </span>
                  {rowMenu([
                    {
                      key: 'graph',
                      label: t('notes.graph.view'),
                      icon: <RiMindMap size={14} />,
                      onClick: () => onOpenGraph(w)
                    },
                    { key: 'edit', label: t('notes.wiki.edit'), onClick: () => onEditWiki(w) },
                    {
                      key: 'delete',
                      label: t('notes.wiki.delete'),
                      danger: true,
                      onClick: () => onDeleteWiki(w)
                    }
                  ])}
                </div>
              )
            })}
          </>
        )}
      </>
    )
  }

  return (
    <aside
      style={{
        width,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        background: token.colorBgContainer,
        /* Edge-flush panel: square top-left/bottom-left corners; the right edge keeps its radius to
           match the middle main area */
        borderRadius: '12px 0 0 12px',
        overflow: 'hidden'
      }}
    >
      {/* Search: top row at the same height (33px) as the sidebar brand area */}
      <div className="shell-topbar" style={{ display: 'grid', padding: '9px 6px 3px 9px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            height: 28,
            padding: '0 10px',
            borderRadius: 8,
            background: token.colorFillTertiary,
            border: `1px solid ${searchFocused ? token.colorPrimary : 'transparent'}`,
            boxShadow: searchFocused ? `0 0 0 2px ${token.colorPrimaryBg}` : 'none',
            transition: 'border-color 0.15s, box-shadow 0.15s'
          }}
        >
          <RiSearchLine size={14} style={{ color: token.colorTextTertiary }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder={t('notes.search.placeholder')}
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              fontSize: 12.5,
              color: token.colorText
            }}
          />
        </div>
      </div>

      {/* Tree area */}
      <div
        className="custom-scrollbar"
        style={{ flex: 1, overflowY: 'auto', padding: '0 8px 12px' }}
      >
        {searchLower ? (
          renderSearchResults()
        ) : (
          <>
            {renderSectionHeader(
              'docs',
              <RiFileTextLine size={13} />,
              t('notes.term.docLibrary'),
              docs.length,
              onCreateDoc
            )}
            {sectionOpen.docs &&
              (sortedDocs.length === 0 ? (
                <div
                  style={{
                    padding: '4px 12px',
                    fontSize: 12,
                    color: token.colorTextTertiary,
                    textAlign: 'center',
                    userSelect: 'none'
                  }}
                >
                  {t('notes.doc.empty')}
                </div>
              ) : (
                sortedDocs.map((d) => {
                  const isSel = selection?.kind === 'doc' && selection.docId === d.id
                  return (
                    <div
                      key={`doc-${d.id}`}
                      style={rowStyle(isSel, 0)}
                      onClick={() => onSelect({ kind: 'doc', docId: d.id })}
                      onMouseEnter={(e) => {
                        if (!isSel) e.currentTarget.style.background = token.colorFillQuaternary
                      }}
                      onMouseLeave={(e) => {
                        if (!isSel) e.currentTarget.style.background = 'transparent'
                      }}
                    >
                      {accentBar(isSel)}
                      {arrowPlaceholder}
                      <RiFileTextLine
                        size={13}
                        style={{ color: token.colorTextTertiary, flexShrink: 0 }}
                      />
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis'
                        }}
                      >
                        {d.title}
                      </span>
                      {rowMenu([
                        {
                          key: 'open',
                          label: t('common.action.open'),
                          onClick: () => onSelect({ kind: 'doc', docId: d.id })
                        },
                        {
                          key: 'archive',
                          label: t('notes.doc.archiveToWiki'),
                          onClick: () => onArchiveDoc(d)
                        },
                        { type: 'divider' },
                        {
                          key: 'delete',
                          label: t('notes.doc.delete'),
                          danger: true,
                          onClick: () => onDeleteDoc(d)
                        }
                      ])}
                    </div>
                  )
                })
              ))}

            {renderSectionHeader(
              'todos',
              <RiCheckboxCircleLine size={13} />,
              t('notes.term.todo'),
              todos.length,
              onCreateTodo
            )}
            {sectionOpen.todos &&
              (todos.length === 0 ? (
                <div
                  style={{
                    padding: '4px 12px',
                    fontSize: 12,
                    color: token.colorTextTertiary,
                    textAlign: 'center',
                    userSelect: 'none'
                  }}
                >
                  {t('notes.todo.empty')}
                </div>
              ) : (
                (
                  [
                    {
                      key: 'pending',
                      label: t('notes.status.pending'),
                      items: todoGroups.pending,
                      icon: RiCheckboxBlankCircleLine,
                      color: TODO_STATUS_META[0].color
                    },
                    {
                      key: 'doing',
                      label: t('notes.status.doing'),
                      items: todoGroups.doing,
                      icon: RiPlayCircleLine,
                      color: TODO_STATUS_META[1].color
                    },
                    {
                      key: 'done',
                      label: t('notes.status.done'),
                      items: todoGroups.done,
                      icon: RiCheckboxCircleLine,
                      color: TODO_STATUS_META[2].color
                    }
                  ] as const
                ).map((group) =>
                  group.items.length === 0 ? null : (
                    <div key={group.key}>
                      {renderGroupHeader(
                        group.color,
                        <group.icon size={13} />,
                        group.label,
                        group.items.length
                      )}
                      {group.items.map((t) => (
                        <div
                          key={`todo-${t.id}`}
                          style={todoRowStyle(isTodoSelected(t.id))}
                          onClick={() => onSelect({ kind: 'todo', todoId: t.id })}
                          onMouseEnter={(e) => {
                            if (!isTodoSelected(t.id)) {
                              e.currentTarget.style.background = token.colorFillQuaternary
                            }
                          }}
                          onMouseLeave={(e) => {
                            if (!isTodoSelected(t.id)) {
                              e.currentTarget.style.background = 'transparent'
                            }
                          }}
                        >
                          {accentBar(isTodoSelected(t.id))}
                          <group.icon
                            size={13}
                            style={{ color: TODO_STATUS_META[t.status ?? 0]?.color, flexShrink: 0 }}
                          />
                          <span
                            style={{
                              flex: 1,
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              /* Completed todos are dimmed: the group already conveys the status, so
                                 no strikethrough in the row — just one level less brightness */
                              color:
                                t.status === 2 && !isTodoSelected(t.id)
                                  ? token.colorTextTertiary
                                  : undefined
                            }}
                          >
                            {t.title}
                          </span>
                          {t.status !== 2 && t.due_date ? (
                            <span
                              style={{
                                fontSize: 10,
                                color: token.colorTextTertiary,
                                flexShrink: 0,
                                background: token.colorFillTertiary,
                                borderRadius: 4,
                                padding: '0 5px',
                                lineHeight: '15px'
                              }}
                            >
                              {String(t.due_date).slice(5)}
                            </span>
                          ) : null}
                          {todoMenu(t)}
                        </div>
                      ))}
                    </div>
                  )
                )
              ))}

            {renderSectionHeader(
              'wikis',
              <RiArchiveStackLine size={13} />,
              t('notes.term.wiki'),
              wikis.length,
              onCreateWiki
            )}
            {sectionOpen.wikis &&
              (wikis.length === 0 ? (
                <div
                  style={{
                    padding: '4px 12px',
                    fontSize: 12,
                    color: token.colorTextTertiary,
                    textAlign: 'center',
                    userSelect: 'none'
                  }}
                >
                  {t('notes.wiki.empty')}
                </div>
              ) : (
                wikis.map((w) => {
                  const wikiOpen = expandedWikis.has(w.id)
                  const tree = treeCache[w.id]
                  const isLoading = loadingWikis.has(w.id)
                  return (
                    <div key={w.id}>
                      <div style={rowStyle(false, 0)}>
                        {toggleArrow(wikiOpen, () => toggleWiki(w.id))}
                        <RiBook2Line
                          size={13}
                          style={{ color: token.colorWarning, flexShrink: 0 }}
                        />
                        <span
                          style={{
                            flex: 1,
                            minWidth: 0,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis'
                          }}
                          onClick={() => toggleWiki(w.id)}
                        >
                          {w.title}
                        </span>
                        {isLoading ? (
                          /* Row end is exactly where the "…" menu sits: the placeholder is the same
                             width and height, so the tree does not jitter while loading */
                          <SkeletonBlock w={26} h={13} r={4} />
                        ) : (
                          rowMenu([
                            {
                              key: 'graph',
                              label: t('notes.graph.view'),
                              icon: <RiMindMap size={14} />,
                              onClick: () => onOpenGraph(w)
                            },
                            {
                              key: 'new-dir',
                              label: t('notes.dir.create'),
                              icon: <RiFolderAddLine size={14} />,
                              onClick: () => openCreateDir(w.id, null)
                            },
                            { type: 'divider' },
                            {
                              key: 'edit',
                              label: t('notes.wiki.edit'),
                              icon: <RiEditLine size={14} />,
                              onClick: () => onEditWiki(w)
                            },
                            {
                              key: 'delete',
                              label: t('notes.wiki.delete'),
                              danger: true,
                              icon: <RiDeleteBinLine size={14} />,
                              onClick: () => onDeleteWiki(w)
                            }
                          ])
                        )}
                      </div>
                      {wikiOpen && tree && renderWikiChildren(w.id, tree)}
                    </div>
                  )
                })
              ))}
          </>
        )}
      </div>

      {/* Directory edit dialog */}
      <Modal
        title={dirModalTitle}
        open={dirModalOpen}
        onOk={handleDirModalOk}
        onCancel={() => setDirModalOpen(false)}
        okText={t('common.action.save')}
        cancelText={t('common.action.cancel')}
        confirmLoading={dirSaving}
        width={380}
      >
        <Input
          autoFocus
          placeholder={t('notes.field.directoryName')}
          value={dirName}
          onChange={(e) => setDirName(e.target.value)}
          onPressEnter={handleDirModalOk}
        />
      </Modal>
    </aside>
  )
}

export default React.memo(DocTreePanel)
