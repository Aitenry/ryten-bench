import type {
  DocRow,
  DocWithContent,
  GraphAppendResult,
  GraphBuildComplete,
  GraphBuildError,
  GraphBuildJob,
  GraphBuildProgress,
  GraphData,
  GraphEntity,
  GraphScope,
  EntryMoveInput,
  FolderInput,
  FolderUpdates,
  LibraryItemLocation,
  LibraryRow,
  LibrarySnapshot,
  PlacementInput,
  TaskDependencyRow,
  TodoItemRow,
  TodoItemWriteUpdate
} from '../../../shared/notes/types'

/**
 * Thin wrapper over the notes plugin's main-process channels.
 *
 * The method grouping matches the notes domains in names, parameters and return types, while the
 * implementation goes through the single generic bridge exposed by preload
 * (`window.api.system.invoke/on`, channel names `notes:*`).
 *
 * The contract lives in src/main/ipc/notes/*.ts; types come from shared/notes/types.ts
 * (cross-process DTOs with zero runtime dependencies).
 */
const invoke = window.api.system.invoke

export const notesApi = {
  /* ── To-do items ── */
  todoItems: {
    getById: (id: number) => invoke('notes:todo-items-get-by-id', id) as Promise<TodoItemRow[]>,
    /** Bounded page of the todo list (limit/offset); callers that need every row must page. */
    getAll: (limit?: number, offset?: number) =>
      invoke('notes:todo-items-get-schedule', limit, offset) as Promise<TodoItemRow[]>,
    update: (id: number, updates: TodoItemWriteUpdate) =>
      invoke('notes:todo-items-update', id, updates) as Promise<boolean>,
    delete: (id: number) => invoke('notes:todo-items-delete', id) as Promise<boolean>
  },

  /* ── Task dependencies ── */
  taskDependencies: {
    add: (taskId: number, dependsOnTaskId: number) =>
      invoke('notes:task-deps-add', taskId, dependsOnTaskId) as Promise<number>,
    delete: (taskId: number, dependsOnTaskId: number) =>
      invoke('notes:task-deps-delete', taskId, dependsOnTaskId) as Promise<boolean>,
    getAll: () => invoke('notes:task-deps-get-all') as Promise<TaskDependencyRow[]>
  },

  /* ── Document library ── */
  docs: {
    getById: (id: number) => invoke('notes:doc-get-by-id', id) as Promise<DocWithContent | null>,
    listInScope: (scope: GraphScope) =>
      invoke('notes:doc-list-in-scope', {
        libraryId: scope.libraryId,
        folderId: scope.folderId ?? undefined
      }) as Promise<Array<{ id: number; title: string }>>,
    update: (
      id: number,
      updates: Partial<Omit<DocRow, 'id' | 'created_at'>> & {
        image?: string | null
        content?: string | null
      }
    ) => invoke('notes:doc-update', id, updates) as Promise<boolean>,
    delete: (id: number) => invoke('notes:doc-delete', id) as Promise<boolean>,
    exportDocument: (id: number) => invoke('notes:doc-export', id) as Promise<boolean>
  },

  /* ── Unified multi-library model ── */
  library: {
    list: () => invoke('notes:library-list') as Promise<LibraryRow[]>,
    add: (input: { name: string; summary?: string | null }) =>
      invoke('notes:library-add', input) as Promise<number>,
    update: (
      id: number,
      updates: { name?: string; summary?: string | null; sortOrder?: number }
    ) => invoke('notes:library-update', id, updates) as Promise<boolean>,
    delete: (id: number) => invoke('notes:library-delete', id) as Promise<boolean>,
    snapshot: (libraryId: number) =>
      invoke('notes:library-snapshot', libraryId) as Promise<LibrarySnapshot | null>,
    locateItem: (kind: 'doc' | 'todo', itemId: number) =>
      invoke('notes:library-locate-item', kind, itemId) as Promise<LibraryItemLocation | null>,
    addFolder: (input: FolderInput) =>
      invoke('notes:library-folder-add', input) as Promise<number>,
    updateFolder: (id: number, updates: FolderUpdates) =>
      invoke('notes:library-folder-update', id, updates) as Promise<boolean>,
    deleteFolder: (id: number, options?: { deleteContents?: boolean }) =>
      invoke('notes:library-folder-delete', id, options) as Promise<boolean>,
    moveFolder: (id: number, parentId: number | null, sortOrder?: number) =>
      invoke('notes:library-folder-move', id, parentId, sortOrder) as Promise<boolean>,
    placeEntry: (input: PlacementInput) =>
      invoke('notes:library-entry-place', input) as Promise<number>,
    moveEntry: (entryId: number, input: EntryMoveInput) =>
      invoke('notes:library-entry-move', entryId, input) as Promise<boolean>,
    removeEntry: (entryId: number) =>
      invoke('notes:library-entry-remove', entryId) as Promise<boolean>,
    reorderEntries: (libraryId: number, folderId: number | null, entryIds: number[]) =>
      invoke('notes:library-entry-reorder', libraryId, folderId, entryIds) as Promise<boolean>,
    createDoc: (input: {
      libraryId: number
      folderId: number | null
      title: string
      summary?: string | null
      tags?: string | null
      content?: string | null
    }) => invoke('notes:library-create-doc', input) as Promise<number>,
    createTodo: (input: {
      libraryId: number
      folderId: number | null
      title: string
      content?: string | null
      summary?: string | null
      tags?: string | null
      due_date?: string | null
      priority?: number
      image?: string | null
    }) => invoke('notes:library-create-todo', input) as Promise<number>
  },

  /* ── Knowledge graph (data query / build / append + three event channels) ── */
  graph: {
    getData: (scope: GraphScope, typeFilter?: string, docIds?: number[]) =>
      invoke('notes:graph-data-get', scope, typeFilter, docIds) as Promise<GraphData>,
    getEntity: (entityId: number) =>
      invoke('notes:graph-entity-get', entityId) as Promise<GraphEntity | null>,
    searchEntities: (scope: GraphScope, query: string) =>
      invoke('notes:graph-entity-search', scope, query) as Promise<GraphEntity[]>,
    updateEntity: (id: number, updates: Record<string, unknown>) =>
      invoke('notes:graph-entity-update', id, updates) as Promise<boolean>,
    deleteEntity: (id: number) => invoke('notes:graph-entity-delete', id) as Promise<boolean>,
    deleteRelation: (id: number) => invoke('notes:graph-relation-delete', id) as Promise<boolean>,
    getBuildStatus: (scope: GraphScope) =>
      invoke('notes:graph-build-status', scope) as Promise<GraphBuildJob | null>,
    /**
     * Start a graph build. Migration note: the main-process side used to be
     * `ipcMain.on('graph-build-start')`; it now goes through ctx.registerIpc (handle only), so
     * this changed from send to invoke; progress/complete/error are still delivered through the
     * three notes:graph-build-* event channels.
     */
    buildGraph: (scope: GraphScope, config?: Record<string, unknown>) =>
      invoke('notes:graph-build-start', scope, config) as Promise<void>,
    appendDocs: (scope: GraphScope, docIds: number[]) =>
      invoke('notes:graph-docs-append', scope, docIds) as Promise<GraphAppendResult>,
    getProcessedDocIds: (scope: GraphScope) =>
      invoke('notes:graph-processed-docs-get', scope) as Promise<number[]>,
    /**
     * Subscribe to build progress/complete/error (main process → renderer).
     * Goes through the generic bridge `window.api.system.on`: channels must be declared by the
     * plugin via `ctx.registerEvent` to enter the preload allowlist, and **this call throws when
     * the plugin is disabled** — callers (BuildProgressProvider) must try/catch and degrade,
     * otherwise the exception escapes useEffect and unmounts the whole render tree (blank screen).
     */
    onBuildProgress: (callback: (progress: GraphBuildProgress) => void) =>
      window.api.system.on('notes:graph-build-progress', (data) =>
        callback(data as GraphBuildProgress)
      ),
    onBuildComplete: (callback: (result: GraphBuildComplete) => void) =>
      window.api.system.on('notes:graph-build-complete', (data) =>
        callback(data as GraphBuildComplete)
      ),
    onBuildError: (callback: (error: GraphBuildError) => void) =>
      window.api.system.on('notes:graph-build-error', (data) => callback(data as GraphBuildError))
  }
}

export default notesApi
