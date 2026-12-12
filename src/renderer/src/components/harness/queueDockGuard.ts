/**
 * In-flight guard for the interjection queue dock actions (HARNESS-U-03).
 *
 * The main process is the source of truth for the queue: remove / edit / steer round-trips are
 * asynchronous, and the row is only removed by the broadcast that follows. Without a synchronous
 * guard a double click dispatches the same IPC twice (the second call lands on an unknown item and
 * surfaces a duplicate error toast). React state cannot close that window: two clicks in the same
 * tick both read the pre-update state. This small class records the entry id synchronously, so the
 * second dispatch is dropped before it reaches the preload bridge.
 *
 * Pure (no React, no IPC) so it is covered by the offline regression suite.
 */
export class InFlightActionGuard {
  private readonly inFlight = new Set<string>()

  /**
   * Marks `id` in flight and reports whether the caller may dispatch. Returns `false` when the same
   * entry already has an action pending — the caller must not issue the IPC a second time.
   */
  tryStart(id: string): boolean {
    if (this.inFlight.has(id)) return false
    this.inFlight.add(id)
    return true
  }

  /** Releases the entry once its action settled (success or failure). */
  finish(id: string): void {
    this.inFlight.delete(id)
  }

  /** Whether an action for `id` is still pending (drives the disabled state of the row). */
  has(id: string): boolean {
    return this.inFlight.has(id)
  }

  /** Drops every pending marker (used when the dock unmounts). */
  clear(): void {
    this.inFlight.clear()
  }
}
