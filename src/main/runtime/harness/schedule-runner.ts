/**
 * Schedule runner (main-process timer plus an injectable "start a turn" callback).
 *
 * Design tradeoffs:
 * - **Injected execution entry**: what actually starts a turn is `runHarnessTurn` on the IPC side
 *   (it needs the window sender / stream event pipeline), so the runner only "nudges at the right
 *   time"; `drive` is injected by the wiring layer and the runner itself can be verified offline
 *   with a fake drive;
 * - **Single flight**: the same task never runs concurrently; when the topic already has a turn
 *   running, drive returns cancelled and the task is rescheduled for its new time (nothing lost,
 *   no pile-up);
 * - **Skip what was missed**: when several triggers were missed while the app was closed, nothing
 *   is caught up at startup; the next run is computed from "now" (catching up would flood the
 *   screen at once and old reminders are usually meaningless).
 */
import logger from 'electron-log'
import { nextRunAfterRun, selectDueTaskIds } from './schedule-core'
import { scheduleStore, type ScheduleStore } from './schedule-store'
import { getDatabaseGeneration } from '../../database/instance'
import { isDatabaseUnavailableError } from '../../database/readiness'
import type {
  ScheduledTask,
  ScheduleRunArtifact,
  ScheduleRunRecord,
  ScheduleRunStatus,
  ScheduleRunStep,
  ScheduleRunUsage
} from './schedule-types'
import { notifyScheduleComplete } from '../../notifications/notify-events'

/** One trigger request */
export interface ScheduledTurnRequest {
  task: ScheduledTask
  /** Text handed to the model as the user message (including the schedule note) */
  question: string
}

/**
 * Result of one triggered turn.
 *
 * `cancelled` is the only field the scheduler itself acts on; everything else is **run detail**
 * stored with the run record so the UI can show "what actually happened" (which conversation, which
 * reply, how many tokens, which files). All optional: an older wiring layer returns nothing.
 */
export interface ScheduledTurnResult {
  cancelled?: boolean
  /** Failure reason / short summary stored on the run record */
  detail?: string
  /** Conversation the run executed in (new-session tasks create one per run) */
  topicId?: number | null
  /** Assistant dialogue row produced by the run */
  dialogueId?: number | null
  usage?: ScheduleRunUsage | null
  steps?: ScheduleRunStep[] | null
  artifacts?: ScheduleRunArtifact[] | null
}

/** Start a turn; cancelled=true means it did not run (e.g. the topic already has a turn running) */
export type ScheduleDriveFn = (request: ScheduledTurnRequest) => Promise<ScheduledTurnResult | void>

/** Result of manually re-running one existing record */
export type ScheduleRerunResult =
  | { ok: true; run: ScheduleRunRecord }
  | {
      ok: false
      error:
        | 'unavailable'
        | 'busy'
        | 'not-found'
        | 'run-not-found'
        | 'target-missing'
        | 'not-executed'
        | 'record-failed'
    }

/** Default delivery text (English; the wiring layer can inject a localized version) */
export function defaultScheduleQuestion(task: ScheduledTask): string {
  // No "delivered automatically / do not ask" suffix: the task prompt is the whole instruction.
  return [`[Scheduled task: ${task.title}]`, task.prompt].join('\n')
}

export interface ScheduleRunnerOptions {
  store: ScheduleStore
  /** Override the delivery text (for localization) */
  buildQuestion?: (task: ScheduledTask) => string
  /**
   * Optional precondition checked before touching the store (defaults to "always runnable"). The app
   * wires it to "the database is open": while the profile is sealed by the lock screen the runner
   * must stay quiet instead of logging a database error every tick.
   */
  canRun?: () => boolean
}

/** Max tasks executed per tick (avoids starting several rounds at once on startup) */
const MAX_TASKS_PER_TICK = 3

