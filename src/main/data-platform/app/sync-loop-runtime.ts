/**
 * Binding lifecycle of the cloud sync loop to the application database.
 *
 * The loop's store and engine capture the PGlite instance they were built against. A database swap
 * (creating the vault migrates the running legacy cluster to encrypted-at-rest storage, an in-place
 * account switch reconnects the profile directory, the startup gate reopens after an unlock)
 * closes the old instance and installs a new one. PGlite has no live reconnect: a loop left bound to
 * the old instance fails every following cycle with `Failed query: select ... from "data_sync_state"`
 * (reproduced in the live GUI run after "create vault then keep working"), and the UI keeps showing
 * "sync paused: unlock the vault" even though the vault is unlocked.
 *
 * This module owns exactly that concern: ensure a loop exists (single-flight), stop it cleanly
 * (waiting for an in-flight cycle, so no batch is left half written), and rebuild it onto the
 * database installed now. It is deliberately Electron-free — the connected composition injects the
 * database lookup, the loop construction and the status/availability reporting — so the rebind seam
 * is unit-testable with two real PGlite instances.
 *
 * Ordering rules:
 * - every transition is queued, so two broadcasts can never build two loops;
 * - a stop releases the composition's registrations *before* the scheduler is stopped, so a local
 *   write or a forget request that lands during shutdown cannot reach a loop that is going away;
 * - if the database or the session changes again while a loop is being built, the freshly built
 *   loop is discarded and the next rebind builds against whatever is installed then.
 */
import type { CloudTransport } from '../ports/cloud.ts'
import type { SyncScheduler } from './sync-scheduler.ts'

/** One running loop. `database` identifies the instance the store/engine were built against. */
export interface SyncLoopHandle {
  readonly database: object
  readonly scheduler: SyncScheduler
  readonly transport: CloudTransport
  /** Unregisters the composition's hooks (local-write listener, seal probe, settings listener). */
  release(): void
}

export interface SyncLoopRuntimeOptions {
  /** Builds a loop against the database installed right now; `null` when it must not run. */
  open(): Promise<SyncLoopHandle | null>
  /** The database instance installed right now; compared by identity, never by value. */
  currentDatabase(): object | null
  /** True while a loop may run (signed in). The vault state is a cycle precondition, not a gate. */
  isSignedIn(): boolean
  /** Availability reporting when a loop stops (`enabled: false` with this reason). */
  onStopped(reason: string): void
  log?(message: string, error: unknown): void
}

export class SyncLoopRuntime {
  private readonly options: SyncLoopRuntimeOptions
  private current: SyncLoopHandle | null = null
  /** Serialises lifecycle transitions so two broadcasts cannot build two loops. */
  private queue: Promise<void> = Promise.resolve()

  constructor(options: SyncLoopRuntimeOptions) {
    this.options = options
  }

  /** The running scheduler, or `null` while no loop exists (also the status DTO's source). */
  get scheduler(): SyncScheduler | null {
    return this.current === null ? null : this.current.scheduler
  }

  /** The running loop's transport, used for the per-entity account purge. */
  get transport(): CloudTransport | null {
    return this.current === null ? null : this.current.transport
  }

  /** The database instance the running loop is bound to, or `null` while stopped. */
  get database(): object | null {
    return this.current === null ? null : this.current.database
  }

  /**
   * Starts the loop when none exists. Idempotent and single-flight: repeated session broadcasts
   * while a start (or a running loop) is in progress do nothing.
   */
  ensureStarted(): Promise<void> {
    return this.enqueue(async () => {
      if (this.current !== null) return
      await this.openNow()
    })
  }

  /**
   * Rebuilds the loop onto the database instance that is installed now: stops the current loop
   * (waiting for its in-flight cycle) and starts a fresh one. A call while the loop is already bound
   * to the installed instance is a no-op, so repeated swap/session broadcasts stay cheap.
   */
  rebind(reason: string): Promise<void> {
    return this.enqueue(async () => {
      const target = this.options.currentDatabase()
      if (
        this.options.isSignedIn() &&
        target !== null &&
        this.current !== null &&
        this.current.database === target
      ) {
        return
      }
      await this.closeNow(reason)
      await this.openNow()
    })
  }

  /** Stops the loop and releases the composition's hooks. Safe to call when nothing is running. */
  stop(reason: string): Promise<void> {
    return this.enqueue(() => this.closeNow(reason))
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────────────

  private enqueue(work: () => Promise<void>): Promise<void> {
    const run = this.queue.then(work)
    // Keep the chain alive after a failed transition; the caller still sees the rejection.
    this.queue = run.catch(() => undefined)
    return run
  }

  private async openNow(): Promise<void> {
    if (this.current !== null) return
    if (!this.options.isSignedIn()) return
    if (this.options.currentDatabase() === null) return
    let next: SyncLoopHandle | null
    try {
      next = await this.options.open()
    } catch (error) {
      this.options.log?.('[DataPlatformSync] Failed to open the sync loop', error)
      return
    }
    if (next === null) return
    // The session ended or the database was swapped again while the loop was being built: discard
    // it instead of keeping a throwaway binding; the next broadcast rebuilds against what is
    // installed then.
    if (!this.options.isSignedIn() || this.options.currentDatabase() !== next.database) {
      await this.discard(next)
      return
    }
    this.current = next
  }

  private async closeNow(reason: string): Promise<void> {
    const current = this.current
    if (current === null) return
    this.current = null
    try {
      current.release()
    } catch (error) {
      this.options.log?.('[DataPlatformSync] Failed to release the sync loop hooks', error)
    }
    this.options.onStopped(reason)
    try {
      // Waits for the cycle that was in flight. The batch transaction either committed (and is
      // replayed/acknowledged by the next binding) or rolled back; nothing is left half written.
      await current.scheduler.stop()
    } catch (error) {
      this.options.log?.('[DataPlatformSync] Failed to stop the sync loop cleanly', error)
    }
  }

  private async discard(loop: SyncLoopHandle): Promise<void> {
    try {
      loop.release()
    } catch (error) {
      this.options.log?.('[DataPlatformSync] Failed to release a discarded sync loop', error)
    }
    try {
      await loop.scheduler.stop()
    } catch (error) {
      this.options.log?.('[DataPlatformSync] Failed to stop a discarded sync loop', error)
    }
  }
}
