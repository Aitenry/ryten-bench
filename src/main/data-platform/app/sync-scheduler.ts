/**
 * Sync scheduler: when to run `SyncRunner.syncOnce()`, and when not to.
 *
 * The engine already serialises overlapping operations and owns the batch state; the scheduler
 * only decides *timing* and *preconditions*. It is deliberately Electron-free (logger, timers,
 * online/vault/session probes are injected ports) so the full timing behaviour is tested with a
 * fake clock in plain Node.
 *
 * Behaviour (RFC §5.4, data-platform page):
 * - one immediate cycle on `start()`, then a periodic cycle every {@link DEFAULT_INTERVAL_MS};
 * - `requestPush()` debounces a cycle 5 s after the last local write, so a burst of edits produces
 *   one push;
 * - cycles are skipped while offline, while the vault is locked or while signed out (the local
 *   outbox keeps accumulating; the next tick picks it up);
 * - a failed cycle is logged and the next attempt backs off exponentially up to 5 minutes; a
 *   success resets both the backoff and the recorded error;
 * - a cycle that fails with the typed `cursor-too-old` transport error resets sync progress once and
 *   retries immediately; the recovery is bounded to one reset per failure streak, so a server that
 *   keeps rejecting the cursor surfaces a normal failure instead of looping. The reset is the
 *   correct recovery because the server no longer retains the changes this device is based on (a
 *   retention gap): the next pull rebuilds the enabled datasets from a snapshot, and the
 *   transactional outbox replays the pending local changes against the new cursor;
 * - a cycle that fails with the typed `vault-locked` transport error is a **pause**, not a
 *   failure: it is not counted towards the backoff, the normal cadence resumes once the vault is
 *   unlocked, and {@link SchedulerState.pausedReason} reports the pause to the UI;
 * - `onScopeChanged()` resets sync progress (the engine re-snapshots the newly enabled datasets)
 *   and then runs a cycle immediately;
 * - `stop()` cancels pending timers and waits for the in-flight cycle, so logout / vault lock /
 *   account switch never leaves a cycle running against a stale session;
 * - at most one cycle runs at a time. A trigger that arrives during a cycle is coalesced into at
 *   most one follow-up run (never an unbounded queue).
 *
 * State is exposed through `getState()` (for the Data Platform page) and `onStateChanged()`
 * (mirrors the existing `onStateChanged` hooks used by the Lattice hub/sync modules).
 */
import type { SyncReport } from './sync-engine.ts'
import { isCursorTooOldError, isVaultLockedError } from '../ports/cloud.ts'

export const DEFAULT_INTERVAL_MS = 60_000
export const DEFAULT_PUSH_DEBOUNCE_MS = 5_000
export const DEFAULT_MAX_BACKOFF_MS = 300_000

/** What the scheduler needs from the sync engine. */
export interface SyncRunner {
  syncOnce(): Promise<SyncReport>
  /** Clears sync progress so the next pull rebuilds the enabled datasets from a snapshot. */
  resetSync(): Promise<void>
}

/** Injected timers/clock so tests can drive time deterministically. */
export interface SchedulerClock {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  now(): number
}

/**
 * Cheap preconditions read on every trigger (not cached: the user can lock the vault or lose the
 * network at any moment). `isSyncing` is optional so an external trigger (a UI "sync now" button)
 * can be respected once that wiring exists.
 */
export interface SchedulerSignals {
  isOnline(): boolean
  isVaultUnlocked(): boolean
  /**
   * Optional finer-grained key state (account-rooted data key): distinguishes "a vault exists but
   * is locked" from "this profile has no data key yet" so the UI can name the right fix. When
   * omitted, `isVaultUnlocked` degrades to locked/unlocked.
   */
  dataKeyState?(): 'unlocked' | 'locked' | 'uninitialized'
  isSignedIn(): boolean
  isSyncing?(): boolean
}

/** Why the loop is paused on a precondition the user must fix (not a failed attempt). */
export type SchedulerPausedReason = 'vault-locked' | 'vault-uninitialized'

/** Snapshot for the Data Platform page; timestamps are epoch milliseconds. */
export interface SchedulerState {
  readonly lastRunAt: number | null
  readonly lastError: string | null
  readonly nextRunAt: number | null
  readonly running: boolean
  /**
   * Set while a lock precondition holds the loop: `'vault-locked'` after a cycle failed with that
   * error (or when the unlock signal says the vault is locked). `null` while running normally.
   */
  readonly pausedReason: SchedulerPausedReason | null
}

export interface SyncSchedulerOptions {
  readonly runner: SyncRunner
  readonly clock: SchedulerClock
  readonly signals: SchedulerSignals
  /** Normal cadence; defaults to 60 s. */
  readonly intervalMs?: number
  /** Debounce applied to `requestPush()`; defaults to 5 s. */
  readonly pushDebounceMs?: number
  /** Upper bound of the retry backoff; defaults to 5 min. */
  readonly maxBackoffMs?: number
  /**
   * Failure log sink. Injected so this module imports no Electron logger; the connected
   * composition passes `electron-log`.
   */
  readonly log?: (message: string, error: unknown) => void
}

