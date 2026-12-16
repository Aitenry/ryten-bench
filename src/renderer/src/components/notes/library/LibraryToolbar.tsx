import React from 'react'
import type { MenuProps } from '@renderer/ui'
import {
  RiAddLine,
  RiCheckLine,
  RiCheckboxCircleLine,
  RiFileTextLine,
  RiFolderAddLine,
  RiFolderLine,
  RiLayoutGridLine,
  RiListCheck,
  RiMore2Line,
  RiRefreshLine,
  RiSettings3Line,
  RiShareLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import LibraryDropdown from './LibraryDropdown'
import type { LibraryPrefs, LibrarySortKey, LibraryViewMode } from './library-types'

interface LibraryToolbarProps {
  prefs: LibraryPrefs
  onChange: (patch: Partial<LibraryPrefs>) => void
  showViewMenu: boolean
  onNewDoc: () => void
  onNewTodo: () => void
  onNewFolder: () => void
  onManageLibraries: () => void
  onRefresh?: () => void
  onOpenGraph?: () => void
}

type SortLabelKey =
  | 'notes.library.sortManual'
  | 'notes.library.sortModified'
  | 'notes.library.sortCreated'
  | 'notes.library.sortTitle'

type ViewLabelKey = 'notes.library.viewGrid' | 'notes.library.viewList'

const SORT_KEYS: Array<{ key: LibrarySortKey; labelKey: SortLabelKey }> = [
  { key: 'manual', labelKey: 'notes.library.sortManual' },
  { key: 'modified', labelKey: 'notes.library.sortModified' },
  { key: 'created', labelKey: 'notes.library.sortCreated' },
  { key: 'title', labelKey: 'notes.library.sortTitle' }
]

const VIEW_KEYS: Array<{ key: LibraryViewMode; labelKey: ViewLabelKey; icon: React.ReactNode }> = [
  { key: 'grid', labelKey: 'notes.library.viewGrid', icon: <RiLayoutGridLine size={14} /> },
  { key: 'list', labelKey: 'notes.library.viewList', icon: <RiListCheck size={14} /> }
]

const LibraryToolbar: React.FC<LibraryToolbarProps> = ({
  prefs,
  onChange,
  showViewMenu,
  onNewDoc,
  onNewTodo,
  onNewFolder,
  onManageLibraries,
  onRefresh,
  onOpenGraph
}) => {
  const { t } = useTranslation()

  const checkLabel = (text: string, selected: boolean, icon?: React.ReactNode): React.ReactNode => (
    <span className="notes-lib-menu-label">
      {icon && <span className="notes-lib-menu-label__icon">{icon}</span>}
      <span className="notes-lib-menu-label__text">{text}</span>
      {selected && <RiCheckLine size={14} className="notes-lib-menu-label__check" />}
    </span>
  )

  const viewMenuItems: MenuProps['items'] = [
    {
      key: 'group-view',
      type: 'group',
      label: t('notes.library.view'),
      children: VIEW_KEYS.map((item) => ({
        key: `view:${item.key}`,
        label: checkLabel(t(item.labelKey), prefs.viewMode === item.key, item.icon)
      }))
    },
    { type: 'divider' },
    {
      key: 'group-sort',
      type: 'group',
      label: t('notes.library.sortBy'),
      children: SORT_KEYS.map((item) => ({
        key: `sort:${item.key}`,
        label: checkLabel(t(item.labelKey), prefs.sortBy === item.key)
      }))
    },
    { type: 'divider' },
    {
      key: 'folders:first',
      label: checkLabel(
        t('notes.library.foldersFirst'),
        prefs.foldersFirst,
        <RiFolderLine size={14} />
      )
    }
  ]

  const handleViewMenuClick: MenuProps['onClick'] = ({ key }) => {
    if (key === 'view:grid' || key === 'view:list') {
      onChange({ viewMode: key === 'view:list' ? 'list' : 'grid' })
      return
    }
    if (key.startsWith('sort:')) {
      const sortBy = key.slice('sort:'.length) as LibrarySortKey
      if (SORT_KEYS.some((item) => item.key === sortBy)) onChange({ sortBy })
      return
    }
    if (key === 'folders:first') onChange({ foldersFirst: !prefs.foldersFirst })
  }

  const createMenuItems: MenuProps['items'] = [
    {
      key: 'new:doc',
      label: t('notes.doc.create'),
      icon: <RiFileTextLine size={14} />
    },
    {
      key: 'new:todo',
      label: t('notes.todo.create'),
      icon: <RiCheckboxCircleLine size={14} />
    },
    {
      key: 'new:folder',
      label: t('notes.library.newFolder'),
      icon: <RiFolderAddLine size={14} />
    }
  ]

  const handleCreateMenuClick: MenuProps['onClick'] = ({ key }) => {
    if (key === 'new:doc') onNewDoc()
    else if (key === 'new:todo') onNewTodo()
    else if (key === 'new:folder') onNewFolder()
  }

  const moreMenuItems: MenuProps['items'] = [
    ...(onOpenGraph
      ? [
          {
            key: 'open-graph',
            label: t('notes.library.viewLibraryGraph'),
            icon: <RiShareLine size={14} />
          }
        ]
      : []),
    ...(onRefresh
      ? [
          {
            key: 'refresh',
            label: t('notes.library.refresh'),
            icon: <RiRefreshLine size={14} />
          }
        ]
      : []),
    {
      key: 'manage-libraries',
      label: t('notes.library.manageLibraries'),
      icon: <RiSettings3Line size={14} />
    }
  ]

  return (
    <div className="notes-lib-topbar-actions">
      <LibraryDropdown items={createMenuItems} onClick={handleCreateMenuClick} placement="bottomRight">
        <button
          type="button"
          className="notes-lib-topbar-btn"
          aria-label={t('notes.library.create')}
          title={t('notes.library.create')}
        >
          <RiAddLine size={17} />
        </button>
      </LibraryDropdown>
      {showViewMenu && (
        <LibraryDropdown items={viewMenuItems} onClick={handleViewMenuClick} placement="bottomRight" minWidth={228}>
          <button
            type="button"
            className="notes-lib-topbar-btn"
            aria-label={t('notes.library.viewMenu')}
            title={t('notes.library.viewMenu')}
          >
            {prefs.viewMode === 'list' ? <RiListCheck size={16} /> : <RiLayoutGridLine size={16} />}
          </button>
        </LibraryDropdown>
      )}
      <LibraryDropdown
        items={moreMenuItems}
        placement="bottomRight"
        onClick={({ key }) => {
          if (key === 'refresh') onRefresh?.()
          else if (key === 'manage-libraries') onManageLibraries()
          else if (key === 'open-graph') onOpenGraph?.()
        }}
      >
        <button
          type="button"
          className="notes-lib-topbar-btn"
          aria-label={t('notes.library.more')}
          title={t('notes.library.more')}
        >
          <RiMore2Line size={17} />
        </button>
      </LibraryDropdown>
    </div>
  )
}

export default LibraryToolbar
