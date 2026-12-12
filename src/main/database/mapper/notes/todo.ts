import { and, asc, count, desc, eq, ne, sql, type SQL } from 'drizzle-orm'
import logger from 'electron-log'
import { changeRecorder, recordingEnabled } from '../../../data-platform/live.ts'
import { withOrm } from '../../orm'
import { todo_items } from '../../schema'
import { addTodoItemTx, deleteTodoItemTx, updateTodoItemTx } from './todo-transaction'
import {
  clampTodoListLimit,
  clampTodoListOffset,
  TODO_LIST_DEFAULT_LIMIT
} from './todo-list-limits'

/** Todo item row (fields inferred from schema) */
export type TodoItemRow = typeof todo_items.$inferSelect

export interface PaginatedResult<T> {
  items: T[]
  hasMore: boolean
  total: number
}

/**
 * Server-side filter of the todo list (the mapping of the `materials_todos_search` parameters).
 * Rows with a NULL status/priority semantically hold the default 0, so a `0` filter includes them.
 */
export interface TodoListFilter {
  status?: number
  priority?: number
  category?: string
  /** Case-insensitive substring over title / content / category. */
  query?: string
  /** Defaults to `true` (the UI default); `false` hides completed rows. */
  includeDone?: boolean
}

/** One accurate page of todos: `total` is the exact size of the filtered set, not the page size. */
export interface TodoListPage {
  items: TodoItemRow[]
  total: number
  hasMore: boolean
}

/** Default/ceiling page size of the filtered tool query (the tool schema caps pageSize at 100). */
export const TODO_LIST_QUERY_DEFAULT_PAGE_SIZE = 20
export const TODO_LIST_QUERY_MAX_PAGE_SIZE = 100

/**
 * Builds the SQL predicate of {@link queryTodoItems}. Filtering happens in the database so paging and
 * `total` are exact for any number of rows: filtering an already-bounded page in memory silently
 * omitted rows beyond the page ceiling and reported a wrong total (PERF-05/N4).
 */
function todoFilterConditions(filter: TodoListFilter): SQL[] {
  const conditions: SQL[] = []
  if (filter.includeDone === false) {
    // `status` is nullable and semantically defaults to 0, so NULL rows are not completed.
    conditions.push(sql`(${todo_items.status} is null or ${todo_items.status} <> 2)`)
  }
  if (filter.status !== undefined) {
    conditions.push(
      filter.status === 0
        ? sql`(${todo_items.status} is null or ${todo_items.status} = 0)`
        : sql`${todo_items.status} = ${filter.status}`
    )
  }
  if (filter.priority !== undefined) {
    conditions.push(
      filter.priority === 0
        ? sql`(${todo_items.priority} is null or ${todo_items.priority} = 0)`
        : sql`${todo_items.priority} = ${filter.priority}`
    )
  }
  const category = filter.category?.trim()
  if (category) conditions.push(sql`${todo_items.category} = ${category}`)
  const query = filter.query?.trim().toLowerCase()
  if (query) {
    // `strpos` keeps the query literal (no LIKE wildcard interpretation) and matches the previous
    // in-memory behaviour: case-insensitive substring of title, body or category.
    conditions.push(sql`(
      strpos(lower(coalesce(${todo_items.title}, '')), ${query}) > 0
      or strpos(lower(coalesce(${todo_items.content}, '')), ${query}) > 0
      or strpos(lower(coalesce(${todo_items.category}, '')), ${query}) > 0
    )`)
  }
  return conditions
}


// --- Query by id ---
async function getTodoItemById(id: number): Promise<TodoItemRow[]> {
  return withOrm('getTodoItemById', async (db) => {
    const rows = await db.select().from(todo_items).where(eq(todo_items.id, id))
    logger.info(`Query by id=${id} returned ${rows.length} rows.`)
    return rows
  })
}

// --- Query by title ---
async function getTodoItemByTitle(title: string): Promise<TodoItemRow[]> {
  return withOrm('getTodoItemByTitle', async (db) => {
    const rows = await db.select().from(todo_items).where(eq(todo_items.title, title))
    logger.info(`Query by title="${title}" returned ${rows.length} rows.`)
    return rows
  })
}

