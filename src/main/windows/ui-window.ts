/**
 * Selecting the window that owns the app UI.
 *
 * Why this needs a helper: `BrowserWindow.getAllWindows()` returns the **newest** window first
 * (verified on Electron 44: creating windows 1, 2, 3 yields `[3, 2, 1]`). Since 0.3.1 the app
 * opens auxiliary windows of its own — the desktop pet and its bubble — so "the first live
 * window" is no longer the main window. The harness resolved its turn sender that way, which sent
 * every stream chunk and done event to the pet renderer (no harness listeners): the chat stayed at
 * "generating…" for the whole turn and only filled in from the database once the turn ended, so the
 * answer appeared in one piece (production report 2026-12-07). The same trap applies to window
 * focus and dialog parenting.
 *
 * Rule: prefer the window created by `createMainWindow` (`getMainWindow()`); fall back to any live
 * window only when it is gone (headless/scheduled paths, or during a window rebuild).
 */

/** Minimal shape of an Electron BrowserWindow that matters here (keeps the rule unit-testable) */
export interface LiveWindowLike {
  isDestroyed(): boolean
}

/** Pick the window that runs the app UI, or null when no live window exists. */
export function pickUiWindow<W extends LiveWindowLike>(
  mainWindow: W | null | undefined,
  allWindows: readonly W[]
): W | null {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  return allWindows.find((w) => !w.isDestroyed()) ?? null
}
