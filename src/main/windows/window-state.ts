/**
 * Main-window placement persistence: remember the last normal (non-maximized) bounds and whether
 * the window was maximized, then restore both on the next launch.
 *
 * The module is Electron-free so validation, off-screen recovery and the debounce/dedupe rules are
 * unit-testable in plain Node; `main-window.ts` supplies the Electron window and the settings
 * store.
 *
 * Notes for future edits:
 * - The persisted state lives in the top-level `windowState` key of `settings.json`. That key is
 *   machine-bound (display coordinates, monitor layout): it is deliberately absent from the
 *   renderer-facing settings snapshot (`ipc/settings.ts`) and from the portable-settings allow-list
 *   (`data-platform/adapters/local/appliers/settings.ts`).
 * - Bounds are captured with `getNormalBounds()` (not `getBounds()`): when the window is maximized,
 *   `getBounds()` returns the work-area rectangle, which would overwrite the normal size to restore
 *   when the user later un-maximizes.
 */

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

/** Persisted main-window state: normal bounds plus the maximized flag. */
export interface WindowState {
  bounds: WindowBounds
  isMaximized: boolean
}

/** Size constraints and fallback size of the main window. */
export interface WindowConstraints {
  minWidth: number
  minHeight: number
  defaultWidth: number
  defaultHeight: number
}

/** Geometry limits of the main window (single source for creation and restore validation). */
export const MAIN_WINDOW_CONSTRAINTS: Readonly<WindowConstraints> = Object.freeze({
  minWidth: 1200,
  minHeight: 800,
  defaultWidth: 1200,
  defaultHeight: 800
})

/** Top-level `settings.json` key holding the last main-window state. */
export const WINDOW_STATE_SETTING_KEY = 'windowState'

/** Debounce for resize/move events; maximize/unmaximize/close/hide flush immediately. */
export const WINDOW_STATE_SAVE_DEBOUNCE_MS = 400

/** Title-bar strip that must remain reachable on screen for a saved position to be kept. */
const TITLE_BAR_HEIGHT = 40
const MIN_VISIBLE_TITLE_BAR_WIDTH = 100
const MIN_VISIBLE_TITLE_BAR_HEIGHT = 20

export interface WindowPlacement {
  /**
   * Bounds to pass to the BrowserWindow constructor. `x`/`y` are omitted when no saved placement
   * exists, so Electron keeps its default centered placement on the first launch.
   */
  bounds: { x?: number; y?: number; width: number; height: number }
  /** Whether to maximize the window once it is ready to be shown. */
  isMaximized: boolean
}

export interface PlacementContext {
  /** Work areas of all connected displays (`screen.getAllDisplays().map((d) => d.workArea)`). */
  displays: readonly WindowBounds[]
  /** Work area of the primary display, used when `displays` is empty. */
  primaryDisplay: WindowBounds
  constraints: WindowConstraints
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function normalizeBounds(raw: unknown): WindowBounds | null {
  if (!isRecord(raw)) return null
  const { x, y, width, height } = raw
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height)
  ) {
    return null
  }
  const rounded = {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height)
  }
  if (rounded.width < 1 || rounded.height < 1) return null
  return rounded
}

/** Validates and normalizes the persisted state; returns null for missing or malformed data. */
export function normalizeWindowState(raw: unknown): WindowState | null {
  if (!isRecord(raw)) return null
  const bounds = normalizeBounds(raw.bounds)
  if (!bounds) return null
  return { bounds, isMaximized: raw.isMaximized === true }
}

/** Window methods needed to capture the geometry; structural so tests can use a plain fake. */
export interface CapturableWindow {
  isMaximized(): boolean
  isFullScreen(): boolean
  getNormalBounds(): WindowBounds
}

/** Snapshot the current geometry: rounded normal bounds plus the maximized flag. */
export function captureWindowState(win: CapturableWindow): WindowState {
  const bounds = win.getNormalBounds()
  return {
    bounds: {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height)
    },
    // A fullscreen window is not a maximized window: keep only the maximized flag so the next
    // launch restores the normal/maximized geometry instead of reopening fullscreen.
    isMaximized: win.isMaximized() && !win.isFullScreen()
  }
}

function intersectionArea(a: WindowBounds, b: WindowBounds): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

function distanceSquaredToRect(x: number, y: number, rect: WindowBounds): number {
  const dx = x < rect.x ? rect.x - x : x > rect.x + rect.width ? x - (rect.x + rect.width) : 0
  const dy = y < rect.y ? rect.y - y : y > rect.y + rect.height ? y - (rect.y + rect.height) : 0
  return dx * dx + dy * dy
}