// --- Query by priority ---
async function getTodoItemsByPriority(priority: number): Promise<TodoItemRow[]> {
  return withOrm('getTodoItemsByPriority', async (db) => {
    const rows = await db
      .select()
      .from(todo_items)
      .where(eq(todo_items.priority, priority))
      .orderBy(asc(todo_items.due_date))
    logger.info(`Query by priority=${priority} returned ${rows.length} rows.`)
    return rows
  })
}

// --- Query by status ---
async function getTodoItemsByStatus(status: number): Promise<TodoItemRow[]> {
  return withOrm('getTodoItemsByStatus', async (db) => {
    const rows = await db
      .select()
      .from(todo_items)
      .where(eq(todo_items.status, status))
      .orderBy(asc(todo_items.priority), asc(todo_items.due_date))
    logger.info(`Query by status=${status} returned ${rows.length} rows.`)
    return rows
  })
}

// --- Get all todo items (bounded page, PERF-05) ---
async function getAllTodoItems(
  limit: number = TODO_LIST_DEFAULT_LIMIT,
  offset: number = 0
): Promise<TodoItemRow[]> {
  return withOrm('getAllTodoItems', async (db) => {
    const safeLimit = clampTodoListLimit(limit)
    const safeOffset = clampTodoListOffset(offset)
    // Read one row past the page to learn whether another page exists. A page of exactly `limit`
    // rows is not proof of truncation (the last page may be exactly full), so the warning is based
    // on this probe instead of `rows.length === safeLimit` (N6).
    const rows = await db
      .select()
      .from(todo_items)
      .orderBy(asc(todo_items.priority), asc(todo_items.due_date), asc(todo_items.id))
      .limit(safeLimit + 1)
      .offset(safeOffset)
    const hasMore = rows.length > safeLimit
    const page = hasMore ? rows.slice(0, safeLimit) : rows
    if (hasMore) {
      logger.warn(
        `Query for todo items returned a full page (limit=${safeLimit}, offset=${safeOffset}); ` +
          'additional rows exist and are not included in this response.'
      )
    }
    logger.info(
      `Query for todo items returned ${page.length} rows ` +
        `(limit=${safeLimit}, offset=${safeOffset}, hasMore=${hasMore}).`
    )
    return page
  })
}

/**
 * One filtered, exactly counted page of the todo list (PERF-05/N4).
 *
 * The notes tree used to receive a truncated default page and the `materials_todos_search` tool
 * filtered that page in memory, so rows beyond it were unreachable and its `total`/page count were
 * wrong. Filtering and counting happen in SQL, and `hasMore` is derived from the exact total.
 */
async function queryTodoItems(
  filter: TodoListFilter = {},
  options: { page?: number; pageSize?: number } = {}
): Promise<TodoListPage> {
  return withOrm('queryTodoItems', async (db) => {
    const requestedPage = options.page
    const requestedPageSize = options.pageSize
    const safePage = Math.max(
      1,
      typeof requestedPage === 'number' && Number.isFinite(requestedPage)
        ? Math.floor(requestedPage)
        : 1
    )
    const safePageSize = Math.min(
      TODO_LIST_QUERY_MAX_PAGE_SIZE,
      Math.max(
        1,
        typeof requestedPageSize === 'number' && Number.isFinite(requestedPageSize)
          ? Math.floor(requestedPageSize)
          : TODO_LIST_QUERY_DEFAULT_PAGE_SIZE
      )
    )
    const offset = (safePage - 1) * safePageSize

    const conditions = todoFilterConditions(filter)
    const where = conditions.length > 0 ? and(...conditions) : undefined

    const countRows = await db.select({ total: count() }).from(todo_items).where(where)
    const total = Number(countRows[0]?.total) || 0

    const rows = await db
      .select()
      .from(todo_items)
      .where(where)
      .orderBy(asc(todo_items.priority), asc(todo_items.due_date), asc(todo_items.id))
      .limit(safePageSize)
      .offset(offset)

    const hasMore = offset + rows.length < total
    logger.info(
      `Query for todo items (filtered) page=${safePage} pageSize=${safePageSize}: ` +
        `${rows.length} rows, total=${total}, hasMore=${hasMore}`
    )
    return { items: rows, total, hasMore }
  })
}

