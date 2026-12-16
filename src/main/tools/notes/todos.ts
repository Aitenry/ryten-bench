// Todo domain handlers (dispatched by the materials_todos_* tools).
//
// 2026-11 materials organization rework:
// - List filtering is now done in memory (the old implementation queried the DB by status, missing
//   historical rows whose status is NULL, and ignored pageSize when page=1, returning everything);
//   supports keyword / include-completed;
// - New todo.get: the list only shows summaries, use get for the body/timestamps so all bodies are
//   not listed at once;
// - New todo.bulk_update: update status/priority/due date for several items at once;
// - Priority scale matches the UI: 0=P0 (highest) … 7=P7 (lowest); 1 is no longer treated as the
//   highest.
// - Unified library (2026-12-16): list filters by library/folder placement, add accepts a target
//   placement plus summary/tags, read/list include location, and todo.move reuses placeEntry.
import { mainFormat, mainPlural } from '../../i18n'
import { getTodoToolTexts } from '../../i18n/tool-results-todos'
import { getCoverToolTexts } from '../../i18n/tool-results-cover'
import { getItemLocation, getItemLocations } from '../../database/mapper/notes/library'
import { tagsFromColumn } from '../../database/mapper/notes/document-transaction'
import { moveItemToPlacement, resolvePlacementInput } from './library-tool-helpers'
import { normalizeTagsInput } from './materials-shared'
import { resolveCoverInput } from './materials-cover'

const MIN_PRIORITY = 0
const MAX_PRIORITY = 7

function priorityText(priority: number | null | undefined): string {
  return mainFormat(getTodoToolTexts().todos.priorityValue, { priority: priority ?? 0 })
}

function validPriority(priority: number): boolean {
  return Number.isInteger(priority) && priority >= MIN_PRIORITY && priority <= MAX_PRIORITY
}

function validStatus(status: number): boolean {
  return status === 0 || status === 1 || status === 2
}

