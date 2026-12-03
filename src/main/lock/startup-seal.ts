/**
 * Startup ordering for the deferred at-rest seal.
 *
 * With "lock on startup" enabled the lock screen must cover the first frame (privacy), but the
 * at-rest phase — sealing the profile and dropping the vault master key — must **not** start while
 * startup is still opening the database, running migrations or parked at the vault-unlock gate.
 * The startup lock therefore only *arms* this gate; `releaseStartupDeferredSeal()` (called by the
 * startup flow once initialization finished or parked at the gate) is what schedules the seal.
 *
 * Kept dependency-free so the ordering itself is unit-testable under plain Node.
 */
export class StartupSealGate {
  private armed = false
  private released = false

  /** Records that the startup lock is up and the at-rest transition has to wait. */
  arm(): void {
    this.armed = true
    this.released = false
  }

  /** True while the startup lock is waiting for initialization to settle. */
  isArmed(): boolean {
    return this.armed
  }

  /**
   * Releases the startup gate exactly once. Returns true when this call is the one that released
   * it (the caller then schedules the deferred seal); repeated releases are ignored.
   */
  release(): boolean {
    if (!this.armed || this.released) return false
    this.armed = false
    this.released = true
    return true
  }

  /** Forgets an armed startup gate (unlock, quit, or the lock screen being disabled). */
  clear(): void {
    this.armed = false
    this.released = false
  }
}
