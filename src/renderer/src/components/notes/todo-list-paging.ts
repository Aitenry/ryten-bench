/**
 * Paged loading of the todo list for the notes tree / dashboard / dependency editor.
 *
 * The list IPC channel (`notes:todo-items-get-schedule`) returns a **bounded page** for payload
 * safety (PERF-05); it used to be read with no arguments, so rows beyond the page ceiling were
 * silently missing from the tree and the dependency selector (N4). This helper walks the pages until
 * a short page proves there is no more data, keeping every response bounded and reaching every row.
 *
 * It is a plain function (no React / Electron imports) so the paging contract is unit-testable.
 */
import type { TodoItemRow } from '../../../../shared/notes/types'

/** Rows requested per IPC call; the mapper ceiling is higher, the payload is what must stay small. */
export const TODO_LIST_FETCH_PAGE_SIZE = 500

/**
 * Safety cap on the number of pages walked: 200 x 500 = 100 000 todos. The result reports
 * `truncated` instead of silently dropping the tail if the cap is ever hit.
 */
export const TODO_LIST_MAX_FETCH_PAGES = 200

/** Fetches one page of todos (`limit` rows starting at `offset`). */
export type TodoPageFetcher = (limit: number, offset: number) => Promise<TodoItemRow[]>

export interface TodoListFetchResult {
  items: TodoItemRow[]
  /** True only when the safety page cap stopped the walk before a short page confirmed the end. */
  truncated: boolean
  /** Number of IPC pages requested (including the final empty/short confirmation page). */
  pages: number
}

/**
 * Fetches every todo page by offset until the list is exhausted.
 *
 * The end is detected from the page length: a page shorter than the requested size means the last
 * page was reached. A page that is exactly full may also be the last one, so one extra (empty) page
 * is requested — that is what makes the "exact full last page" case exact instead of a guess.
 */
export async function fetchAllTodoPages(
  fetchPage: TodoPageFetcher,
  options: { pageSize?: number; maxPages?: number } = {}
): Promise<TodoListFetchResult> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? TODO_LIST_FETCH_PAGE_SIZE))
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? TODO_LIST_MAX_FETCH_PAGES))
  const items: TodoItemRow[] = []
  let pages = 0
  let offset = 0
  for (;;) {
    const page = await fetchPage(pageSize, offset)
    pages += 1
    if (!Array.isArray(page)) {
      throw new TypeError('fetchAllTodoPages: the page fetcher must return an array')
    }
    for (const item of page) items.push(item)
    // Defensive: a server returning more than requested must not make the offset loop stall.
    offset += page.length
    if (page.length < pageSize) return { items, truncated: false, pages }
    if (pages >= maxPages) return { items, truncated: true, pages }
  }
}
