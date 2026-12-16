import React, { useMemo } from 'react'
import { theme } from '@renderer/ui'
import type { MenuProps } from '@renderer/ui'
import {
  RiCheckboxBlankCircleLine,
  RiCheckboxCircleLine,
  RiDeleteBinLine,
  RiEditLine,
  RiFileTextLine,
  RiFolder2Line,
  RiFolderAddLine,
  RiPlayCircleLine,
  RiRefreshLine,
  RiShareLine
} from '@remixicon/react'
import dayjs from 'dayjs'
import { useTranslation } from '@renderer/i18n'
import type {
  LibraryFolderRow,
  LibraryItemRow,
  LibrarySnapshot
} from '../../../../../shared/notes/types'
import {
  FolderCard,
  LibraryActionButton,
  LibraryEmpty,
  LibraryList,
  NoteCard,
  type LibraryListRow
} from './LibraryCards'
import {
  buildFolderPreview,
  childFolders,
  countFolderItems,
  directEntries,
  formatLibraryDate,
  parseLibraryTags,
  plainPreview,
  sortLibraryEntries,
  type LibraryPrefs
} from './library-types'

interface LibraryHomeProps {
  snapshot: LibrarySnapshot
  folderId: number | null
  prefs: LibraryPrefs
  onCreateDoc: (folderId: number | null) => void
  onCreateTodo: (folderId: number | null) => void
  onCreateFolder: (parentId: number | null) => void
  onOpenFolder: (folderId: number) => void
  onOpenEntry: (entry: LibraryItemRow) => void
  onDeleteEntry: (entry: LibraryItemRow) => void
  onSetTodoStatus: (entry: LibraryItemRow, status: number) => void
  onRenameFolder: (folder: LibraryFolderRow) => void
  onDeleteFolder: (folder: LibraryFolderRow) => void
  onOpenGraph: (folderId: number | null) => void
}

type PageEntry =
  | {
      kind: 'folder'
      title: string
      updatedAt?: string | null
      createdAt?: string | null
      isFolder: true
      folder: LibraryFolderRow
    }
  | {
      kind: 'item'
      title: string
      updatedAt?: string | null
      createdAt?: string | null
      isFolder: false
      entry: LibraryItemRow
    }

