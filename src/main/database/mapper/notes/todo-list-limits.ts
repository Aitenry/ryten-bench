/**
 * Bounds for the "unpaginated" todo list channel (`notes:todo-items-get-schedule`).
 *
 * The Notes schedule/Gantt views load the todo list in one call. The query used to select every row
 * unbounded: 5 000 todos produced a 1.15 MB IPC payload (PERF-05), and 50k todos would project to
 * ~11 MB. The mapper now returns a bounded default page while keeping the row shape and ordering, so
 * existing renderer callers keep working, and callers that need another window pass `limit`/`offset`.
 *
 * Kept in its own module (no database/Electron imports) so the clamping contract is unit-testable.
 */

/** Default page size returned by `getAllTodoItems` when the caller passes no limit. */
export const TODO_LIST_DEFAULT_LIMIT = 2_000

/** Hard ceiling for one todo page: protects the IPC structured-clone payload. */
export const TODO_LIST_MAX_LIMIT = 5_000

/** Clamps a caller-supplied limit into `[1, TODO_LIST_MAX_LIMIT]`; invalid input uses the default. */
export function clampTodoListLimit(limit?: number): number {
  const requested =
    typeof limit === 'number' && Number.isFinite(limit)
      ? Math.floor(limit)
      : TODO_LIST_DEFAULT_LIMIT
  return Math.min(TODO_LIST_MAX_LIMIT, Math.max(1, requested))
}

/** Clamps a caller-supplied offset to a non-negative integer. */
export function clampTodoListOffset(offset?: number): number {
  return typeof offset === 'number' && Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0
}
