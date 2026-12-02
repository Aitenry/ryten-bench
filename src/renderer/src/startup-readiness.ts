/**
 * Renderer-side startup readiness, consumed by `StartupSplash`.
 *
 * The splash used to fade out as soon as the main process reported `init-complete`, which could be
 * before the renderer had rendered its first route and restored the selected session — the user saw
 * the UI jump right after the splash disappeared. Two independent markers now gate the reveal:
 *
 * - `markStartupShellReady()`: emitted by the shell after its first painted frame (routes/menus
 *   mounted);
 * - `markStartupContentReady()`: emitted after the sidebar restored the remembered mode /
 *   workspace / session and that selection has painted.
 *
 * `whenStartupReady()` resolves once both markers are in. The splash also has a bounded fallback
 * timeout, so a missing marker can never keep the loading screen up forever.
 */

let shellReady = false
let contentReady = false
let resolveReady: (() => void) | null = null

const ready = new Promise<void>((resolve) => {
  resolveReady = resolve
})

function settleIfReady(): void {
  if (!shellReady || !contentReady) return
  resolveReady?.()
  resolveReady = null
}

/** The shell (title bar / sidebar / router) has painted its first frame. */
export function markStartupShellReady(): void {
  if (shellReady) return
  shellReady = true
  settleIfReady()
}

/** The remembered route and the selected workspace/session have been restored and painted. */
export function markStartupContentReady(): void {
  if (contentReady) return
  contentReady = true
  settleIfReady()
}

/** Resolves once both startup markers have been emitted. */
export function whenStartupReady(): Promise<void> {
  if (shellReady && contentReady) return Promise.resolve()
  return ready
}

/** Resolves after the next two animation frames, i.e. once a render has actually painted. */
export function nextPaint(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame !== 'function') {
      resolve()
      return
    }
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  })
}
