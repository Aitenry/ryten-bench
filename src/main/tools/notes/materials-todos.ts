/**
 * To-do tools of the materials organization — split with the same granularity as the document
 * tools (`materials_docs_search` / `_read` / `_write` / `_edit`).
 *
 * Why: the documents domain was split by intent on 2026-11-28 (search / read / write / edit) and
 * one `materials_todos` tool with six commands still had the same problem — `todo.list` filters,
 * a single-item update and a multi-id bulk update shared one flat schema. The to-do surface now
 * mirrors the document surface:
 * - `materials_todos_search` — list/filter (like `materials_docs_search`);
 * - `materials_todos_read`   — one item in full (like `materials_docs_read`);
 * - `materials_todos_write`  — add / update / delete (like `materials_docs_write`);
 * - `materials_todos_edit`   — batch update of several items (like `materials_docs_edit`).
 *
 * Single-operation tools do not take a `command` argument: the tool itself is the operation.
 * All of them stay behind the single `materials-tools` picker entry (MATERIALS_TOOL_GROUP).
 */
import * as z from 'zod/v4'
import { tool } from '../../ai/tools'
import type { StructuredToolInterface } from '../../ai/tools'
import {
  addTodoHandler,
  bulkUpdateTodosHandler,
  deleteTodoHandler,
  getTodoHandler,
  listTodosHandler,
  moveTodoHandler,
  updateTodoHandler
} from './todos'
import { missingParamText, tagsInputSchema } from './materials-shared'
import { COVER_FIELD_DESCRIPTION, COVER_TOOL_NOTE } from './materials-cover'

export const MATERIALS_TODOS_SEARCH_TOOL = 'materials_todos_search'
export const MATERIALS_TODOS_READ_TOOL = 'materials_todos_read'
export const MATERIALS_TODOS_WRITE_TOOL = 'materials_todos_write'
export const MATERIALS_TODOS_EDIT_TOOL = 'materials_todos_edit'

// ============================================================================
// Search — list/filter to-dos (no command: the tool is the operation)
// ============================================================================

const SEARCH_DESCRIPTION = `Materials · to-do search — filter to-dos by status / priority / keyword and library/folder placement, returning ids with summary, tags and location.

After obtaining a todoId, use materials_todos_read for the body and timestamps. Priority 0 = P0 (highest) … 7 = P7 (lowest);
status 0 = to-do / 1 = in progress / 2 = done. Paginate with page / pageSize. Narrow to one library with libraryId, or to a
folder subtree with folderId.`

const searchSchema = z.object({
  query: z.string().optional().describe('Search text (title / content / summary / tags)'),
  status: z
    .number()
    .int()
    .min(0)
    .max(2)
    .optional()
    .describe('Filter by status: 0=todo, 1=in progress, 2=done'),
  priority: z
    .number()
    .int()
    .min(0)
    .max(7)
    .optional()
    .describe('Filter by priority: 0=P0 (highest) … 7=P7 (lowest)'),
  includeDone: z.boolean().optional().describe('Include completed items (default true)'),
  libraryId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Only list todos placed in this library'),
  folderId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Only list todos in this folder and its nested subfolders'),
  page: z.number().int().min(1).optional().describe('Page number (default 1)'),
  pageSize: z.number().int().min(1).max(100).optional().describe('Page size')
})

type SearchParams = z.infer<typeof searchSchema>

async function dispatchSearch(params: SearchParams): Promise<string> {
  return listTodosHandler({
    status: params.status,
    priority: params.priority,
    query: params.query,
    includeDone: params.includeDone,
    libraryId: params.libraryId,
    folderId: params.folderId,
    page: params.page,
    pageSize: params.pageSize
  })
}

export function buildMaterialsTodosSearchTool(): StructuredToolInterface {
  return tool(dispatchSearch, {
    name: MATERIALS_TODOS_SEARCH_TOOL,
    isConcurrencySafe: () => true,
    description: SEARCH_DESCRIPTION,
    schema: searchSchema
  })
}

// ============================================================================
// Read — one to-do in full
// ============================================================================

const READ_DESCRIPTION = `Materials · to-do detail — read one to-do's body, summary, tags, location and timestamps: todoId.

Use materials_todos_search for lists / filtering.`

const readSchema = z.object({
  todoId: z.number().int().positive().optional().describe('Todo ID')
})

type ReadParams = z.infer<typeof readSchema>

async function dispatchRead(params: ReadParams): Promise<string> {
  return (
    missingParamText(params as Record<string, unknown>, ['todoId']) ||
    getTodoHandler({ todoId: params.todoId! })
  )
}

export function buildMaterialsTodosReadTool(): StructuredToolInterface {
  return tool(dispatchRead, {
    name: MATERIALS_TODOS_READ_TOOL,
    isConcurrencySafe: () => true,
    description: READ_DESCRIPTION,
    schema: readSchema
  })
}

// ============================================================================
// Write — add / update / delete one to-do
// ============================================================================

const WRITE_COMMANDS = ['todo.add', 'todo.update', 'todo.move', 'todo.delete'] as const

