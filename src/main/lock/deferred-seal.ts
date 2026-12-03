/**
 * Deferred at-rest sealing for the lock screen.
 *
 * User requirement (2026-12): locking must **not** interrupt an in-progress AI turn or other system
 * work. For the legacy plaintext layout the lock screen therefore goes up immediately (UI locked,
 * content protection on), while the profile stays plaintext and the vault master key stays in memory
 * until the active work drains. Only then is the profile sealed, the maintenance loop stopped and
 * the vault key dropped — after that point the lock screen is a real vault gate.
 *
 * With encrypted-at-rest storage there is nothing to defer: the database is already ciphertext on
 * disk and must stay open, so the lock service's work probe reports "nothing active" and this
 * coordinator performs the at-rest transition (bounded snapshot + vault key drop) immediately. The
 * coordinator itself is layout-agnostic and is kept unchanged for the legacy path and future
 * profile items.
 *
 * The coordinator is pure (no Electron imports, injected sleep/probes) so the drain/cancel semantics
 * are unit-testable under plain Node:
 *
 *  - `schedule()` seals once, after `hasActiveWork()` has been false for one poll;
 *  - `cancel()` (the user unlocked before the seal started) invalidates the pending seal; a later
 *    lock schedules a fresh one;
 *  - once `seal()` has started it cannot be cancelled (`cancel()` returns false) — the screen stays
 *    locked and the user retries after the transition finishes.
 */

/** A probe that returns true while a subsystem still has work using the open profile. */
export type DeferredSealWorkProbe = () => boolean

const workProbes = new Set<DeferredSealWorkProbe>()

/**
 * Registers an additional "still working" probe (for example the cloud sync scheduler, which lives
 * behind the edition seam and cannot be imported here). Returns an unregister function.
 */
export function registerDeferredSealWorkProbe(probe: DeferredSealWorkProbe): () => void {
  workProbes.add(probe)
  return (): void => {
    workProbes.delete(probe)
  }
}

/** True while any registered subsystem reports active work. A throwing probe is ignored. */
export function hasRegisteredActiveWork(): boolean {
  for (const probe of [...workProbes]) {
    try {
      if (probe()) return true
    } catch {
      // A broken probe must never break the lock transition
    }
  }
  return false
}

export type DeferredSealState = 'idle' | 'waiting' | 'sealing' | 'sealed' | 'failed'

export type DeferredSealOutcome = 'sealed' | 'cancelled' | 'failed'

export interface DeferredSealLogger {
  info(message: string): void
  warn(message: string, error?: unknown): void
}

export interface DeferredSealOptions {
  /** True while any AI turn / scheduled run / background job still uses the open profile. */
  hasActiveWork: () => boolean
  /**
   * Performs the at-rest transition (seal the profile, stop maintenance, drop the vault key).
   * Called exactly once per non-cancelled schedule; rejects are captured as the `failed` outcome.
   */
  seal: () => Promise<void>
  /** How often the drain state is re-checked (default 250 ms). */
  pollIntervalMs?: number
  /** Injected sleep (tests pass a controllable one); defaults to `setTimeout`. */
  sleep?: (ms: number) => Promise<void>
  logger?: DeferredSealLogger
}

/** Default poll interval for re-checking the drain state. */
const DEFAULT_POLL_INTERVAL_MS = 250

/** Sleep helper over the ambient timer (tests inject their own). */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class DeferredSealCoordinator {
  private readonly hasActiveWork: () => boolean
  private readonly seal: () => Promise<void>
  private readonly pollIntervalMs: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly logger: DeferredSealLogger | undefined
  /** Incremented on every schedule/cancel: a running drain stops when its token is stale. */
  private token = 0
  private state: DeferredSealState = 'idle'
  private pending: Promise<DeferredSealOutcome> | null = null

  constructor(options: DeferredSealOptions) {
    if (!options || typeof options !== 'object') {
      throw new TypeError('DeferredSealCoordinator requires an options object')
    }
    if (typeof options.seal !== 'function') {
      throw new TypeError('DeferredSealCoordinator requires a seal function')
    }
    if (typeof options.hasActiveWork !== 'function') {
      throw new TypeError('DeferredSealCoordinator requires a hasActiveWork function')
    }
    this.hasActiveWork = options.hasActiveWork
    this.seal = options.seal
    this.pollIntervalMs =
      typeof options.pollIntervalMs === 'number' && options.pollIntervalMs >= 0
        ? options.pollIntervalMs
        : DEFAULT_POLL_INTERVAL_MS
    this.sleep = options.sleep ?? defaultSleep
    this.logger = options.logger
  }

  /** Current lifecycle state (also used by the lock service to answer unlock requests). */
  getState(): DeferredSealState {
    return this.state
  }

  /** True while the seal has been scheduled but the drain is still waiting. */
  isWaiting(): boolean {
    return this.state === 'waiting'
  }

  /** True while `seal()` is running (cannot be cancelled any more). */
  isSealing(): boolean {
    return this.state === 'sealing'
  }

  /**
   * Starts (or joins) the deferred seal. The seal runs after `hasActiveWork()` has been false for one
   * poll interval; a fresh call while one is already pending returns the same promise.
   */
  schedule(): Promise<DeferredSealOutcome> {
    if (this.pending) return this.pending
    const token = ++this.token
    this.state = 'waiting'
    this.logger?.info('[LockScreen] Profile seal deferred until active work drains')
    const promise = this.run(token).then(
      (outcome) => {
        if (this.pending === promise) this.pending = null
        return outcome
      },
      (error: unknown) => {
        if (this.pending === promise) this.pending = null
        this.logger?.warn('[LockScreen] Deferred profile seal failed unexpectedly:', error)
        return 'failed' as const
      }
    )
    this.pending = promise
    return promise
  }

  /**
   * Cancels a seal that has not started yet (the user unlocked before the work drained). Returns
   * false when there is no pending seal or the seal is already running.
   */
  cancel(): boolean {
    if (this.state === 'sealing') return false
    if (this.pending === null) return false
    this.pending = null
    this.token += 1
    this.state = 'idle'
    this.logger?.info('[LockScreen] Deferred profile seal cancelled (unlocked before it ran)')
    return true
  }

  /**
   * Forgets any pending seal without sealing (used by app quit, which performs its own final seal).
   * A seal that is already running is left to finish.
   */
  dispose(): void {
    if (this.state === 'sealing') return
    this.pending = null
    this.token += 1
    this.state = 'idle'
  }

  private async run(token: number): Promise<DeferredSealOutcome> {
    while (this.hasActiveWork()) {
      if (this.token !== token) return 'cancelled'
      await this.sleep(this.pollIntervalMs)
    }
    if (this.token !== token) return 'cancelled'
    this.state = 'sealing'
    try {
      await this.seal()
    } catch (error) {
      this.state = 'failed'
      this.logger?.warn('[LockScreen] Deferred profile seal failed:', error)
      return 'failed'
    }
    this.state = 'sealed'
    return 'sealed'
  }
}
