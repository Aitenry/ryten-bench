import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { MenuProps } from '@renderer/ui'
import {
  RiAddLine,
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiBook2Line,
  RiCheckLine,
  RiCheckboxCircleLine,
  RiDeleteBinLine,
  RiEditLine,
  RiFileTextLine,
  RiFolderAddLine,
  RiFolderLine,
  RiFolderOpenLine,
  RiMore2Line,
  RiSearchLine,
  RiSettings3Line,
  RiShareLine,
  RiTodoLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type {
  LibraryFolderRow,
  LibraryItemRow,
  LibraryRow,
  LibrarySnapshot
} from '../../../../../shared/notes/types'
import type { Selection } from '../../../types/notes'
import LibraryDropdown from './LibraryDropdown'
import {
  childFolders,
  countFolderItems,
  directEntries,
  folderChain
} from './library-types'

interface LibrarySidebarProps {
  width?: number
  libraries: LibraryRow[]
  activeLibraryId: number | null
  snapshot: LibrarySnapshot | null
  selection: Selection
  currentFolderId: number | null
  searchInputRef?: React.RefObject<HTMLInputElement | null>
  onSwitchLibrary: (libraryId: number) => void
  onOpenNewLibrary: () => void
  onOpenManageLibraries: () => void
  onOpenFolder: (folderId: number) => void
  onOpenEntry: (entry: LibraryItemRow) => void
  onNewDoc: (folderId: number | null) => void
  onNewTodo: (folderId: number | null) => void
  onNewFolder: (parentId: number | null) => void
  onRenameFolder: (folder: LibraryFolderRow) => void
  onDeleteFolder: (folder: LibraryFolderRow) => void
  onDeleteEntry: (entry: LibraryItemRow) => void
  onSetTodoStatus: (entry: LibraryItemRow, status: number) => void
  onOpenGraph: (folderId: number | null) => void
}

function matchesQuery(text: string | null | undefined, query: string): boolean {
  return Boolean(text && text.toLowerCase().includes(query))
}

function entryMatches(entry: LibraryItemRow, query: string): boolean {
  return (
    matchesQuery(entry.title, query) ||
    matchesQuery(entry.summary, query) ||
    matchesQuery(entry.content, query) ||
    matchesQuery(entry.tags, query)
  )
}

const LibrarySidebar: React.FC<LibrarySidebarProps> = ({
  width = 288,
  libraries,
  activeLibraryId,
  snapshot,
  selection,
  currentFolderId,
  searchInputRef,
  onSwitchLibrary,
  onOpenNewLibrary,
  onOpenManageLibraries,
  onOpenFolder,
  onOpenEntry,
  onNewDoc,
  onNewTodo,
  onNewFolder,
  onRenameFolder,
  onDeleteFolder,
  onDeleteEntry,
  onSetTodoStatus,
  onOpenGraph
}) => {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [expandedByLibrary, setExpandedByLibrary] = useState<Record<number, Set<number>>>({})
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const library = snapshot?.library ?? libraries.find((item) => item.id === activeLibraryId) ?? null
  const folders = snapshot?.folders ?? []
  const entries = snapshot?.entries ?? []
  const libraryId = library?.id ?? null

  const expanded = libraryId != null ? (expandedByLibrary[libraryId] ?? new Set<number>()) : new Set<number>()
  const normalizedQuery = search.trim().toLowerCase()

  const setExpanded = (next: Set<number>): void => {
    if (libraryId == null) return
    setExpandedByLibrary((prev) => ({ ...prev, [libraryId]: next }))
  }

  const toggleFolder = (folderId: number): void => {
    const next = new Set(expanded)
    if (next.has(folderId)) next.delete(folderId)
    else next.add(folderId)
    setExpanded(next)
  }

  // Open the active path when navigating to a folder/folder page or selecting an item.
  useEffect(() => {
    if (libraryId == null) return
    const focusFolderId =
      selection?.kind === 'doc' || selection?.kind === 'todo' ? null : currentFolderId
    const itemFolderId =
      selection?.kind === 'doc'
        ? (entries.find((entry) => entry.kind === 'doc' && entry.item_id === selection.docId)?.folder_id ?? null)
        : selection?.kind === 'todo'
          ? (entries.find((entry) => entry.kind === 'todo' && entry.item_id === selection.todoId)?.folder_id ?? null)
          : null
    const target = itemFolderId ?? focusFolderId
    if (target == null) return
    const chain = folderChain(folders, target)
    setExpandedByLibrary((prev) => {
      const current = prev[libraryId] ?? new Set<number>()
      if (chain.every((folder) => current.has(folder.id))) return prev
      const next = new Set(current)
      chain.forEach((folder) => next.add(folder.id))
      return { ...prev, [libraryId]: next }
    })
    // currentFolderId is intentionally not a dependency: switching libraries must not re-expand old ids.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryId, currentFolderId, selection, snapshot])

  const searchActive = normalizedQuery.length > 0

  const visibleEntries = useMemo(() => {
    if (!searchActive) return entries
    return entries.filter((entry) => entryMatches(entry, normalizedQuery))
  }, [entries, normalizedQuery, searchActive])

  const folderHasMatch = (folderId: number): boolean => {
    if (!searchActive) return true
    const folder = folders.find((item) => item.id === folderId)
    if (folder && matchesQuery(folder.name, normalizedQuery)) return true
    if (folder && matchesQuery(folder.summary, normalizedQuery)) return true
    return entries.some(
      (entry) => entry.folder_id === folderId && entryMatches(entry, normalizedQuery)
    )
  }

  const folderVisible = (folderId: number): boolean => {
    if (!searchActive) return true
    if (folderHasMatch(folderId)) return true
    return childFolders(folders, folderId).some((child) => folderVisible(child.id))
  }

  const handleSwitchMenu: MenuProps['onClick'] = ({ key }) => {
    if (key === 'new:library') {
      onOpenNewLibrary()
      return
    }
    if (key === 'manage:libraries') {
      onOpenManageLibraries()
      return
    }
    if (key.startsWith('switch:')) {
      const id = Number(key.slice('switch:'.length))
      if (Number.isInteger(id)) onSwitchLibrary(id)
    }
  }

  const switcherItems: MenuProps['items'] = [
    {
      key: 'group:switch',
      type: 'group',
      label: t('notes.library.switchLibrary'),
      children: libraries.map((item) => ({
        key: `switch:${item.id}`,
        label: (
          <span className="notes-lib-switch-row">
            <span className="notes-lib-switch-row__icon">
              <RiBook2Line size={15} />
            </span>
            <span className="notes-lib-switch-row__text">
              <span className="notes-lib-switch-row__name">{item.name}</span>
              <span className="notes-lib-switch-row__meta">
                {t('notes.library.libraryMeta', {
                  folders: item.folder_count,
                  items: item.item_count
                })}
              </span>
            </span>
            {item.id === activeLibraryId && (
              <span className="notes-lib-switch-row__check">
                <RiCheckLine size={15} />
              </span>
            )}
          </span>
        )
      }))
    },
    { type: 'divider' },
    {
      key: 'new:library',
      label: t('notes.library.newLibraryEllipsis'),
      icon: <RiAddLine size={14} />
    },
    {
      key: 'manage:libraries',
      label: t('notes.library.manageLibraries'),
      icon: <RiSettings3Line size={14} />
    }
  ]

  const folderCreateMenu = (folder: LibraryFolderRow): MenuProps['items'] => [
    {
      key: 'new:doc',
      label: t('notes.doc.create'),
      icon: <RiFileTextLine size={14} />,
      onClick: () => onNewDoc(folder.id)
    },
    {
      key: 'new:todo',
      label: t('notes.todo.create'),
      icon: <RiCheckboxCircleLine size={14} />,
      onClick: () => onNewTodo(folder.id)
    },
    {
      key: 'new:folder',
      label: t('notes.library.newFolder'),
      icon: <RiFolderAddLine size={14} />,
      onClick: () => onNewFolder(folder.id)
    }
  ]

  const folderMenu = (folder: LibraryFolderRow): MenuProps['items'] => [
    {
      key: 'graph',
      label: t('notes.library.viewGraph'),
      icon: <RiShareLine size={14} />,
      onClick: () => onOpenGraph(folder.id)
    },
    {
      key: 'rename',
      label: t('notes.library.renameFolder'),
      icon: <RiEditLine size={14} />,
      onClick: () => onRenameFolder(folder)
    },
    {
      key: 'delete',
      label: t('notes.library.deleteFolder'),
      icon: <RiDeleteBinLine size={14} />,
      danger: true,
      onClick: () => onDeleteFolder(folder)
    }
  ]

  const entryMenu = (entry: LibraryItemRow): MenuProps['items'] => {
    const items: MenuProps['items'] = [
      {
        key: 'open',
        label: t('common.action.open'),
        icon: entry.kind === 'todo' ? <RiCheckboxCircleLine size={14} /> : <RiFileTextLine size={14} />,
        onClick: () => onOpenEntry(entry)
      }
    ]
    if (entry.kind === 'todo') {
      const status = entry.status ?? 0
      items.push({
        key: 'status',
        label:
          status === 2
            ? t('notes.todo.actionReactivate')
            : status === 1
              ? t('notes.todo.actionComplete')
              : t('notes.todo.actionStart'),
        icon: <RiCheckboxCircleLine size={14} />,
        onClick: () => onSetTodoStatus(entry, status === 0 ? 1 : status === 1 ? 2 : 0)
      })
    }
    items.push({ type: 'divider' })
    items.push({
      key: 'delete',
      label: entry.kind === 'todo' ? t('notes.todo.deleteTitle') : t('notes.doc.delete'),
      icon: <RiDeleteBinLine size={14} />,
      danger: true,
      onClick: () => onDeleteEntry(entry)
    })
    return items
  }

  const isItemActive = (entry: LibraryItemRow): boolean => {
    if (selection?.kind === 'doc') return entry.kind === 'doc' && entry.item_id === selection.docId
    if (selection?.kind === 'todo') return entry.kind === 'todo' && entry.item_id === selection.todoId
    return false
  }

  const renderEntryRow = (entry: LibraryItemRow, depth: number): React.ReactNode => {
    const active = isItemActive(entry)
    return (
      <div
        key={`entry-${entry.entry_id}`}
        className={`notes-tree-row${active ? ' notes-tree-row--active' : ''}`}
        style={{ paddingLeft: 7 + depth * 16 }}
        role="button"
        tabIndex={0}
        onClick={() => onOpenEntry(entry)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onOpenEntry(entry)
          }
        }}
      >
        <span className="notes-tree-arrow notes-tree-arrow--placeholder" aria-hidden>
          <RiArrowRightSLine size={13} />
        </span>
        <span className="notes-tree-icon" aria-hidden>
          {entry.kind === 'todo' ? <RiTodoLine size={15} /> : <RiFileTextLine size={15} />}
        </span>
        <span className="notes-tree-label">{entry.title}</span>
        <span className="notes-tree-hover-actions" onClick={(event) => event.stopPropagation()}>
          <LibraryDropdown items={entryMenu(entry) ?? []} placement="bottomRight">
            <button
              type="button"
              className="notes-tree-mini-btn"
              aria-label={t('notes.library.more')}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <RiMore2Line size={14} />
            </button>
          </LibraryDropdown>
        </span>
      </div>
    )
  }

  const renderFolderRows = (parentId: number | null, depth: number): React.ReactNode[] => {
    const rows: React.ReactNode[] = []
    const children = childFolders(folders, parentId).filter((folder) =>
      searchActive ? folderVisible(folder.id) : true
    )
    for (const folder of children) {
      const open = searchActive ? true : expanded.has(folder.id)
      const hasChildren =
        childFolders(folders, folder.id).length > 0 || directEntries(entries, folder.id).length > 0
      const active = !selection && currentFolderId === folder.id
      const count = countFolderItems(folder.id, folders, entries)
      rows.push(
        <div
          key={`folder-${folder.id}`}
          className={`notes-tree-row${active ? ' notes-tree-row--active' : ''}`}
          style={{ paddingLeft: 7 + depth * 16 }}
          role="button"
          tabIndex={0}
          onClick={() => onOpenFolder(folder.id)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onOpenFolder(folder.id)
            }
          }}
        >
          <button
            type="button"
            className={`notes-tree-arrow${hasChildren ? '' : ' notes-tree-arrow--placeholder'}`}
            aria-label={open ? t('notes.library.collapseFolder') : t('notes.library.expandFolder')}
            tabIndex={hasChildren ? 0 : -1}
            onClick={(event) => {
              event.stopPropagation()
              if (hasChildren) toggleFolder(folder.id)
            }}
          >
            {open ? <RiArrowDownSLine size={14} /> : <RiArrowRightSLine size={14} />}
          </button>
          <span className="notes-tree-icon" aria-hidden>
            {open ? <RiFolderOpenLine size={15} /> : <RiFolderLine size={15} />}
          </span>
          <span className="notes-tree-label">{folder.name}</span>
          <span className="notes-tree-count">{count}</span>
          <span className="notes-tree-hover-actions" onClick={(event) => event.stopPropagation()}>
            <LibraryDropdown items={folderCreateMenu(folder) ?? []} placement="bottomLeft">
              <button
                type="button"
                className="notes-tree-mini-btn"
                title={t('notes.library.createContent')}
                aria-label={t('notes.library.createContent')}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <RiAddLine size={14} />
              </button>
            </LibraryDropdown>
            <LibraryDropdown items={folderMenu(folder) ?? []} placement="bottomRight">
              <button
                type="button"
                className="notes-tree-mini-btn"
                aria-label={t('notes.library.more')}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <RiMore2Line size={14} />
              </button>
            </LibraryDropdown>
          </span>
        </div>
      )
      if (open) {
        rows.push(...renderFolderRows(folder.id, depth + 1))
        const items = directEntries(visibleEntries, folder.id)
        items.forEach((entry) => rows.push(renderEntryRow(entry, depth + 1)))
      }
    }
    if (parentId === null) {
      directEntries(visibleEntries, null).forEach((entry) => rows.push(renderEntryRow(entry, 0)))
    }
    return rows
  }

  const treeRows = renderFolderRows(null, 0)

  return (
    <aside className="notes-lib-sidebar" style={{ width }}>
      <div className="notes-lib-sidebar__top">
        <div className="notes-lib-search">
          <RiSearchLine size={15} />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            placeholder={t('notes.library.searchPlaceholder')}
            aria-label={t('notes.library.searchPlaceholder')}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSearch('')
            }}
          />
        </div>
      </div>

      <div className="notes-lib-switcher">
        <LibraryDropdown
          items={switcherItems}
          onClick={handleSwitchMenu}
          placement="bottomLeft"
          minWidth={272}
          popupClassName="notes-lib-switcher-pop"
        >
          <button
            type="button"
            className="notes-lib-switcher__button"
            aria-haspopup="menu"
            aria-label={t('notes.library.switchLibrary')}
          >
            <span className="notes-lib-switcher__icon">
              <RiBook2Line size={15} />
            </span>
            <span className="notes-lib-switcher__text">
              <span className="notes-lib-switcher__name">{library?.name ?? t('notes.term.library')}</span>
              <span className="notes-lib-switcher__meta">
                {library
                  ? t('notes.library.libraryMeta', {
                      folders: library.folder_count,
                      items: library.item_count
                    })
                  : t('notes.library.loading')}
              </span>
            </span>
            <span className="notes-lib-switcher__chevron" aria-hidden>
              <RiArrowDownSLine size={14} />
            </span>
          </button>
        </LibraryDropdown>
      </div>

      <div className="notes-lib-tree custom-scrollbar" ref={scrollRef}>
        {!snapshot ? (
          <div className="notes-lib-tree-empty">{t('notes.library.loading')}</div>
        ) : treeRows.length === 0 ? (
          <div className="notes-lib-tree-empty">
            {searchActive ? t('notes.search.noResults') : t('notes.library.emptyTreeHint')}
          </div>
        ) : (
          treeRows
        )}
      </div>
    </aside>
  )
}

export default LibrarySidebar
