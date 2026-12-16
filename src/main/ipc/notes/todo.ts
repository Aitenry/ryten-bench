import logger from 'electron-log'
import { mainMessages } from '../../i18n'
import type { IpcHandlerMap } from '../register'
import {
  getTodoItemById,
  getAllTodoItems,
  deleteTodoItem,
  updateTodoItem,
  TodoItemWriteUpdate
} from '../../database/mapper/notes/todo'
import {
  addDependency,
  deleteDependency,
  deleteAllDependenciesForTask,
  getAllDependencies
} from '../../database/mapper/notes/todo-dependencies'

/**
 * Cheap IPC-boundary validation for dependency ids: the renderer, tools and devtools can invoke the
 * channel with anything, and a non-integer id would reach the mapper as a meaningless key. The write
 * core re-validates self-edges/cycles inside the transaction (NOTES-04).
 */
function requireTaskId(value: unknown, channel: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${channel}: task id must be a positive integer`)
  }
  return value
}

/**
 * Todo items + task dependency IPC handler map (the library's first domain).
 *
 * All channel names are `notes:<channel>`; they are mounted at startup by
 * `src/main/system/notes.ts` and removed on exit.
 *
 * Migration note: the 14 flat channels (`todo-items-*` / `task-deps-*`) of the old
 * `src/main/ipc/todo.ts` were renamed one by one, with parameters and return types unchanged and
 * only ipcMain's `_event` parameter dropped.
 */
export const todoIpcHandlers: IpcHandlerMap = {
  'notes:todo-items-get-by-id': async (id: number) => {
    try {
      return await getTodoItemById(id)
    } catch (error) {
      logger.error('Error in notes:todo-items-get-by-id:', error)
      throw error
    }
  },

  'notes:todo-items-get-schedule': async (limit?: number, offset?: number) => {
    try {
      // Bounded by default (PERF-05): the mapper caps the page at TODO_LIST_MAX_LIMIT; callers that
      // need another window pass limit/offset, existing no-arg callers keep working unchanged.
      return await getAllTodoItems(limit, offset)
    } catch (error) {
      logger.error('Error in notes:todo-items-get-schedule:', error)
      throw error
    }
  },

  'notes:todo-items-update': async (id: number, updates: TodoItemWriteUpdate) => {
    try {
      // Status enum validation (fix: any integer used to be writable while the frontend only
      // accepts 0/1/2; null is rejected too)
      if (updates.status !== undefined && ![0, 1, 2].includes(updates.status ?? -1)) {
        throw new Error(mainMessages().error.invalidStatus)
      }
      return await updateTodoItem(id, updates)
    } catch (error) {
      logger.error('Error in notes:todo-items-update:', error)
      throw error
    }
  },

  'notes:todo-items-delete': async (id: number) => {
    try {
      const result = await deleteTodoItem(id)
      // Also clean up all dependency relations of this task
      deleteAllDependenciesForTask(id).catch((err) =>
        logger.error('Failed to delete dependencies for todo:', err)
      )
      return result
    } catch (error) {
      logger.error('Error in notes:todo-items-delete:', error)
      throw error
    }
  },

  // --- Task dependencies ---
  'notes:task-deps-add': async (taskId: number, dependsOnTaskId: number) => {
    try {
      return await addDependency(
        requireTaskId(taskId, 'notes:task-deps-add'),
        requireTaskId(dependsOnTaskId, 'notes:task-deps-add')
      )
    } catch (error) {
      logger.error('Error in notes:task-deps-add:', error)
      throw error
    }
  },

  'notes:task-deps-delete': async (taskId: number, dependsOnTaskId: number) => {
    try {
      return await deleteDependency(
        requireTaskId(taskId, 'notes:task-deps-delete'),
        requireTaskId(dependsOnTaskId, 'notes:task-deps-delete')
      )
    } catch (error) {
      logger.error('Error in notes:task-deps-delete:', error)
      throw error
    }
  },

  'notes:task-deps-get-all': async () => {
    try {
      return await getAllDependencies()
    } catch (error) {
      logger.error('Error in notes:task-deps-get-all:', error)
      throw error
    }
  }
}

export default todoIpcHandlers
