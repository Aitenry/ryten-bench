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
 * - Visibility is turn-scoped: `beginTurn` hides the previous turn's list from the card without
 *   discarding it, and a new write in this turn makes the new list visible again. The hidden list
 *   stays readable for `read_todos` / compaction but can no longer appear as a later reply's result.
 *   A new turn that starts before a persisted list is hydrated remembers that yield and hides the
 *   hydrated list too (no stale content popping back after a reply ends).
 * - Persistence is injected (`attachPersistence`): the store itself stays Electron-free, and the
 *   main process wires the database port at startup. `ensure(topicId)` hydrates from storage once
 *   per process; writes are debounced, and a storage failure never blocks a turn.
 */

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

export type TodoUpdateListener = (topicId: number, todos: TodoItem[]) => void

/** Storage port used to make the list survive a restart (implemented by the main process). */
export interface TodoPersistencePort {
  /** Read a topic's stored list; `null` when the topic has none. */
  load(topicId: number): Promise<TodoItem[] | null>
  /** Persist the whole list (last write wins). */
  save(topicId: number, todos: TodoItem[]): Promise<void> | void
  /** Remove a topic's stored list. */
  remove(topicId: number): Promise<void> | void
}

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

  /**
   * Topics whose new turn started before their persisted list was hydrated.
   *
   * `beginTurn` cannot see a list that is not in memory yet; without this marker the later
   * hydration would broadcast the previous session's list and make old task content appear in the
   * new reply. Hydration therefore retires the loaded list from the card (still readable via
   * `get` / `read_todos`) until the current turn writes a new one.
   */
  private readonly pendingBeginTurn = new Set<number>()

  /** Injected storage port; absent means the list is process-only (tests, headless). */
  private persistence?: TodoPersistencePort
  /** Topics already hydrated (or written before hydration finished). */
  private readonly loaded = new Set<number>()
  /** Topics written in this process; a write always wins over a late hydration read. */
  private readonly written = new Set<number>()
  /** In-flight hydration per topic (one read, shared by concurrent callers). */
  private readonly loads = new Map<number, Promise<void>>()
  /** Pending debounced persistence writes per topic. */
  private readonly saveTimers = new Map<number, ReturnType<typeof setTimeout>>()

  /** Debounce before a write reaches storage (milliseconds). */
  saveDelayMs = 500

  /** Change callback (injected by the main process to broadcast to the renderer) */
  onChange?: TodoUpdateListener

  /**
   * Attach the storage port (main process startup).
   * @param port - database-backed persistence.
   */
  attachPersistence(port: TodoPersistencePort): void {
    this.persistence = port
  }

  /**
   * Hydrate a topic's persisted list once per process.
   *
   * A write that landed before the read finishes wins: `set` marks the topic `written`, and the
   * hydration result is discarded for it. Read failures leave the in-memory state untouched (the
   * model can still use the list for this session); they never throw into a turn.
   * @param topicId - topic to hydrate.
   */
  async ensure(topicId: number): Promise<void> {
    if (topicId <= 0 || !this.persistence) return
    if (this.loaded.has(topicId) || this.written.has(topicId)) return
    const inflight = this.loads.get(topicId)
    if (inflight) return inflight
    const run = (async () => {
      try {
        const items = await this.persistence?.load(topicId)
        if (items && !this.written.has(topicId)) {
          this.itemsByTopic.set(topicId, items)
          this.loaded.add(topicId)
          if (this.pendingBeginTurn.delete(topicId)) {
            this.staleTopics.add(topicId)
            this.onChange?.(topicId, [])
            return
          }
          this.onChange?.(topicId, this.getVisible(topicId))
          return
        }
      } catch {
        // Best effort: an unavailable database must not break the turn.
      }
      this.loaded.add(topicId)
      this.pendingBeginTurn.delete(topicId)
    })().finally(() => this.loads.delete(topicId))
    this.loads.set(topicId, run)
    return run
  }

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
    this.written.add(topicId)
    this.pendingBeginTurn.delete(topicId)
    if (reveal) this.staleTopics.delete(topicId)
    if (reveal || !wasStale) this.onChange?.(topicId, todos)
    this.scheduleSave(topicId)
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
   * Start a new turn: let the previous checklist yield to the new turn without discarding it.
   *
   * Any previous list yields to the new turn (finished or not): the card belongs to this turn and
   * must not show the previous reply's task content once a new reply starts/ends. The list itself
   * stays available to the model (`get` / `read_todos` / work-state prompt), and the model's next
   * `write_todos` replaces and reveals it.
   *
   * Broadcasts an empty list when something was actually hidden, so every mounted card (including
   * one remounted after a question/approval) clears immediately instead of re-reading the old list.
   * Returns whether a previously visible list was hidden.
   */
  beginTurn(topicId: number): boolean {
    const todos = this.itemsByTopic.get(topicId)
    if (!todos) {
      // Not hydrated yet: remember the yield so hydration retires the persisted previous list
      if (this.persistence && !this.loaded.has(topicId) && !this.written.has(topicId)) {
        this.pendingBeginTurn.add(topicId)
      }
      return false
    }
    if (todos.length === 0) return false
    if (this.staleTopics.has(topicId)) return false
    this.staleTopics.add(topicId)
    this.onChange?.(topicId, [])
    return true
  }

  /** Clear the corresponding list when a topic is deleted */
  clear(topicId: number): void {
    this.itemsByTopic.delete(topicId)
    this.staleTopics.delete(topicId)
    this.pendingBeginTurn.delete(topicId)
    this.loaded.delete(topicId)
    this.written.delete(topicId)
    this.cancelSave(topicId)
    if (!this.persistence) return
    try {
      void Promise.resolve(this.persistence.remove(topicId)).catch(() => {})
    } catch {
      // Best effort: the row cascades away with the topic anyway.
    }
  }

  /**
   * Discard every list (used when the account data space switches).
   *
   * topicId auto-increments separately in each account's database, so after switching databases
   * the same id may point at a different topic; without clearing, the previous account's plan
   * would be shown on the new account's conversation.
   */
  reset(): void {
    for (const topicId of [...this.saveTimers.keys()]) this.cancelSave(topicId)
    this.itemsByTopic.clear()
    this.staleTopics.clear()
    this.pendingBeginTurn.clear()
    this.loaded.clear()
    this.written.clear()
    this.loads.clear()
  }

  /**
   * Write every pending debounced save now (shutdown and tests).
   * @param topicId - one topic, or all pending topics when omitted.
   */
  async flush(topicId?: number): Promise<void> {
    const ids = topicId === undefined ? [...this.saveTimers.keys()] : [topicId]
    await Promise.all(
      ids.map(async (id) => {
        if (!this.saveTimers.has(id)) return
        this.cancelSave(id)
        await this.persist(id)
      })
    )
  }

  /** Debounce one persistence write. */
  private scheduleSave(topicId: number): void {
    if (!this.persistence || this.saveDelayMs <= 0) {
      if (this.persistence) void this.persist(topicId)
      return
    }
    this.cancelSave(topicId)
    const timer = setTimeout(() => {
      this.saveTimers.delete(topicId)
      void this.persist(topicId)
    }, this.saveDelayMs)
    ;(timer as { unref?: () => void }).unref?.()
    this.saveTimers.set(topicId, timer)
  }

  /** Cancel a pending debounced write. */
  private cancelSave(topicId: number): void {
    const timer = this.saveTimers.get(topicId)
    if (!timer) return
    clearTimeout(timer)
    this.saveTimers.delete(topicId)
  }

  /** Best-effort persistence of the current list. */
  private async persist(topicId: number): Promise<void> {
    if (!this.persistence) return
    try {
      await this.persistence.save(topicId, this.get(topicId))
    } catch {
      // The port logs; a storage failure must never surface as a turn failure.
    }
  }
}

/**
 * Process-level singleton: shared across requests, used by the Runtime and main-process broadcasts
 */
export const todoStore = new TodoStore()
