import { tool, type StructuredToolInterface } from '../../ai/tools'
import { z } from 'zod'
import { type TodoItem, type TodoStore } from './todo-store'

/**
 * Todo tool set — the task plan the model draws up during a conversation (write_todos / read_todos)
 *
 * The schema stays consistent with the frontend rendering contract:
 *   { todos: [{ content, status: "pending"|"in_progress"|"completed", activeForm }] }
 *
 * The list itself lives in todo-store.ts (process-level singleton, isolated by topicId, visibility
 * scoped to the current turn). This module only builds the two tools that read and write it.
 *
 * End-of-turn close-out (so no item stays "in progress") is not here either, see
 * todo-closeout.ts: that is a turn-scheduling decision, while the tool layer only reads and writes
 * the list itself.
 */

// Re-exported so existing imports (`todoStore`, `TodoItem`) keep one public entry point.
export { TodoStore, todoStore } from './todo-store'
export type { TodoItem } from './todo-store'

/**
 * Build the todo tool set (the closure binds topicId so the list belongs to the current
 * conversation)
 */
export function buildTodoTools(store: TodoStore, topicId: number): StructuredToolInterface[] {
  const todoSchema = z.object({
    content: z.string().describe('Content of the todo item'),
    status: z
      .enum(['pending', 'in_progress', 'completed'])
      .describe(
        'Status. Mark an item completed in the same batch that finishes it; in_progress means you are working on it right now'
      ),
    activeForm: z
      .string()
      .optional()
      .describe('Present-tense phrasing of the work in progress (the action being performed now)')
  })

  return [
    tool(
      async ({ todos }) => {
        const normalized: TodoItem[] = todos.map((t) => ({
          content: t.content,
          status: t.status ?? 'pending',
          activeForm: t.activeForm
        }))
        store.set(topicId, normalized)
        return JSON.stringify({ todos: store.get(topicId) })
      },
      {
        name: 'write_todos',
        description:
          'Write or update the todo list for the current task. The list is a live status board the user watches, not a plan you fill in at the end — it replaces the previous list entirely, so always send the whole list. For multi-step work, list every todo up front (all pending), then advance one item at a time: set an item to in_progress the moment you start it, set it to completed in the same write that finishes it, and only then start the next item. Never batch the status changes at the end of the turn. Before you write the final answer of a turn, send one last write_todos with the final state: every item you finished must be completed, and no item may stay in_progress — the only exception is when you are genuinely handing control back to the user mid-work (for example you are asking a question and waiting for the answer).',
        schema: z.object({
          todos: z.array(todoSchema).describe('The todo list (replaces the previous list entirely)')
        })
      }
    ),
    tool(
      async () => {
        return JSON.stringify({ todos: store.get(topicId) })
      },
      {
        name: 'read_todos',
        description:
          'Read the todo list for the current task. If it still shows an in_progress item that you have actually finished, fix it with write_todos.',
        schema: z.object({})
      }
    )
  ]
}
