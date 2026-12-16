import type { MenuProps } from '@renderer/ui'
import {
  RiCheckboxCircleLine,
  RiDeleteBinLine,
  RiEditLine,
  RiFileTextLine,
  RiFolderAddLine,
  RiShareLine
} from '@remixicon/react'
import type { LibraryFolderRow } from '../../../../../shared/notes/types'

type LibraryTranslateKey =
  | 'notes.doc.create'
  | 'notes.todo.create'
  | 'notes.library.newFolder'
  | 'notes.library.viewGraph'
  | 'notes.library.renameFolder'
  | 'notes.library.deleteFolder'
type LibraryTranslate = (key: LibraryTranslateKey) => string
type LibraryMenuItems = NonNullable<MenuProps['items']>

export interface FolderCreateMenuActions {
  onCreateDoc: (folderId: number) => void
  onCreateTodo: (folderId: number) => void
  onCreateFolder: (parentId: number) => void
}

export interface FolderMenuActions {
  onOpenGraph: (folderId: number) => void
  onRenameFolder: (folder: LibraryFolderRow) => void
  onDeleteFolder: (folder: LibraryFolderRow) => void
}

/** Shared `+` menu for folder cards and sidebar rows: document, todo, subfolder. */
export function buildFolderCreateMenu(
  folder: LibraryFolderRow,
  t: LibraryTranslate,
  actions: FolderCreateMenuActions
): LibraryMenuItems {
  return [
    {
      key: 'new:doc',
      label: t('notes.doc.create'),
      icon: <RiFileTextLine size={14} />,
      onClick: () => actions.onCreateDoc(folder.id)
    },
    {
      key: 'new:todo',
      label: t('notes.todo.create'),
      icon: <RiCheckboxCircleLine size={14} />,
      onClick: () => actions.onCreateTodo(folder.id)
    },
    {
      key: 'new:folder',
      label: t('notes.library.newFolder'),
      icon: <RiFolderAddLine size={14} />,
      onClick: () => actions.onCreateFolder(folder.id)
    }
  ]
}

/** Shared `⋯` menu for folder cards and sidebar rows: knowledge graph, rename, delete. */
export function buildFolderMenu(
  folder: LibraryFolderRow,
  t: LibraryTranslate,
  actions: FolderMenuActions
): LibraryMenuItems {
  return [
    {
      key: 'graph',
      label: t('notes.library.viewGraph'),
      icon: <RiShareLine size={14} />,
      onClick: () => actions.onOpenGraph(folder.id)
    },
    {
      key: 'rename',
      label: t('notes.library.renameFolder'),
      icon: <RiEditLine size={14} />,
      onClick: () => actions.onRenameFolder(folder)
    },
    {
      key: 'delete',
      label: t('notes.library.deleteFolder'),
      icon: <RiDeleteBinLine size={14} />,
      danger: true,
      onClick: () => actions.onDeleteFolder(folder)
    }
  ]
}