function validDueDate(due: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return false
  const [year, month, day] = due.split('-').map((part) => Number(part))
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

// ============================================================================
// Queries
// ============================================================================

export async function listTodosHandler(params: {
  status?: number
  priority?: number
  query?: string
  includeDone?: boolean
  libraryId?: number
  folderId?: number
  page?: number
  pageSize?: number
}): Promise<string> {
  const tr = getTodoToolTexts()
  // Filtering, counting and paging happen in the mapper's SQL: filtering an already-truncated
  // in-memory page silently hid rows beyond the page ceiling and reported a wrong total (N4).
  const { queryTodoItems, TODO_LIST_QUERY_MAX_PAGE_SIZE } = await import(
    '../../database/mapper/notes/todo'
  )

  const page = Math.max(1, Math.floor(params.page ?? 1))
  const pageSize = Math.min(
    TODO_LIST_QUERY_MAX_PAGE_SIZE,
    Math.max(1, Math.floor(params.pageSize ?? 20))
  )
  const result = await queryTodoItems(
    {
      status: params.status,
      priority: params.priority,
      query: params.query,
      includeDone: params.includeDone,
      libraryId: params.libraryId,
      folderId: params.folderId
    },
    { page, pageSize }
  )

  const total = result.total
  if (total === 0) return tr.todos.empty
  const items = result.items
  if (items.length === 0) {
    return mainFormat(tr.todos.pageEmpty, { page, total })
  }

  const statusLabels = [
    tr.todos.statusLabels.todo,
    tr.todos.statusLabels.inProgress,
    tr.todos.statusLabels.done
  ]
  const lines = [mainPlural(tr.todos.listHeader_one, tr.todos.listHeader_other, total)]
  const locations = await getItemLocations(
    'todo',
    items.map((item) => item.id)
  )
  const locationById = new Map(locations.map((location) => [location.item_id, location]))
  const pages = Math.max(1, Math.ceil(total / pageSize))
  if (pages > 1) {
    lines.push(mainFormat(tr.todos.listPage, { page, pages, total }))
  }
  for (const t of items) {
    const status = t.status ?? 0
    const priority = t.priority ?? 0
    const s = statusLabels[status] ?? mainFormat(tr.todos.statusLabels.unknown, { status })
    const meta: string[] = [
      mainFormat(tr.todos.meta.status, { status: s }),
      mainFormat(tr.todos.meta.priority, { priority: priorityText(priority) })
    ]
    if (t.due_date) meta.push(mainFormat(tr.todos.meta.due, { dueDate: t.due_date }))
    lines.push(`  [${t.id}] ${t.title}`)
    lines.push(`    ${meta.join(' | ')}`)
    if (t.summary) lines.push(`    ${mainFormat(tr.todos.summaryLabel, { summary: t.summary })}`)
    const tagList = tagsFromColumn(t.tags)
    if (tagList.length > 0) {
      lines.push(
        `    ${mainFormat(tr.todos.tagsLabel, { tags: tagList.join(tr.listSeparator) })}`
      )
    }
    const location = locationById.get(t.id)
    if (location) {
      lines.push(`    ${mainFormat(tr.todos.locationLabel, { path: location.path_label })}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

export async function getTodoHandler(params: { todoId: number }): Promise<string> {
  const tr = getTodoToolTexts()
  const { getTodoItemById } = await import('../../database/mapper/notes/todo')
  const rows = await getTodoItemById(params.todoId)
  if (!rows.length) return mainFormat(tr.todos.notFound, { id: params.todoId })
  const todo = rows[0]

  const statusLabels = [
    tr.todos.statusLabels.todo,
    tr.todos.statusLabels.inProgress,
    tr.todos.statusLabels.done
  ]
  const status = todo.status ?? 0
  const priority = todo.priority ?? 0
  const meta = [
    mainFormat(tr.todos.meta.status, {
      status: statusLabels[status] ?? mainFormat(tr.todos.statusLabels.unknown, { status })
    }),
    mainFormat(tr.todos.meta.priority, { priority: priorityText(priority) }),
    mainFormat(tr.todos.meta.created, { createdAt: todo.created_at ?? '—' }),
    mainFormat(tr.todos.meta.updated, { updatedAt: todo.updated_at ?? '—' })
  ]
  if (todo.due_date) meta.push(mainFormat(tr.todos.meta.due, { dueDate: todo.due_date }))
  if (todo.started_at) meta.push(mainFormat(tr.todos.meta.started, { startedAt: todo.started_at }))
  if (todo.completed_at) {
    meta.push(mainFormat(tr.todos.meta.completed, { completedAt: todo.completed_at }))
  }
  const location = await getItemLocation('todo', todo.id)
  const extras: string[] = []
  if (location) {
    extras.push(mainFormat(tr.todos.locationLabel, { path: location.path_label }))
  }
  if (todo.summary) extras.push(mainFormat(tr.todos.summaryLabel, { summary: todo.summary }))
  if (todo.image_id) extras.push(getCoverToolTexts().cover.hasCover)
  const tagList = tagsFromColumn(todo.tags)
  if (tagList.length > 0) {
    extras.push(
      mainFormat(tr.todos.tagsLabel, { tags: tagList.join(tr.listSeparator) })
    )
  }

  return [
    mainFormat(tr.todos.getHeader, { todoId: todo.id, title: todo.title }),
    meta.join(' | '),
    ...extras,
    '',
    '---',
    todo.content?.trim() ? todo.content : tr.todos.noContent,
    '---'
  ].join('\n')
}

// ============================================================================
// Write operations
// ============================================================================

export async function addTodoHandler(params: {
  title: string
  content?: string
  summary?: string
  tags?: string | string[]
  cover?: string | null
  priority?: number
  due_date?: string | null
  libraryId?: number
  folderId?: number
  folderPath?: string
}): Promise<string> {
  const tr = getTodoToolTexts()
  const coverText = getCoverToolTexts().cover
  if (!params.title?.trim()) return tr.todos.titleRequired
  const cover = await resolveCoverInput(params.cover, { required: true })
  if (!cover.ok) return cover.message
  const priority = params.priority ?? 2
  if (!validPriority(priority)) return tr.todos.invalidPriority
  if (params.due_date && !validDueDate(params.due_date)) return tr.todos.invalidDueDate

  const resolved = await resolvePlacementInput({
    libraryId: params.libraryId,
    folderId: params.folderId,
    folderPath: params.folderPath
  })
  if (!resolved.ok) return resolved.message
  const { createLibraryTodo } = await import('../../database/mapper/notes/library')
  const { getTodoItemById } = await import('../../database/mapper/notes/todo')
  const newId = await createLibraryTodo({
    libraryId: resolved.placement.libraryId,
    folderId: resolved.placement.folderId,
    title: params.title,
    content: params.content || '',
    summary: params.summary?.trim() || null,
    tags: normalizeTagsInput(params.tags) ?? null,
    image: cover.provided ? cover.dataUrl : null,
    due_date: params.due_date || null,
    priority
  })
  const rows = await getTodoItemById(newId)
  const todo = rows[0]
  const lines = [
    mainFormat(tr.todos.created, {
      id: todo.id,
      title: todo.title,
      priority: todo.priority,
      due: todo.due_date ? mainFormat(tr.todos.createdDue, { dueDate: todo.due_date }) : ''
    }),
    mainFormat(tr.todos.locationLabel, { path: resolved.placement.pathLabel })
  ]
  if (cover.provided && cover.dataUrl) lines.push(coverText.attached)
  return lines.join('\n')
}

export async function updateTodoHandler(params: {
  todoId: number
  title?: string
  content?: string
  summary?: string | null
  tags?: string | string[] | null
  cover?: string | null
  status?: number
  priority?: number
  due_date?: string | null
}): Promise<string> {
  const tr = getTodoToolTexts()
  const coverText = getCoverToolTexts().cover
  if (params.title !== undefined && !params.title.trim()) return tr.todos.titleRequired
  if (params.priority !== undefined && !validPriority(params.priority)) {
    return tr.todos.invalidPriority
  }
  if (params.status !== undefined && !validStatus(params.status)) return tr.todos.invalidStatus
  if (typeof params.due_date === 'string' && !validDueDate(params.due_date)) {
    return tr.todos.invalidDueDate
  }
  let coverDataUrl: string | null | undefined
  if (params.cover !== undefined) {
    const cover = await resolveCoverInput(params.cover)
    if (!cover.ok) return cover.message
    if (cover.provided) coverDataUrl = cover.dataUrl
  }

  const { updateTodoItem, getTodoItemById } = await import('../../database/mapper/notes/todo')
  const rows = await getTodoItemById(params.todoId)
  if (!rows.length) return mainFormat(tr.todos.notFound, { id: params.todoId })
  const existing = rows[0]

  const updates: Record<string, unknown> = {}
  if (params.title !== undefined) updates.title = params.title
  if (params.content !== undefined) updates.content = params.content
  if (params.summary !== undefined) updates.summary = params.summary?.trim() || null
  if (params.tags !== undefined) updates.tags = normalizeTagsInput(params.tags) ?? null
  if (params.status !== undefined) updates.status = params.status
  if (params.priority !== undefined) updates.priority = params.priority
  if (params.due_date !== undefined) updates.due_date = params.due_date || null
  if (coverDataUrl !== undefined) updates.image = coverDataUrl
  if (Object.keys(updates).length === 0) return tr.todos.noFieldsToUpdate

  updates.updated_at = new Date().toISOString()
  await updateTodoItem(params.todoId, updates as Parameters<typeof updateTodoItem>[1])
  const updatedLine = mainFormat(tr.todos.updated, {
    id: params.todoId,
    title: params.title ?? existing.title
  })
  if (coverDataUrl === undefined) return updatedLine
  return `${updatedLine}\n${coverDataUrl ? coverText.attached : coverText.cleared}`
}

export async function moveTodoHandler(params: {
  todoId: number
  libraryId?: number
  folderId?: number
  folderPath?: string
}): Promise<string> {
  const tr = getTodoToolTexts()
  const { getTodoItemById } = await import('../../database/mapper/notes/todo')
  const rows = await getTodoItemById(params.todoId)
  if (!rows.length) return mainFormat(tr.todos.notFound, { id: params.todoId })
  const result = await moveItemToPlacement('todo', params.todoId, {
    libraryId: params.libraryId,
    folderId: params.folderId,
    folderPath: params.folderPath
  })
  if (!result.ok) return result.message
  return mainFormat(tr.todos.moved, {
    todoId: params.todoId,
    from: result.from.path_label,
    to: result.to.path_label
  })
}

export async function bulkUpdateTodosHandler(params: {
  ids: number[]
  status?: number
  priority?: number
  due_date?: string | null
}): Promise<string> {
  const tr = getTodoToolTexts()
  if (!params.ids.length) return tr.todos.idsRequired
  if (params.priority !== undefined && !validPriority(params.priority)) {
    return tr.todos.invalidPriority
  }
  if (params.status !== undefined && !validStatus(params.status)) return tr.todos.invalidStatus
  if (typeof params.due_date === 'string' && !validDueDate(params.due_date)) {
    return tr.todos.invalidDueDate
  }

  const updates: Record<string, unknown> = {}
  if (params.status !== undefined) updates.status = params.status
  if (params.priority !== undefined) updates.priority = params.priority
  if (params.due_date !== undefined) updates.due_date = params.due_date || null
  if (Object.keys(updates).length === 0) return tr.todos.noFieldsToUpdate
  updates.updated_at = new Date().toISOString()

  const { updateTodoItem, getTodoItemById } = await import('../../database/mapper/notes/todo')
  const missing: number[] = []
  let updated = 0
  for (const id of params.ids) {
    const rows = await getTodoItemById(id)
    if (!rows.length) {
      missing.push(id)
      continue
    }
    await updateTodoItem(id, updates as Parameters<typeof updateTodoItem>[1])
    updated++
  }
  const missingText = missing.length
    ? mainFormat(tr.todos.bulkMissing, { ids: missing.join(', ') })
    : ''
  return mainFormat(tr.todos.bulkUpdated, { count: updated, missing: missingText })
}

export async function deleteTodoHandler(params: { todoId: number }): Promise<string> {
  const tr = getTodoToolTexts()
  const { deleteTodoItem, getTodoItemById } = await import('../../database/mapper/notes/todo')
  const rows = await getTodoItemById(params.todoId)
  if (!rows.length) return mainFormat(tr.todos.notFound, { id: params.todoId })
  await deleteTodoItem(params.todoId)
  return mainFormat(tr.todos.deleted, { id: params.todoId, title: rows[0].title })
}
