/**
 * Small deadline helper for the turn close-out.
 *
 * Why: after the stream ends (normal / stop / error) the turn still persists the answer, the usage
 * row and the task-list close-out. Those awaits used to be unbounded: one slow database write or an
 * encrypted-snapshot queue left the turn "active" forever — the UI stayed on "generating", every
 * new message was queued and quitting could not save anything (same class as the 2026-12-13
 * incident, just on the persistence side).
 *
 * The deadline never cancels the underlying write: the promise keeps running (a late row is better
 * than a lost one), the caller only stops *waiting* and continues its close-out.
 */
export async function withDeadline<T>(
  work: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T | Promise<T>
): Promise<T> {
  if (!(timeoutMs > 0)) return await work
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => {
          void Promise.resolve(onTimeout()).then(resolve)
        }, timeoutMs)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