export class ScheduleRunner {
  private readonly store: ScheduleStore
  private buildQuestion: (task: ScheduledTask) => string
  private canRun: () => boolean
  private drive: ScheduleDriveFn | null = null
  private timer: NodeJS.Timeout | null = null
  /** Ids of tasks currently executing (single flight) */
  private readonly running = new Set<string>()
  /** In-flight tick (store read + due task execution); read by the deferred lock seal drain check. */
  private tickInFlight: Promise<number> | null = null

  constructor(options: ScheduleRunnerOptions) {
    this.store = options.store
    this.buildQuestion = options.buildQuestion ?? defaultScheduleQuestion
    this.canRun = options.canRun ?? ((): boolean => true)
  }

  /** Inject/revoke the "start a turn" implementation (injected by IPC wiring; revoked on teardown) */
  configureDrive(drive?: ScheduleDriveFn): void {
    this.drive = drive ?? null
  }

  /**
   * Inject the precondition (the app uses "database open"). While it is false no store access is
   * attempted, so a locked (sealed) profile or a starting database does not produce error spam.
   */
  configureRunnable(check?: () => boolean): void {
    this.canRun = check ?? ((): boolean => true)
  }

  /** Inject the delivery text builder (localized version at wiring time; defaults to English) */
  configureQuestionBuilder(builder?: (task: ScheduledTask) => string): void {
    this.buildQuestion = builder ?? defaultScheduleQuestion
  }

