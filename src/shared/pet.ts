/**
 * Desktop pet contract shared by the main process, the preload bridge and the pet renderer.
 *
 * The pet is a separate frameless, transparent window. The robot itself is a Three.js **model
 * package** imported by the user and loaded at runtime (procedural geometry: no sprite sheets or
 * image assets). No model package is bundled or loaded by default. Everything that crosses the
 * process boundary is declared here so the main process, preload bridge and pet renderer cannot
 * drift apart.
 */

import type { PetInteractionPreferences } from './pet-interactions'

export const PET_DEFAULT_SCALE = 0.43
export const PET_MIN_SCALE = 0.3
export const PET_MAX_SCALE = 1
export const PET_BASE_WINDOW_SIZE = 150

/** Clamp a user-selected pet scale to the supported range. */
export function normalizePetScale(value: unknown): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : PET_DEFAULT_SCALE
  return Math.min(PET_MAX_SCALE, Math.max(PET_MIN_SCALE, numeric))
}

/** The window grows with the model so the pet always fills its transparent frame. */
export function petWindowSizeForScale(scale: number): { width: number; height: number } {
  const size = Math.round((PET_BASE_WINDOW_SIZE * normalizePetScale(scale)) / PET_DEFAULT_SCALE)
  return { width: size, height: size }
}

/** Baseline window size at the default 43% scale. */
export const PET_WINDOW_SIZE = petWindowSizeForScale(PET_DEFAULT_SCALE)

/**
 * Duration of the pet's farewell animation when the app quits.
 *
 * The main process starts it at the beginning of the quit sequence and, after the bounded quit
 * teardown has finished, waits at most the remaining part of this budget (plus a few frames of
 * IPC/render latency slack) before closing windows. Keep it short: it is a goodbye, not a quit
 * delay.
 */
export const PET_EXIT_ANIMATION_MS = 600

/** IPC channels used by the pet window (all registered once in `src/main/pet`). */
export const PET_IPC = {
  show: 'pet-show',
  hide: 'pet-hide',
  toggle: 'pet-toggle',
  isVisible: 'pet-is-visible',
  getState: 'pet-get-state',
  dragStart: 'pet-drag-start',
  dragEnd: 'pet-drag-end',
  setIgnoreMouse: 'pet-set-ignore-mouse',
  moveToCorner: 'pet-move-to-corner',
  setScale: 'pet-set-scale',
  scaleChanged: 'pet-scale-changed',
  signal: 'pet-signal',
  intent: 'pet-intent',
  bubble: 'pet-bubble',
  state: 'pet-state',
  setInteractions: 'pet-set-interactions',
  resetPosition: 'pet-reset-position',
  openTarget: 'pet-open-target',
  modelsList: 'pet-models-list',
  modelImport: 'pet-model-import',
  modelSelect: 'pet-model-select',
  modelDelete: 'pet-model-delete',
  modelLoad: 'pet-model-load',
  openMenu: 'pet-open-menu',
  openMainWindow: 'pet-open-main-window',
  setAlwaysOnTop: 'pet-set-always-on-top',
  /** Renderer → main: clickable area measured from the rendered model (window-local CSS px). */
  setHitRegion: 'pet-set-hit-region',
  command: 'pet-command'
} as const

/**
 * Clickable area of the pet window, in window-local CSS pixels.
 *
 * The window is click-through outside this rectangle. It has to come from the renderer because the
 * visible shape belongs to the imported model package — the previous hardcoded robot outline does
 * not match other models (a user-imported round robot was only clickable in the old body ellipse).
 */
export interface PetHitRegion {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Whether a cursor position (window-local CSS px) is inside the clickable region.
 *
 * Null means "the renderer has not measured the model yet": the whole window is interactive then,
 * so a slow/failed measurement can never leave the pet permanently unclickable.
 */
export function isPointInPetRegion(
  region: PetHitRegion | null,
  x: number,
  y: number,
  windowSize: { width: number; height: number }
): boolean {
  if (!region) return x >= 0 && y >= 0 && x <= windowSize.width && y <= windowSize.height
  return (
    x >= region.x &&
    y >= region.y &&
    x <= region.x + region.width &&
    y <= region.y + region.height
  )
}

/** Every face the robot can make. */
export type PetExpression =
  | 'neutral'
  | 'happy'
  | 'laugh'
  | 'wink'
  | 'angry'
  | 'surprised'
  | 'love'
  | 'dizzy'
  | 'sleepy'
  | 'shy'
  | 'sad'
  | 'cry'
  | 'curious'
  | 'sparkle'

/** Body-wide animation (independent of the face). */
export type PetAction = 'jump' | 'spin' | 'bounce' | 'shake' | 'flare' | 'dash' | 'hug'

/** Command sent from the main process to the pet renderer (native menu and quit lifecycle). */
export type PetCommand =
  | { type: 'expression'; expression: PetExpression }
  | { type: 'action'; action: PetAction }
  | { type: 'showcase'; enabled: boolean }
  | { type: 'wake' }
  /** The app is quitting: play the short farewell animation and stay out of the quit path. */
  | { type: 'exit' }

/** One imported user model package (zip installed under the app's user-data directory). */
export interface PetModelSummary {
  id: string
  name: string
  /** Installed model.js size in bytes. */
  size: number
  createdAt: number
}

export interface PetModelsSnapshot {
  /** Active imported model package id; null when no model package is loaded. */
  activeId: string | null
  models: PetModelSummary[]
}

/** The loaded model package. */
export interface PetModelDescriptor {
  kind: 'package'
  id: string
  name: string
}

/** Data returned to the pet renderer on mount. */
export interface PetModelLoadResult {
  model: PetModelDescriptor
  /** Self-contained ES module source for the package's Three.js model. */
  code: string
}

/** Snapshot used by the renderer on first mount and by the native menu. */
export interface PetStateSnapshot {
  visible: boolean
  alwaysOnTop: boolean
  scale: number
  interactions: PetInteractionPreferences
  /** Active imported model id; null when no model package is loaded. */
  activeModelId: string | null
  bounds: { x: number; y: number; width: number; height: number }
}

/** Persisted desktop-pet preferences (stored under the `pet` key in settings.json). */
export interface PetSettings {
  /** Last known visibility; absent means "show on startup" (the feature's default). */
  visible?: boolean
  /** Whether the pet floats above other windows (default true). */
  alwaysOnTop?: boolean
  /** Last window position in DIP; absent means the bottom-right corner of the primary display. */
  x?: number
  y?: number
  /** Window size the saved position belongs to; old 360px positions are migrated to default. */
  size?: number
  /** Rendered model and window scale; default 0.43. */
  scale?: number
  /** Host-interaction preferences (sources, reminder mode, quiet hours, wake policy). */
  interactions?: Partial<PetInteractionPreferences>
  /** Undefined/null = no model package selected; otherwise an imported package id. */
  modelId?: string | null
}

/** Human-readable expression ids in display order (also drives the showcase cycle). */
export const PET_EXPRESSION_ORDER: readonly PetExpression[] = [
  'neutral',
  'happy',
  'laugh',
  'wink',
  'love',
  'sparkle',
  'shy',
  'curious',
  'surprised',
  'angry',
  'sad',
  'cry',
  'dizzy',
  'sleepy'
]

/** Actions available from the native menu; `hug` is the heart reaction used for clicks. */
export const PET_ACTION_ORDER: readonly PetAction[] = [
  'jump',
  'bounce',
  'spin',
  'flare',
  'hug',
  'shake',
  'dash'
]