const WRITE_DESCRIPTION = `Materials · to-do write — create a to-do in a library folder, update it, move it, or delete it.

  todo.add     create: title, cover (REQUIRED), content?, summary?, tags? (string array or JSON array string), priority?, due_date?(YYYY-MM-DD),
               libraryId?, folderId? or folderPath? (location defaults to the default library root; folderPath uses "/" between names)
  todo.update  update: todoId, title?, content?, summary?, tags?, status?, priority?, due_date?, cover?
  todo.move    move to another folder/library: todoId, libraryId?, folderId? or folderPath? (at least one target; libraryId alone = library root)
  todo.delete  delete: todoId

Priority 0 = P0 (highest) … 7 = P7 (lowest); status 0 = to-do / 1 = in progress / 2 = done; due_date is YYYY-MM-DD,
and null clears the due date. To update several to-dos (status / priority / due date) use materials_todos_edit.

${COVER_TOOL_NOTE}`

const writeSchema = z.object({
  command: z.enum(WRITE_COMMANDS).describe('Operation to run; see the tool description'),
  todoId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('[todo.update/todo.move/todo.delete] Todo ID'),
  title: z.string().optional().describe('[todo.add/todo.update] Title'),
  content: z.string().optional().describe('[todo.add/todo.update] Full body content (Markdown)'),
  cover: z
    .string()
    .nullable()
    .optional()
    .describe(`[todo.add/todo.update] ${COVER_FIELD_DESCRIPTION}`),
  summary: z.string().nullable().optional().describe('[todo.add/todo.update] Short card summary'),
  tags: tagsInputSchema
    .nullable()
    .optional()
    .describe('[todo.add/todo.update] Tags as a string array or JSON array string'),
  status: z
    .number()
    .int()
    .min(0)
    .max(2)
    .optional()
    .describe('[todo.update] 0=todo, 1=in progress, 2=done'),
  priority: z
    .number()
    .int()
    .min(0)
    .max(7)
    .optional()
    .describe('[todo] 0=P0 (highest) … 7=P7 (lowest)'),
  due_date: z.string().nullable().optional().describe('[todo] Due date YYYY-MM-DD; null clears'),
  libraryId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('[todo.add/todo.move] Target library ID'),
  folderId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('[todo.add/todo.move] Target folder ID'),
  folderPath: z
    .string()
    .optional()
    .describe('[todo.add/todo.move] Target folder path using "/" (empty or "/" = library root)')
})

type WriteParams = z.infer<typeof writeSchema>

async function dispatchWrite(params: WriteParams): Promise<string> {
  const p = params as Record<string, unknown>
  switch (params.command) {
    case 'todo.add':
      return (
        missingParamText(p, ['title']) ||
        addTodoHandler({
          title: params.title!,
          content: params.content,
          summary: params.summary ?? undefined,
          tags: params.tags ?? undefined,
          cover: params.cover,
          priority: params.priority,
          due_date: params.due_date,
          libraryId: params.libraryId,
          folderId: params.folderId,
          folderPath: params.folderPath
        })
      )
    case 'todo.update':
      return (
        missingParamText(p, ['todoId']) ||
        updateTodoHandler({
          todoId: params.todoId!,
          title: params.title,
          content: params.content,
          summary: params.summary,
          tags: params.tags,
          cover: params.cover,
          status: params.status,
          priority: params.priority,
          due_date: params.due_date
        })
      )
    case 'todo.move':
      return (
        missingParamText(p, ['todoId']) ||
        moveTodoHandler({
          todoId: params.todoId!,
          libraryId: params.libraryId,
          folderId: params.folderId,
          folderPath: params.folderPath
        })
      )
    case 'todo.delete':
      return missingParamText(p, ['todoId']) || deleteTodoHandler({ todoId: params.todoId! })
    default:
      return `Unknown command: ${String(params.command)}`
  }
}

export function buildMaterialsTodosWriteTool(): StructuredToolInterface {
  return tool(dispatchWrite, {
    name: MATERIALS_TODOS_WRITE_TOOL,
    description: WRITE_DESCRIPTION,
    schema: writeSchema
  })
}

// ============================================================================
// Edit — batch update several to-dos (no command: one atomic batch operation)
// ============================================================================

const EDIT_DESCRIPTION = `Materials · to-do batch edit — update shared fields on several to-dos at once; only supplied fields change.

Parameters: ids (required), status?, priority?, due_date?
Status 0 = to-do / 1 = in progress / 2 = done; priority 0 = P0 (highest) … 7 = P7 (lowest); due_date is YYYY-MM-DD,
and null clears it. For a single to-do use materials_todos_write with todo.update.`

const editSchema = z.object({
  ids: z.array(z.number().int().positive()).optional().describe('Todo IDs to update'),
  status: z.number().int().min(0).max(2).optional().describe('New status for every listed item'),
  priority: z
    .number()
    .int()
    .min(0)
    .max(7)
    .optional()
    .describe('New priority for every listed item (0=P0 highest … 7=P7 lowest)'),
  due_date: z
    .string()
    .nullable()
    .optional()
    .describe('New due date YYYY-MM-DD for every listed item; null clears')
})

type EditParams = z.infer<typeof editSchema>

async function dispatchEdit(params: EditParams): Promise<string> {
  const p = params as Record<string, unknown>
  return (
    missingParamText(p, ['ids']) ||
    bulkUpdateTodosHandler({
      ids: params.ids!,
      status: params.status,
      priority: params.priority,
      due_date: params.due_date
    })
  )
}

export function buildMaterialsTodosEditTool(): StructuredToolInterface {
  return tool(dispatchEdit, {
    name: MATERIALS_TODOS_EDIT_TOOL,
    description: EDIT_DESCRIPTION,
    schema: editSchema
  })
}