const LibraryHome: React.FC<LibraryHomeProps> = ({
  snapshot,
  folderId,
  prefs,
  onCreateDoc,
  onCreateTodo,
  onCreateFolder,
  onOpenFolder,
  onOpenEntry,
  onDeleteEntry,
  onSetTodoStatus,
  onRenameFolder,
  onDeleteFolder,
  onOpenGraph
}) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const { library, folders, entries } = snapshot
  const currentFolder = folderId != null ? (folders.find((folder) => folder.id === folderId) ?? null) : null

  const statusMeta = (
    status?: number | null
  ): { icon: React.ReactNode; color: string; label: string; nextStatus: number; nextLabel: string } => {
    const value = status ?? 0
    if (value === 2) {
      return {
        icon: <RiCheckboxCircleLine size={15} />,
        color: token.colorSuccess,
        label: t('notes.status.done'),
        nextStatus: 0,
        nextLabel: t('notes.todo.actionReactivate')
      }
    }
    if (value === 1) {
      return {
        icon: <RiPlayCircleLine size={15} />,
        color: token.colorWarning,
        label: t('notes.status.doing'),
        nextStatus: 2,
        nextLabel: t('notes.todo.actionComplete')
      }
    }
    return {
      icon: <RiCheckboxBlankCircleLine size={15} />,
      color: token.colorTextSecondary,
      label: t('notes.status.pending'),
      nextStatus: 1,
      nextLabel: t('notes.todo.actionStart')
    }
  }

  const folderMenu = (folder: LibraryFolderRow): MenuProps['items'] => [
    {
      key: 'open',
      label: t('common.action.open'),
      icon: <RiFolder2Line size={14} />,
      onClick: () => onOpenFolder(folder.id)
    },
    {
      key: 'graph',
      label: t('notes.library.viewGraph'),
      icon: <RiShareLine size={14} />,
      onClick: () => onOpenGraph(folder.id)
    },
    {
      key: 'new-doc',
      label: t('notes.doc.create'),
      icon: <RiFileTextLine size={14} />,
      onClick: () => onCreateDoc(folder.id)
    },
    {
      key: 'new-todo',
      label: t('notes.todo.create'),
      icon: <RiCheckboxCircleLine size={14} />,
      onClick: () => onCreateTodo(folder.id)
    },
    {
      key: 'new-folder',
      label: t('notes.library.newFolder'),
      icon: <RiFolderAddLine size={14} />,
      onClick: () => onCreateFolder(folder.id)
    },
    { type: 'divider' },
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
      const meta = statusMeta(entry.status)
      items.push({
        key: 'status',
        label: meta.nextLabel,
        icon: <RiRefreshLine size={14} />,
        onClick: () => onSetTodoStatus(entry, meta.nextStatus)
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

  const pageEntries = useMemo((): PageEntry[] => {
    const children = childFolders(folders, folderId)
    const items = directEntries(entries, folderId)
    const raw: PageEntry[] = [
      ...children.map(
        (folder): PageEntry => ({
          kind: 'folder',
          title: folder.name,
          updatedAt: folder.updated_at,
          createdAt: folder.created_at,
          isFolder: true,
          folder
        })
      ),
      ...items.map(
        (entry): PageEntry => ({
          kind: 'item',
          title: entry.title,
          updatedAt: entry.updated_at,
          createdAt: entry.created_at,
          isFolder: false,
          entry
        })
      )
    ]
    return sortLibraryEntries(raw, prefs)
  }, [folders, entries, folderId, prefs])

  const listRows = useMemo((): LibraryListRow[] => {
    return pageEntries.map((pageEntry) => {
      if (pageEntry.kind === 'folder') {
        return {
          id: `folder-${pageEntry.folder.id}`,
          title: pageEntry.folder.name,
          icon: <RiFolder2Line size={15} style={{ color: token.colorTextTertiary }} />,
          meta: t('notes.library.itemCount', {
            count: countFolderItems(pageEntry.folder.id, folders, entries)
          }),
          updatedAt: pageEntry.updatedAt,
          createdAt: pageEntry.createdAt,
          onClick: () => onOpenFolder(pageEntry.folder.id),
          menuItems: folderMenu(pageEntry.folder)
        }
      }
      const entry = pageEntry.entry
      if (entry.kind === 'todo') {
        const meta = statusMeta(entry.status)
        return {
          id: `entry-${entry.entry_id}`,
          title: entry.title,
          icon: <span style={{ color: meta.color, display: 'flex' }}>{meta.icon}</span>,
          meta: meta.label,
          updatedAt: entry.updated_at,
          createdAt: entry.created_at,
          onClick: () => onOpenEntry(entry),
          menuItems: entryMenu(entry)
        }
      }
      return {
        id: `entry-${entry.entry_id}`,
        title: entry.title,
        icon: <RiFileTextLine size={15} style={{ color: token.colorTextTertiary }} />,
        meta: t('notes.library.wordCount', { count: entry.word_count }),
        updatedAt: entry.updated_at,
        createdAt: entry.created_at,
        onClick: () => onOpenEntry(entry),
        menuItems: entryMenu(entry)
      }
    })
    // Menu builders only close over stable callbacks and translation tokens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageEntries, folders, entries, token.colorTextTertiary, t])

  const renderFolderCard = (folder: LibraryFolderRow): React.ReactNode => (
    <FolderCard
      key={`folder-${folder.id}`}
      title={folder.name}
      countLabel={t('notes.library.itemCount', {
        count: countFolderItems(folder.id, folders, entries)
      })}
      preview={buildFolderPreview(folder, folders, entries)}
      onClick={() => onOpenFolder(folder.id)}
      createAction={{ label: t('notes.doc.create'), onClick: () => onCreateDoc(folder.id) }}
      menuItems={folderMenu(folder)}
    />
  )

  const renderEntryCard = (entry: LibraryItemRow): React.ReactNode => {
    const isTodo = entry.kind === 'todo'
    if (isTodo) {
      const meta = statusMeta(entry.status)
      const overdue =
        (entry.status ?? 0) !== 2 && Boolean(entry.due_date) && dayjs(entry.due_date).isBefore(dayjs(), 'day')
      const dueNode = entry.due_date ? (
        <span style={{ color: overdue ? token.colorError : undefined }}>
          {overdue ? t('notes.todo.overduePrefix') : ''}
          {t('notes.library.dueAt', {
            date: dayjs(entry.due_date).isValid()
              ? dayjs(entry.due_date).format('MM-DD')
              : String(entry.due_date).slice(5)
          })}
        </span>
      ) : (
        t('notes.library.updatedAt', { date: formatLibraryDate(entry.updated_at) })
      )
      return (
        <NoteCard
          key={`entry-${entry.entry_id}`}
          title={entry.title}
          summary={entry.summary || plainPreview(entry.content)}
          tags={parseLibraryTags(entry.tags)}
          cover={entry.cover}
          leading={
            <span className="notes-note-card__leading" style={{ color: meta.color }} aria-hidden>
              {meta.icon}
            </span>
          }
          footerLeft={dueNode}
          footerRight={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: meta.color,
                  display: 'inline-block'
                }}
              />
              {meta.label}
            </span>
          }
          onClick={() => onOpenEntry(entry)}
          menuItems={entryMenu(entry)}
        />
      )
    }
    return (
      <NoteCard
        key={`entry-${entry.entry_id}`}
        title={entry.title}
        summary={entry.summary}
        tags={parseLibraryTags(entry.tags)}
        cover={entry.cover}
        footerLeft={t('notes.library.updatedAt', { date: formatLibraryDate(entry.updated_at) })}
        footerRight={
          entry.word_count > 0 ? t('notes.library.wordCount', { count: entry.word_count }) : undefined
        }
        onClick={() => onOpenEntry(entry)}
        menuItems={entryMenu(entry)}
      />
    )
  }

  if (pageEntries.length === 0) {
    const isRoot = folderId == null
    return (
      <div className="notes-lib-view custom-scrollbar">
        <div className="notes-lib-inner">
          <LibraryEmpty
            icon={<RiFolder2Line size={26} />}
            title={
              isRoot
                ? t('notes.library.emptyLibraryTitle', { name: library.name })
                : t('notes.library.emptyFolderTitle')
            }
            hint={isRoot ? t('notes.library.emptyLibraryHint') : t('notes.library.emptyFolderHint')}
            actions={
              <>
                <LibraryActionButton
                  onClick={() => onCreateDoc(folderId)}
                  icon={<RiFileTextLine size={14} />}
                  label={t('notes.doc.create')}
                />
                <LibraryActionButton
                  onClick={() => onCreateTodo(folderId)}
                  icon={<RiCheckboxCircleLine size={14} />}
                  label={t('notes.todo.create')}
                />
                <LibraryActionButton
                  onClick={() => onCreateFolder(folderId)}
                  icon={<RiFolderAddLine size={14} />}
                  label={t('notes.library.newFolder')}
                />
              </>
            }
          />
        </div>
      </div>
    )
  }

  return (
    <div className="notes-lib-view custom-scrollbar">
      <div className="notes-lib-inner" data-library-page={currentFolder ? currentFolder.id : 'root'}>
        {prefs.viewMode === 'list' ? (
          <LibraryList rows={listRows} />
        ) : (
          <div className="notes-lib-grid">
            {pageEntries.map((pageEntry) =>
              pageEntry.kind === 'folder'
                ? renderFolderCard(pageEntry.folder)
                : renderEntryCard(pageEntry.entry)
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export default LibraryHome