/** Display a saved rectangle belongs to: largest overlap, else the display nearest its center. */
function pickTargetDisplay(saved: WindowBounds, displays: readonly WindowBounds[]): WindowBounds {
  let target = displays[0]
  let bestArea = intersectionArea(saved, target)
  for (let i = 1; i < displays.length; i++) {
    const area = intersectionArea(saved, displays[i])
    if (area > bestArea) {
      target = displays[i]
      bestArea = area
    }
  }
  if (bestArea > 0) return target

  // No overlap (unplugged monitor or window pushed completely off-screen): use the nearest display
  const centerX = saved.x + saved.width / 2
  const centerY = saved.y + saved.height / 2
  let bestDistance = distanceSquaredToRect(centerX, centerY, target)
  for (let i = 1; i < displays.length; i++) {
    const distance = distanceSquaredToRect(centerX, centerY, displays[i])
    if (distance < bestDistance) {
      target = displays[i]
      bestDistance = distance
    }
  }
  return target
}

function clampSize(value: number, minimum: number, available: number): number {
  const upper = Math.max(minimum, Math.round(available))
  return Math.min(Math.max(Math.round(value), minimum), upper)
}

/** True when enough of the title-bar strip is on the display to drag/control the window. */
function isTitleBarReachable(rect: WindowBounds, workArea: WindowBounds): boolean {
  const stripHeight = Math.min(rect.height, TITLE_BAR_HEIGHT)
  const overlapWidth =
    Math.min(rect.x + rect.width, workArea.x + workArea.width) - Math.max(rect.x, workArea.x)
  const overlapHeight =
    Math.min(rect.y + stripHeight, workArea.y + workArea.height) - Math.max(rect.y, workArea.y)
  return (
    overlapWidth >= Math.min(MIN_VISIBLE_TITLE_BAR_WIDTH, rect.width) &&
    overlapHeight >= Math.min(MIN_VISIBLE_TITLE_BAR_HEIGHT, stripHeight)
  )
}

/** Resolve the BrowserWindow placement for this launch. */
export function resolveMainWindowPlacement(
  saved: WindowState | null,
  context: PlacementContext
): WindowPlacement {
  const { constraints } = context
  if (!saved) {
    return {
      bounds: { width: constraints.defaultWidth, height: constraints.defaultHeight },
      isMaximized: false
    }
  }

  const displays = context.displays.length > 0 ? context.displays : [context.primaryDisplay]
  const target = pickTargetDisplay(saved.bounds, displays)
  // Clamp the restored size to the target display's work area while honoring the minimum size.
  // On a smaller/unplugged display this keeps the whole window usable; on the original display the
  // normal bounds already fit, so the saved size is restored unchanged.
  const width = clampSize(saved.bounds.width, constraints.minWidth, target.width)
  const height = clampSize(saved.bounds.height, constraints.minHeight, target.height)
  const rect = { x: saved.bounds.x, y: saved.bounds.y, width, height }
  if (isTitleBarReachable(rect, target)) {
    return { bounds: rect, isMaximized: saved.isMaximized }
  }

  // Saved position is off-screen or its title bar is unreachable (unplugged monitor, lowered
  // resolution): center the window on the target display instead of reopening it where the user
  // cannot grab it.
  return {
    bounds: {
      x: Math.round(target.x + Math.max(0, (target.width - width) / 2)),
      y: Math.round(target.y + Math.max(0, (target.height - height) / 2)),
      width,
      height
    },
    isMaximized: saved.isMaximized
  }
}

export interface WindowStatePersistenceOptions {
  /** Capture the live window geometry (called when a save actually runs). */
  capture: () => WindowState
  /** Durably persist a changed state. */
  persist: (state: WindowState) => void
  /** State already on disk (skips a redundant write when the restored state is unchanged). */
  initial?: WindowState | null
  /** Defaults to `WINDOW_STATE_SAVE_DEBOUNCE_MS`. */
  debounceMs?: number
  /** Reports capture/persist failures without breaking the window event handlers. */
  onError?: (error: unknown) => void
}

export interface WindowStatePersistence {
  /** Capture after the debounce window (coalesces resize/move bursts). */
  scheduleSave: () => void
  /** Capture and write immediately (maximize/unmaximize/close/hide). */
  saveNow: () => void
  /** Cancel pending work and ignore later calls (window closed). */
  dispose: () => void
}

function stateKey(state: WindowState): string {
  const { x, y, width, height } = state.bounds
  return `${x},${y},${width},${height},${state.isMaximized ? 1 : 0}`
}

/** Debounced, deduplicated persistence controller for one window's geometry. */
export function createWindowStatePersistence(
  options: WindowStatePersistenceOptions
): WindowStatePersistence {
  const debounceMs = options.debounceMs ?? WINDOW_STATE_SAVE_DEBOUNCE_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let lastPersistedKey = options.initial ? stateKey(options.initial) : null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const saveNow = (): void => {
    if (disposed) return
    clearTimer()
    let state: WindowState
    try {
      state = options.capture()
    } catch (error) {
      options.onError?.(error)
      return
    }
    const key = stateKey(state)
    if (key === lastPersistedKey) return
    try {
      options.persist(state)
      lastPersistedKey = key
    } catch (error) {
      options.onError?.(error)
    }
  }

  const scheduleSave = (): void => {
    if (disposed) return
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      saveNow()
    }, debounceMs)
  }

  return {
    scheduleSave,
    saveNow,
    dispose() {
      disposed = true
      clearTimer()
    }
  }
}