export type SchedulerRunReason = 'startup' | 'interval' | 'push' | 'scope-change' | 'coalesced'

function stateOf(
  lastRunAt: number | null,
  lastError: string | null,
  nextRunAt: number | null,
  running: boolean,
  pausedReason: SchedulerPausedReason | null
): SchedulerState {
  return { lastRunAt, lastError, nextRunAt, running, pausedReason }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class SyncScheduler {
  private readonly runner: SyncRunner
  private readonly clock: SchedulerClock
  private readonly signals: SchedulerSignals
  private readonly intervalMs: number
  private readonly pushDebounceMs: number
  private readonly maxBackoffMs: number
  private readonly log: ((message: string, error: unknown) => void) | undefined
  private readonly listeners = new Set<(state: SchedulerState) => void>()

  private started = false
  private running = false
  private failures = 0
  private lastRunAt: number | null = null
  private lastError: string | null = null
  private nextRunAt: number | null = null
  private pausedReason: SchedulerPausedReason | null = null
  private nextTimer: unknown = null
  private debounceTimer: unknown = null
  private inFlight: Promise<void> | null = null
  /** One follow-up run requested while a cycle was in flight (never an unbounded queue). */
  private coalesced = false
  /** True once progress was reset for the current failure streak; bounds cursor recovery to one. */
  private cursorRecoveryAttempted = false

  constructor(options: SyncSchedulerOptions) {
    if (!options || typeof options.runner?.syncOnce !== 'function') {
      throw new TypeError('SyncScheduler requires a SyncRunner')
    }
    if (!options.clock || typeof options.clock.now !== 'function') {
      throw new TypeError('SyncScheduler requires a SchedulerClock')
    }
    if (!options.signals) throw new TypeError('SyncScheduler requires SchedulerSignals')
    this.runner = options.runner
    this.clock = options.clock
    this.signals = options.signals
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
    this.pushDebounceMs = options.pushDebounceMs ?? DEFAULT_PUSH_DEBOUNCE_MS
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS
    this.log = options.log
  }

  /** Starts the loop: one immediate cycle, then the periodic cadence (or the retry backoff). */
  start(): void {
    if (this.started) return
    this.started = true
    this.failures = 0
    this.lastError = null
    this.pausedReason = null
    this.cursorRecoveryAttempted = false
    this.emit()
    void this.runCycle('startup')
  }

  /**
   * Stops the loop: cancels every timer and waits for an in-flight cycle. Idempotent; the
   * scheduler can be started again afterwards.
   */
  async stop(): Promise<void> {
    this.started = false
    this.coalesced = false
    this.clearNextTimer()
    this.clearDebounceTimer()
    this.nextRunAt = null
    this.pausedReason = null
    this.emit()
    const inFlight = this.inFlight
    if (inFlight) await inFlight
  }

  /**
   * Requests a push after a local write: coalesces bursts for {@link pushDebounceMs}. Ignored while
   * stopped (the outbox keeps the change; the next start pushes it).
   */
  requestPush(): void {
    if (!this.started) return
    this.clearDebounceTimer()
    this.debounceTimer = this.clock.setTimeout(() => {
      this.debounceTimer = null
      if (!this.started) return
      if (this.running) {
        this.coalesced = true
        return
      }
      void this.runCycle('push')
    }, this.pushDebounceMs)
    this.emit()
  }

  /**
   * The per-dataset scope changed: forget sync progress (the engine must snapshot the datasets it
   * starts receiving) and run immediately. Stops a pending periodic/debounced cycle so the reset
   * is not raced by an older trigger.
   */
  async onScopeChanged(): Promise<void> {
    if (!this.started) return
    this.clearNextTimer()
    this.clearDebounceTimer()
    try {
      await this.runner.resetSync()
      this.failures = 0
      this.lastError = null
      this.cursorRecoveryAttempted = false
    } catch (error) {
      // A failed reset must not wedge the loop: report it and let the following cycle try.
      this.lastError = errorMessage(error)
      if (isVaultLockedError(error)) {
        this.pausedReason = 'vault-locked'
        this.log?.('[DataPlatformSync] Sync progress reset paused: the vault is locked', error)
      } else {
        this.failures += 1
        this.log?.('[DataPlatformSync] Failed to reset sync progress after a scope change', error)
      }
    }
    if (!this.started) return
    this.emit()
    if (this.running) {
      this.coalesced = true
      return
    }
    await this.runCycle('scope-change')
  }

  getState(): SchedulerState {
    return stateOf(this.lastRunAt, this.lastError, this.nextRunAt, this.running, this.pausedReason)
  }

  /** Subscribes to state changes; returns an unsubscribe function (existing `onStateChanged` style). */
  onStateChanged(listener: (state: SchedulerState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────────────

  private keyState(): 'unlocked' | 'locked' | 'uninitialized' {
    if (this.signals.dataKeyState) return this.signals.dataKeyState()
    return this.signals.isVaultUnlocked() ? 'unlocked' : 'locked'
  }

  private pausedReasonForKey(): SchedulerPausedReason | null {
    const state = this.keyState()
    if (state === 'unlocked') return null
    return state === 'locked' ? 'vault-locked' : 'vault-uninitialized'
  }

  private canRun(): boolean {
    if (!this.signals.isSignedIn()) return false
    if (this.keyState() !== 'unlocked') return false
    if (!this.signals.isOnline()) return false
    if (this.signals.isSyncing?.() === true) return false
    return true
  }

  /** Runs one cycle when allowed; otherwise schedules the next normal tick without counting a failure. */
  private runCycle(reason: SchedulerRunReason): Promise<void> {
    if (!this.started) return Promise.resolve()
    if (this.running) {
      this.coalesced = true
      return Promise.resolve()
    }
    if (!this.canRun()) {
      // The cycle is skipped by a precondition (offline, signed out, no key / locked vault). Mirror
      // the key state into `pausedReason` so the page can explain why nothing is syncing.
      this.pausedReason = this.pausedReasonForKey()
      this.scheduleNext()
      return Promise.resolve()
    }
    this.pausedReason = null
    this.clearNextTimer()
    this.running = true
    this.emit()
    const task = (async (): Promise<void> => {
      try {
        await this.syncWithCursorRecovery(reason)
        this.failures = 0
        this.lastError = null
        this.pausedReason = null
        // A successful cycle ends the cursor-retention failure streak: the next one may recover again.
        this.cursorRecoveryAttempted = false
      } catch (error) {
        this.lastError = errorMessage(error)
        if (isVaultLockedError(error)) {
          // A locked vault is a precondition the user fixes, not a failed attempt: do not grow the
          // backoff, so the loop resumes on the normal interval right after the unlock (the
          // vault-lock signal keeps skipping cycles until then).
          this.pausedReason = 'vault-locked'
          this.log?.(`[DataPlatformSync] Sync cycle (${reason}) paused: the vault is locked`, error)
        } else {
          this.failures += 1
          this.log?.(`[DataPlatformSync] Sync cycle (${reason}) failed`, error)
        }
      } finally {
        this.lastRunAt = this.clock.now()
        this.running = false
        this.inFlight = null
        this.emit()
        if (this.started) this.scheduleNext()
        const followUp = this.coalesced && this.started
        this.coalesced = false
        if (followUp) void this.runCycle('coalesced')
      }
    })()
    this.inFlight = task
    return task
  }

  /**
   * Runs one cycle, recovering once from `cursor-too-old`.
   *
   * That error means the server no longer retains the changes this device's cursor is based on (a
   * retention gap, for example after a long offline period). Resetting local sync progress is the
   * only correct recovery: the next pull rebuilds the enabled datasets from a snapshot, and the
   * transactional outbox replays pending local changes against the new cursor.
   *
   * The retry is bounded by {@link cursorRecoveryAttempted}: after a reset the flag stays set until a
   * cycle finally succeeds, so a server that keeps rejecting the cursor surfaces a normal failure
   * (logged, backed off, reported in {@link SchedulerState.lastError}) instead of resetting and
   * retrying on every tick.
   */
  private async syncWithCursorRecovery(reason: SchedulerRunReason): Promise<void> {
    try {
      await this.runner.syncOnce()
    } catch (error) {
      if (!isCursorTooOldError(error) || this.cursorRecoveryAttempted) throw error
      this.cursorRecoveryAttempted = true
      this.log?.(
        `[DataPlatformSync] Sync cycle (${reason}) cursor is too old; ` +
          'resetting progress and resyncing from a snapshot',
        error
      )
      await this.runner.resetSync()
      await this.runner.syncOnce()
    }
  }

  /** Schedules the next periodic tick, or the exponential retry backoff after a failure. */
  private scheduleNext(): void {
    if (!this.started) return
    this.clearNextTimer()
    const delay = this.failures > 0 ? this.backoffDelay() : this.intervalMs
    this.nextRunAt = this.clock.now() + delay
    this.nextTimer = this.clock.setTimeout(() => {
      this.nextTimer = null
      this.nextRunAt = null
      void this.runCycle('interval')
    }, delay)
    this.emit()
  }

  /**
   * 1st failure retries after the normal interval, then 2×, 4×, … capped at `maxBackoffMs`.
   * Resetting on success is intentional: a healthy cycle starts the cadence over.
   */
  private backoffDelay(): number {
    const exponent = Math.min(this.failures - 1, 16)
    return Math.min(this.intervalMs * 2 ** exponent, this.maxBackoffMs)
  }

  private clearNextTimer(): void {
    if (this.nextTimer === null) return
    this.clock.clearTimeout(this.nextTimer)
    this.nextTimer = null
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer === null) return
    this.clock.clearTimeout(this.debounceTimer)
    this.debounceTimer = null
  }

  private emit(): void {
    const state = this.getState()
    for (const listener of [...this.listeners]) {
      try {
        listener(state)
      } catch (error) {
        this.log?.('[DataPlatformSync] Scheduler state listener failed', error)
      }
    }
  }
}
