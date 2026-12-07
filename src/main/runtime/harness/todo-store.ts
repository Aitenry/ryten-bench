/**
 * Conversation todo store (write_todos) — process-level state, isolated by topicId.
 *
 * Kept separate from todo.ts (the model-facing tools) so the store's turn-visibility rules can be
 * unit-tested without pulling the AI tool layer in: the state machine is pure and has no imports.
 *
 * Lifecycle:
 * - The store survives requests and turns: the model keeps maintaining the plan with write_todos
 *   across turns, and later turns can still read it via read_todos;
 * - Isolated by topicId: each conversation topic has its own list, with no cross-talk;
 * - A write triggers onChange immediately (the main process broadcasts it and drives live updates
 *   of the task card above the composer);
 * - Visibility is turn-scoped for **finished** work: `beginTurn` hides a fully completed previous
 *   checklist from the card without discarding it, and a new write makes it visible again. A list
 *   with pending / in-progress items stays visible because it is still outstanding work.
 */

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

export type TodoUpdateListener = (topicId: number, todos: TodoItem[]) => void

/** Options for one list write */
export interface TodoWriteOptions {
  /**
   * Whether this write makes the list visible in the task card.
   *
   * `write_todos` uses the default (true). End-of-turn close-out passes false so that closing out
   * a list that a new turn already hid cannot make the card appear again.
   */
  reveal?: boolean
}

/** Conversation todo store (process-level singleton, isolated by topicId) */
export class TodoStore {
  private readonly itemsByTopic = new Map<number, TodoItem[]>()

  /**
   * Topics whose list was hidden by a new turn but not rewritten yet.
   *
   * The list is intentionally **not deleted**: `read_todos` and compaction re-injection still need
   * it. Only the live card hides it (`getVisible` returns an empty list), so the previous turn's
   * finished checklist cannot linger above the composer after the user asks the next question.
   */
  private readonly staleTopics = new Set<number>()

  /** Change callback (injected by the main process to broadcast to the renderer) */
  onChange?: TodoUpdateListener

  /**
   * Write a list.
   *
   * `reveal` decides whether this write is shown in the task card. A write that keeps a hidden list
   * hidden is not broadcast at all: otherwise the end-of-turn close-out would resurrect the
   * previous turn's checklist in the card.
   */
  set(topicId: number, todos: TodoItem[], options?: TodoWriteOptions): TodoItem[] {
    const wasStale = this.staleTopics.has(topicId)
    const reveal = options?.reveal ?? true
    this.itemsByTopic.set(topicId, todos)
    if (reveal) this.staleTopics.delete(topicId)
    if (reveal || !wasStale) this.onChange?.(topicId, todos)
    return todos
  }

  /** Full list (model-facing: `read_todos`, compaction re-injection) */
  get(topicId: number): TodoItem[] {
    return this.itemsByTopic.get(topicId) ?? []
  }

  /** List the task card may show: empty while a fully completed previous list waits for a rewrite */
  getVisible(topicId: number): TodoItem[] {
    return this.staleTopics.has(topicId) ? [] : this.get(topicId)
  }

  /**
   * Start a new turn: let a **completed** previous checklist yield to the new turn without
   * discarding it.
   *
   * An unfinished list is deliberately left visible: it is still the user's outstanding work, and
   * hiding it would make the next question look like the work disappeared. The model's next
   * `write_todos` replaces it; until then the card keeps showing the pending items.
   *
   * Broadcasts an empty list when something was actually hidden, so every mounted card (including
   * one remounted after a question/approval) clears immediately instead of re-reading the old list.
   * Returns whether a previously visible list was hidden.
   */
  beginTurn(topicId: number): boolean {
    const todos = this.itemsByTopic.get(topicId)
    if (!todos || todos.length === 0) return false
    if (this.staleTopics.has(topicId)) return false
    // Unfinished work must survive the turn boundary: only a list whose items are all completed is
    // stale. (The turn-end close-out normally leaves only pending items here, never a spinner.)
    if (todos.some((todo) => todo.status !== 'completed')) return false
    this.staleTopics.add(topicId)
    this.onChange?.(topicId, [])
    return true
  }

  /** Clear the corresponding list when a topic is deleted */
  clear(topicId: number): void {
    this.itemsByTopic.delete(topicId)
    this.staleTopics.delete(topicId)
  }

  /**
   * Discard every list (used when the account data space switches).
   *
   * topicId auto-increments separately in each account's database, so after switching databases
   * the same id may point at a different topic; without clearing, the previous account's plan
   * would be shown on the new account's conversation.
   */
  reset(): void {
    this.itemsByTopic.clear()
    this.staleTopics.clear()
  }
}

/**
 * Process-level singleton: shared across requests, used by the Runtime and main-process broadcasts
 */
export const todoStore = new TodoStore()
