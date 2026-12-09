/**
 * Database-backed persistence for the conversation todo list (`write_todos`).
 *
 * The store itself is Electron-free and testable; this module is the main-process port that maps
 * the store onto `topic_todos`. Every operation is best-effort: a locked or unavailable database
 * must not break a turn, and the in-memory list keeps working for the session.
 */

import logger from 'electron-log'
import {
  deleteTopicTodos,
  getTopicTodos,
  upsertTopicTodos
} from '../../database/mapper/harness/topic-todo'
import {
  todoStore,
  type TodoItem,
  type TodoPersistencePort
} from '../../runtime/harness/todo-store'

const STATUSES: ReadonlySet<string> = new Set(['pending', 'in_progress', 'completed'])

/**
 * Decode one stored list, dropping malformed entries instead of failing the whole row.
 * @param raw - stored JSON text.
 * @returns the decoded list, or `null` when the payload is not an array.
 */
function decodeItems(raw: string): TodoItem[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const items: TodoItem[] = []
  for (const entry of parsed) {
    if (entry === null || typeof entry !== 'object') continue
    const value = entry as { content?: unknown; status?: unknown; activeForm?: unknown }
    if (typeof value.content !== 'string' || typeof value.status !== 'string') continue
    if (!STATUSES.has(value.status)) continue
    items.push({
      content: value.content,
      status: value.status as TodoItem['status'],
      ...(typeof value.activeForm === 'string' ? { activeForm: value.activeForm } : {})
    })
  }
  return items
}

const port: TodoPersistencePort = {
  async load(topicId: number): Promise<TodoItem[] | null> {
    try {
      const row = await getTopicTodos(topicId)
      return row ? decodeItems(row.items) : null
    } catch (err) {
      logger.warn('[Todo] Failed to load the persisted task list:', err)
      return null
    }
  },
  async save(topicId: number, todos: TodoItem[]): Promise<void> {
    try {
      await upsertTopicTodos(topicId, JSON.stringify(todos))
    } catch (err) {
      logger.warn('[Todo] Failed to persist the task list:', err)
    }
  },
  async remove(topicId: number): Promise<void> {
    try {
      await deleteTopicTodos(topicId)
    } catch (err) {
      logger.warn('[Todo] Failed to delete the persisted task list:', err)
    }
  }
}

let installed = false

/** Attach the database port to the process-wide store (idempotent). */
export function installTodoPersistence(): void {
  if (installed) return
  installed = true
  todoStore.attachPersistence(port)
}