// --- Get todo items paginated (sorted by updated_at descending) ---
async function getTodoItemsPaginated(
  page: number = 1,
  pageSize: number = 10
): Promise<PaginatedResult<TodoItemRow>> {
  return withOrm('getTodoItemsPaginated', async (db) => {
    // Clamp page number/page size (fix: a pageSize of 0 or a negative number produced LIMIT 0 empty pages with hasMore always true)
    const safePage = Math.max(1, Number.isFinite(page) ? Math.floor(page) : 1)
    const safePageSize = Math.max(1, Number.isFinite(pageSize) ? Math.floor(pageSize) : 10)
    const offset = (safePage - 1) * safePageSize

    const countRows = await db
      .select({ total: count() })
      .from(todo_items)
      .where(ne(todo_items.status, 2))
    const total = Number(countRows[0]?.total) || 0

    const rows = await db
      .select()
      .from(todo_items)
      .where(ne(todo_items.status, 2))
      .orderBy(desc(todo_items.updated_at))
      .limit(safePageSize)
      .offset(offset)

    const hasMore = offset + rows.length < total
    logger.info(
      `Paginated todo items page=${page} pageSize=${pageSize}: ${rows.length} rows, total=${total}, hasMore=${hasMore}`
    )
    return { items: rows, hasMore, total }
  })
}

// --- Query by due_date ---
async function getTodoItemsByDueDate(dueDate: string): Promise<TodoItemRow[]> {
  return withOrm('getTodoItemsByDueDate', async (db) => {
    const rows = await db
      .select()
      .from(todo_items)
      .where(eq(todo_items.due_date, dueDate))
      .orderBy(asc(todo_items.priority))
    logger.info(`Query by due_date="${dueDate}" returned ${rows.length} rows.`)
    return rows
  })
}

// --- Query by category ---
async function getTodoItemsByCategory(category: string): Promise<TodoItemRow[]> {
  return withOrm('getTodoItemsByCategory', async (db) => {
    const rows = await db
      .select()
      .from(todo_items)
      .where(eq(todo_items.category, category))
      .orderBy(asc(todo_items.priority), asc(todo_items.due_date))
    logger.info(`Query by category="${category}" returned ${rows.length} rows.`)
    return rows
  })
}

// --- Add a todo item ---
// The write itself (domain row + transactional-outbox row in one transaction) lives in
// `todo-transaction.ts`; this module supplies the app ORM, the process-wide change recorder and the
// existing logging.
async function addTodoItem(
  todoItem: Omit<TodoItemRow, 'id' | 'created_at' | 'updated_at'>
): Promise<number> {
  return withOrm('addTodoItem', async (db) => {
    const newId = await addTodoItemTx(db, changeRecorder, todoItem, { record: recordingEnabled })
    logger.info(`Inserted new todo item with ID: ${newId}`)
    return newId
  })
}

// --- Update a todo item ---
async function updateTodoItem(
  id: number,
  updates: Partial<Omit<TodoItemRow, 'id' | 'created_at'>>
): Promise<boolean> {
  return withOrm('updateTodoItem', async (db) => {
    const updated = await updateTodoItemTx(db, changeRecorder, id, updates, {
      record: recordingEnabled
    })
    if (updated) {
      logger.info(`Updated todo item with ID: ${id}, 1 row(s) affected.`)
      return true
    }
    logger.warn(`No rows updated for todo item with ID: ${id}`)
    return false
  })
}

// --- Delete a todo item ---
async function deleteTodoItem(id: number): Promise<boolean> {
  return withOrm('deleteTodoItem', async (db) => {
    const deleted = await deleteTodoItemTx(db, changeRecorder, id, { record: recordingEnabled })
    if (deleted) {
      logger.info(`Deleted todo item with ID: ${id}, 1 row(s) affected.`)
      return true
    }
    logger.warn(`No rows deleted for todo item with ID: ${id}`)
    return false
  })
}

export {
  getTodoItemById,
  getTodoItemByTitle,
  getTodoItemsByPriority,
  getTodoItemsByStatus,
  getAllTodoItems,
  getTodoItemsPaginated,
  queryTodoItems,
  getTodoItemsByDueDate,
  getTodoItemsByCategory,
  addTodoItem,
  updateTodoItem,
  deleteTodoItem
}