  /** Start the periodic check (20s by default; idempotent) */
  start(intervalMs = 20_000): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      // tick isolates failures per task, so this only catches "list tasks / compute schedule"
      // level errors: log them, otherwise a fully stalled scheduler leaves the user with no clue
      // in the settings page or the logs.
      void this.tick().catch((err) => {
        logger.error('[Schedule] Tick failed:', err)
      })
    }, intervalMs)
    // The timer must not keep the process alive by itself (it must not hold up app exit)
    this.timer.unref?.()
  }

  /** Stop the periodic check (called on teardown) */
  stop(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  /**
   * Whether a tick (and therefore DB access / a scheduled turn) is currently in flight. The lock
   * screen's deferred seal waits for this to turn false before closing the database.
   */
  isBusy(): boolean {
    return this.running.size > 0 || this.tickInFlight !== null
  }

  /**
   * Wait until no scheduled work is in flight.
   *
   * Used by the in-place account switch: a tick that is already inside its scheduled turn is not a
   * chat stream (it is not registered in `activeHarnessStreams`), so the switch must drain it
   * explicitly before closing the old database. A turn still writing across the swap would have its
   * database work park in `getDatabaseInstanceWhenAvailable()` and resume against the **new**
   * account's database.
   *
   * @returns true when idle, false when the timeout elapsed first.
   */
  async waitIdle(timeoutMs = 15_000, pollMs = 50): Promise<boolean> {
    const deadline = Date.now() + Math.max(0, timeoutMs)
    const interval = Math.max(1, pollMs)
    for (;;) {
      if (!this.isBusy()) return true
      if (Date.now() >= deadline) return false
      await new Promise<void>((resolve) => setTimeout(resolve, interval))
    }
  }

  /**
   * Check and execute due tasks; returns how many were actually executed this round.
   *
   * Safe to call repeatedly (manual trigger / tests); a failure only affects that task, which is
   * recorded as failed while the next run is still scheduled. Concurrent callers share the in-flight
   * tick so the store is never read twice at once and `isBusy()` covers the whole operation.
   */
  async tick(now = new Date()): Promise<number> {
    const drive = this.drive
    if (!drive) return 0
    // The profile is sealed (app locked after the deferred transition) or the database is still
    // starting: skip quietly. The next tick after the unlock / initialization catches due tasks;
    // nothing is recorded as failed.
    if (!this.canRun()) return 0
    if (this.tickInFlight) return this.tickInFlight
    const promise = this.runTick(now)
    this.tickInFlight = promise
    try {
      return await promise
    } finally {
      if (this.tickInFlight === promise) this.tickInFlight = null
    }
  }

  private async runTick(now: Date): Promise<number> {
    const drive = this.drive
    if (!drive) return 0
    // Captured before any await: an in-place account switch replaces the database instance while a
    // scheduled turn is running, and the run record must then not be written into the new account's
    // database (the task id belongs to the previous data space). COMBO-03.
    const generation = getDatabaseGeneration()
    let tasks: ScheduledTask[]
    try {
      tasks = await this.store.list()
    } catch (err) {
      // `canRun()` is a pre-check and the connection can close right after it (the lock screen or
      // quit closes the database, and the final encrypted snapshot takes about a second). That is a
      // normal transition, not a scheduler failure: stay quiet and try again after the next open.
      if (isDatabaseUnavailableError(err)) {
        logger.debug('[Schedule] Tick skipped: the database became unavailable (locked/starting)')
        return 0
      }
      throw err
    }
    const dueIds = selectDueTaskIds(tasks, now, {
      running: this.running,
      limit: MAX_TASKS_PER_TICK
    })
    const byId = new Map(tasks.map((task) => [task.id, task]))
    const due = dueIds
      .map((id) => byId.get(id))
      .filter((task): task is ScheduledTask => task !== undefined)

    let executed = 0
    for (const task of due) {
      this.running.add(task.id)
      let status: 'completed' | 'cancelled' | 'failed' = 'completed'
      /** Run detail reported by the wiring layer (empty for older wiring / early failures) */
      let run: ScheduledTurnResult = {}
      try {
        const result = await drive({ task, question: this.buildQuestion(task) })
        if (result) {
          run = result
          if (result.cancelled) status = 'cancelled'
        }
      } catch (err) {
        status = 'failed'
        run = { detail: err instanceof Error ? err.message : String(err) }
        logger.error(`[Schedule] Task #${task.id} (${task.title}) failed:`, err)
      } finally {
        this.running.delete(task.id)
      }

      // Next trigger: a one-off task is disabled after running; others recompute from "now"
      // (missed triggers are not caught up)
      // A swap that happened while the turn was running: the run executed against the previous data
      // space, so its record is dropped instead of being attached to the new account's database.
      if (generation !== getDatabaseGeneration()) {
        logger.debug(
          `[Schedule] Run of task #${task.id} not recorded: the database instance was replaced`
        )
        executed += 1
        continue
      }
      const nextRunAt = nextRunAfterRun(task.when, now)
      try {
        await this.store.markRun(task.id, {
          status,
          ranAt: now.toISOString(),
          nextRunAt,
          enabled: status === 'cancelled' ? true : nextRunAt !== null,
          detail: run.detail ?? null,
          topicId: run.topicId ?? null,
          dialogueId: run.dialogueId ?? null,
          usage: run.usage ?? null,
          steps: run.steps ?? null,
          artifacts: run.artifacts ?? null
        })
      } catch (err) {
        // A recording failure does not undo the turn just executed, but a stale schedule would
        // re-trigger or stop triggering, so it must be logged. A connection closed by the lock
        // transition is the expected race and only worth a debug line.
        if (isDatabaseUnavailableError(err)) {
          logger.debug(
            `[Schedule] Run of task #${task.id} not recorded: the database became unavailable`
          )
        } else {
          logger.warn(`[Schedule] Failed to record run for task #${task.id}:`, err)
        }
      }
      // Scheduled runs are headless: there is no renderer event to tell the user the task finished,
      // so the OS notification is the only completion signal (fire-and-forget).
      void notifyScheduleComplete({
        title: task.title,
        status,
        reason: run.detail ?? undefined,
        topicId: run.topicId ?? undefined
      })
      executed += 1
    }
    return executed
  }

  /**
   * Re-run one existing record and **overwrite it in place** (same row id and `ran_at`, so the
   * history does not grow and the record keeps its position).
   *
   * The task's schedule is deliberately untouched: a manual re-run is not a new occurrence, so
   * `next_run_at` / `last_run_at` / `last_status` still describe the real schedule. If the turn
   * cannot start (task already running, target conversation gone), the stored record is left
   * untouched instead of being replaced by a "cancelled" result.
   */
  async rerun(taskId: string, runId: number): Promise<ScheduleRerunResult> {
    const drive = this.drive
    if (!drive) return { ok: false, error: 'unavailable' }
    // A manual re-run needs the database: report it as unavailable while the profile is sealed.
    if (!this.canRun()) return { ok: false, error: 'unavailable' }
    // Same swap guard as the tick path (see runTick): a data-space switch during the turn must not
    // make this re-run overwrite a record in the new account's database.
    const generation = getDatabaseGeneration()
    if (this.running.has(taskId)) return { ok: false, error: 'busy' }
    // Claim the task synchronously, before the first await: otherwise a tick could start the same
    // task while this lookup is in flight and both turns would run concurrently.
    this.running.add(taskId)
    let task: ScheduledTask
    let existing: ScheduleRunRecord | undefined
    /**
     * The claim must be released on **every** path that does not start the drive. Only the drive
     * phase's finally used to clear it, so `not-found` / `run-not-found` / store errors left the id
     * in `running` forever: `isBusy()` stayed true, `waitIdle()` could never succeed again, and every
     * later account switch timed out on the scheduler drain and fell back to a full relaunch.
     */
    let prepared = false
    try {
      const found = await this.store.get(taskId)
      if (!found) return { ok: false, error: 'not-found' }
      task = found
      existing = await this.store.getRun(taskId, runId)
      if (!existing) return { ok: false, error: 'run-not-found' }
      prepared = true
    } catch (err) {
      logger.warn(`[Schedule] Failed to prepare re-run of task #${taskId}:`, err)
      return { ok: false, error: 'not-executed' }
    } finally {
      // Do not release here when the drive is about to start: the drive phase holds the claim in its
      // own finally (single flight until the turn actually ends).
      if (!prepared) this.running.delete(taskId)
    }

    let status: ScheduleRunStatus = 'completed'
    let run: ScheduledTurnResult = {}
    try {
      const result = await drive({ task, question: this.buildQuestion(task) })
      if (result) {
        run = result
        if (result.cancelled) status = 'cancelled'
      }
    } catch (err) {
      status = 'failed'
      run = { detail: err instanceof Error ? err.message : String(err) }
      logger.error(`[Schedule] Re-run of task #${task.id} (${task.title}) failed:`, err)
    } finally {
      this.running.delete(taskId)
    }

    // Nothing actually executed: keep the previous record intact rather than stamping it
    // "cancelled". A deleted target conversation gets its own code so the page can say what to fix.
    if (status === 'cancelled') {
      return {
        ok: false,
        error: run.detail === 'target-missing' ? 'target-missing' : 'not-executed'
      }
    }

    // A swap that happened while the re-run executed: drop the update instead of writing the
    // previous account's record into the new data space.
    if (generation !== getDatabaseGeneration()) {
      logger.debug(
        `[Schedule] Re-run of task #${task.id} not recorded: the database instance was replaced`
      )
      return { ok: false, error: 'not-executed' }
    }

    try {
      const updated = await this.store.replaceRun(taskId, runId, {
        status,
        detail: run.detail ?? null,
        topicId: run.topicId ?? null,
        dialogueId: run.dialogueId ?? null,
        usage: run.usage ?? null,
        steps: run.steps ?? null,
        artifacts: run.artifacts ?? null
      })
      if (!updated) return { ok: false, error: 'run-not-found' }
      // Keep the task card consistent when the re-run record is the one it reports as "last run":
      // only the status is refreshed, the actual schedule times stay untouched.
      if (task.lastRunAt && existing.at === task.lastRunAt) {
        await this.store
          .update(taskId, { lastStatus: updated.status })
          .catch((err) => logger.warn('[Schedule] Failed to sync last status after re-run:', err))
      }
      return { ok: true, run: updated }
    } catch (err) {
      logger.warn(`[Schedule] Failed to overwrite run #${runId} of task #${task.id}:`, err)
      return { ok: false, error: 'record-failed' }
    }
  }
}

/** Process-level singleton: started/stopped by system wiring; IPC injects drive and localized texts */
export const scheduleRunner = new ScheduleRunner({ store: scheduleStore })
