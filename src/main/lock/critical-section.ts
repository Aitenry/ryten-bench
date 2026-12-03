/**
 * Named critical sections the deferred at-rest seal must not cross.
 *
 * Why this exists: the deferred seal drops the vault master key after the lock screen goes up. That
 * is safe once the profile is open and idle, but **not** while startup is still opening/ migrating
 * the database or while a vault bootstrap is in flight: an open that needs the key would then fail
 * with "The database is encrypted at rest; unlock the vault before opening it" and leave
 * initialization marked as failed.
 *
 * Modules that must not be interrupted register a section around the work; the lock service's work
 * probe reports the section as active, so the deferred seal waits for it (bounded, see the
 * coordinator's `criticalWaitMs`) instead of dropping the key mid-initialization.
 *
 * The module is intentionally dependency-free (no Electron, no logger) so it can be imported from
 * the Electron-free database layer and unit-tested under plain Node.
 */

/** Active registrations per section name (nested registrations are counted, not overwritten). */
const activeSections = new Map<string, number>()
/** When each section name was first entered (used for the bounded-wait diagnostics). */
const activeSince = new Map<string, number>()

/**
 * Marks a critical section as running. Returns an idempotent release function.
 *
 * @param name stable diagnostic name, for example `startup-database-initialization`
 */
export function enterDeferredSealCriticalSection(name: string): () => void {
  if (typeof name !== 'string' || name.length === 0) {
    throw new TypeError('enterDeferredSealCriticalSection requires a section name')
  }
  const count = activeSections.get(name) ?? 0
  activeSections.set(name, count + 1)
  if (count === 0) activeSince.set(name, Date.now())
  let released = false
  return (): void => {
    if (released) return
    released = true
    const remaining = (activeSections.get(name) ?? 1) - 1
    if (remaining > 0) {
      activeSections.set(name, remaining)
      return
    }
    activeSections.delete(name)
    activeSince.delete(name)
  }
}

/**
 * Runs `work` inside a critical section. The section is released when `work` settles (success or
 * failure), so a failed startup step cannot keep the deferred seal blocked forever.
 */
export async function withDeferredSealCriticalSection<T>(
  name: string,
  work: () => Promise<T>
): Promise<T> {
  const release = enterDeferredSealCriticalSection(name)
  try {
    return await work()
  } finally {
    release()
  }
}

/** True while at least one critical section is registered. */
export function hasActiveDeferredSealCriticalSection(): boolean {
  return activeSections.size > 0
}

/** Diagnostic summary for logs: `name (123 ms), other (45 ms)`. */
export function describeActiveDeferredSealCriticalSections(now = Date.now()): string {
  return [...activeSections.entries()]
    .map(([name, count]) => {
      const since = activeSince.get(name) ?? now
      const suffix = count > 1 ? ` x${count}` : ''
      return `${name}${suffix} (${Math.max(0, now - since)} ms)`
    })
    .join(', ')
}
