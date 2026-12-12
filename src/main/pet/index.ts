import {
  BrowserWindow,
  ipcMain,
  Menu,
  screen,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions
} from 'electron'
import { join } from 'path'
import logger from 'electron-log'
import { is } from '@electron-toolkit/utils'
import { settingsStore } from '../context'
import { safeSend } from '../safe-send'
import { registerQuitAnimation } from '../lifecycle'
import { getMainWindow } from '../windows/window-manager'
import { mainMessages } from '../i18n'
import {
  PET_ACTION_ORDER,
  PET_DEFAULT_SCALE,
  PET_EXIT_ANIMATION_MS,
  PET_EXPRESSION_ORDER,
  PET_IPC,
  isPointInPetRegion,
  normalizePetScale,
  petWindowSizeForScale,
  type PetAction,
  type PetCommand,
  type PetExpression,
  type PetHitRegion,
  type PetModelLoadResult,
  type PetModelsSnapshot,
  type PetSettings,
  type PetStateSnapshot
} from '../../shared/pet'
import {
  resolvePetInteractionPreferences,
  type PetInteractionPreferences
} from '../../shared/pet-interactions'
import {
  deletePetModel,
  importPetModel,
  listPetModels,
  readPetModel,
  resolvePetModel
} from './models'

/**
 * Desktop pet window.
 *
 * The pet model is a user-imported Three.js package, so this module only owns the OS-facing
 * behaviour:
 * - a frameless, transparent, always-on-top window that never appears in the taskbar;
 * - drag movement driven by the main process (the renderer starts/stops it and the cursor is
 *   polled here, which keeps dragging accurate on mixed-DPI setups);
 * - click-through on the transparent area around the robot (`setIgnoreMouseEvents`), so the pet
 *   does not block clicks on the desktop;
 * - a native context menu that can trigger any expression/action;
 * - persisted position and visibility in `settings.json` under the `pet` key.
 *
 * A single window is reused for the whole app session; hiding keeps it alive so reopening is
 * instant and its renderer state (expression, mood) survives.
 */

let petWindow: BrowserWindow | null = null
let petIpcRegistered = false

/** Whether the pet menu's expression showcase is currently cycling. */
let showcaseEnabled = false

/** Native menu check state for "always on top" (mirrors the persisted setting). */
let alwaysOnTopEnabled = true

/** Start time of the quit farewell animation; 0 when none has been requested. */
let farewellStartedAt = 0

/** Slack for IPC/render latency so the quit does not clip the animation's last frame. */
const FAREWELL_GRACE_MS = 60

/* ---------------- Settings ---------------- */

export function readPetSettings(): PetSettings {
  const raw = settingsStore.get('pet') as PetSettings | undefined
  return raw && typeof raw === 'object' ? raw : {}
}

function patchPetSettings(patch: Partial<PetSettings>): void {
  settingsStore.set('pet', { ...readPetSettings(), ...patch })
}

/** Current model scale / tight window size; persisted as `pet.scale`. */
let petScale = PET_DEFAULT_SCALE
let petWindowSize = petWindowSizeForScale(petScale)

function defaultPetPosition(): { x: number; y: number } {
  const { workArea } = screen.getPrimaryDisplay()
  const margin = 24
  return {
    x: Math.round(workArea.x + workArea.width - petWindowSize.width - margin),
    y: Math.round(workArea.y + workArea.height - petWindowSize.height - margin)
  }
}

/** Keep a couple of pixels between the pet and the screen edge; flush windows jitter on Windows. */
const EDGE_GAP = 2

/**
 * Pull the pet back into a work area when the display layout changes.
 *
 * The pet has no taskbar entry and is click-through outside its silhouette, so a window left on a
 * monitor that was just unplugged (or outside a lowered resolution) cannot be reached at all. The
 * startup path already validates the saved position; this covers changes while the app is running.
 */
function clampPetToDisplays(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const [x, y] = petWindow.getPosition()
  const clamped = clampPetPosition(x, y)
  if (clamped.x === x && clamped.y === y) return
  petWindow.setPosition(clamped.x, clamped.y)
  patchPetSettings({ x: clamped.x, y: clamped.y, size: petWindowSize.width })
}

/** Keep the whole window inside the work area of the display nearest to it. */
function clampPetPosition(x: number, y: number): { x: number; y: number } {
  const cx = Math.round(x + petWindowSize.width / 2)
  const cy = Math.round(y + petWindowSize.height / 2)
  const { workArea } = screen.getDisplayNearestPoint({ x: cx, y: cy })
  return {
    x: Math.round(
      Math.min(
        Math.max(x, workArea.x),
        workArea.x + workArea.width - petWindowSize.width - EDGE_GAP
      )
    ),
    y: Math.round(
      Math.min(
        Math.max(y, workArea.y),
        workArea.y + workArea.height - petWindowSize.height - EDGE_GAP
      )
    )
  }
}

/** Initial position: the saved one when it is still on a display, bottom-right otherwise. */
function resolveInitialPosition(): { x: number; y: number } {
  const settings = readPetSettings()
  // Positions saved for a previous (larger 360px) window are not reusable; fall back to the
  // default bottom-right corner instead of leaving the pet in a stale spot.
  if (
    settings.size === petWindowSize.width &&
    typeof settings.x === 'number' &&
    typeof settings.y === 'number'
  ) {
    const candidate = { x: Math.round(settings.x), y: Math.round(settings.y) }
    // A saved position far outside every work area (unplugged monitor) would make the pet
    // unreachable: check that the window center lands on a known display.
    const center = {
      x: candidate.x + petWindowSize.width / 2,
      y: candidate.y + petWindowSize.height / 2
    }
    const onScreen = screen.getAllDisplays().some((display) => {
      const area = display.workArea
      return (
        center.x >= area.x &&
        center.x <= area.x + area.width &&
        center.y >= area.y &&
        center.y <= area.y + area.height
      )
    })
    if (onScreen) return clampPetPosition(candidate.x, candidate.y)
  }
  return defaultPetPosition()
}

/* ---------------- Drag ---------------- */

let dragTimer: NodeJS.Timeout | null = null
let dragOffset = { x: 0, y: 0 }
let dragStartedAt = 0
const DRAG_POLL_MS = 16
const DRAG_MAX_MS = 60_000

/** Slide-to-corner animation used when the pet decides to sleep. */
let cornerTimer: NodeJS.Timeout | null = null
let cornerResolve: (() => void) | null = null
const CORNER_MARGIN = 24
const CORNER_DURATION_MS = 900

function stopCornerMove(): void {
  if (cornerTimer) {
    clearInterval(cornerTimer)
    cornerTimer = null
  }
  if (cornerResolve) {
    cornerResolve()
    cornerResolve = null
  }
}

function movePetToCorner(): Promise<void> {
  if (!petWindow || petWindow.isDestroyed()) return Promise.resolve()
  stopCornerMove()
  const [startX, startY] = petWindow.getPosition()
  const center = {
    x: startX + petWindowSize.width / 2,
    y: startY + petWindowSize.height / 2
  }
  const { workArea } = screen.getDisplayNearestPoint(center)
  const targetX = Math.round(workArea.x + workArea.width - petWindowSize.width - CORNER_MARGIN)
  const targetY = Math.round(workArea.y + workArea.height - petWindowSize.height - CORNER_MARGIN)
  if (Math.abs(startX - targetX) <= 2 && Math.abs(startY - targetY) <= 2) {
    // Already resting in the corner: leave the window completely untouched.
    patchPetSettings({ x: targetX, y: targetY, size: petWindowSize.width })
    return Promise.resolve()
  }
  const startedAt = Date.now()

  return new Promise((resolve) => {
    cornerResolve = resolve
    cornerTimer = setInterval(() => {
      if (!petWindow || petWindow.isDestroyed()) {
        stopCornerMove()
        return
      }
      const t = Math.min(1, (Date.now() - startedAt) / CORNER_DURATION_MS)
      const ease = 1 - Math.pow(1 - t, 3)
      petWindow.setBounds({
        x: Math.round(startX + (targetX - startX) * ease),
        y: Math.round(startY + (targetY - startY) * ease),
        width: petWindowSize.width,
        height: petWindowSize.height
      })
      if (t >= 1) {
        petWindow.setBounds({
          x: targetX,
          y: targetY,
          width: petWindowSize.width,
          height: petWindowSize.height
        })
        patchPetSettings({ x: targetX, y: targetY, size: petWindowSize.width })
        stopCornerMove()
      }
    }, 16)
  })
}

function stopDragPolling(): void {
  if (dragTimer) {
    clearInterval(dragTimer)
    dragTimer = null
  }
}

function pollDrag(): void {
  if (!petWindow || petWindow.isDestroyed()) {
    stopDragPolling()
    return
  }
  // Safety net: if the renderer never reports the pointer release (crash / lost capture), never
  // leave the window glued to the cursor forever.
  if (Date.now() - dragStartedAt > DRAG_MAX_MS) {
    stopDragPolling()
    return
  }
  const cursor = screen.getCursorScreenPoint()
  const next = clampPetPosition(cursor.x - dragOffset.x, cursor.y - dragOffset.y)
  // Move and size in one call: alternating setPosition with a separate size guard is what
  // caused the window to stutter against the right screen edge.
  petWindow.setBounds({
    x: next.x,
    y: next.y,
    width: petWindowSize.width,
    height: petWindowSize.height
  })
}

function startDrag(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  stopCornerMove()
  stopDragPolling()
  const cursor = screen.getCursorScreenPoint()
  const [x, y] = petWindow.getPosition()
  dragOffset = { x: cursor.x - x, y: cursor.y - y }
  dragStartedAt = Date.now()
  dragTimer = setInterval(pollDrag, DRAG_POLL_MS)
}

function endDrag(): void {
  stopDragPolling()
  if (!petWindow || petWindow.isDestroyed()) return
  // Move gestures must never resize the pet; restore the tight window first.
  petWindow.setSize(petWindowSize.width, petWindowSize.height)
  const [x, y] = petWindow.getPosition()
  const clamped = clampPetPosition(x, y)
  if (clamped.x !== x || clamped.y !== y) petWindow.setPosition(clamped.x, clamped.y)
  patchPetSettings({ x: clamped.x, y: clamped.y, size: petWindowSize.width })
}

/* ---------------- Click-through hit region ---------------- */

/**
 * The window is click-through outside the model silhouette.
 *
 * Electron can forward mouse moves to an ignoring window (`setIgnoreMouseEvents(true, { forward:
 * true })`) so the renderer can turn click-through off on hover. That path delivered **no events at
 * all** on the production machine (measured 2026-12-07: a real cursor moving across the pet page
 * produced 0 mousemove/pointermove calls), so the window stayed click-through forever and the pet
 * could not be hovered, clicked, dragged or right-clicked.
 *
 * Instead the main process polls the real cursor (the same source the drag loop already uses) and
 * toggles click-through against the region the renderer measured from the model it rendered. The
 * region arrives asynchronously; until it does, the whole window is interactive, so a slow or
 * failed measurement can never leave the pet unreachable.
 */
const CURSOR_HIT_POLL_MS = 40
let cursorHitTimer: NodeJS.Timeout | null = null
let hitRegion: PetHitRegion | null = null
let ignoringMouse = true

/** Apply click-through only when it changes (each call reaches the OS). */
function applyIgnoreMouse(ignore: boolean): void {
  if (!petWindow || petWindow.isDestroyed()) return
  if (ignore === ignoringMouse) return
  ignoringMouse = ignore
  petWindow.setIgnoreMouseEvents(ignore, { forward: true })
}

/** One poll tick: interactive while the cursor is inside the measured silhouette. */
function updateCursorHit(): void {
  const win = petWindow
  if (!win || win.isDestroyed() || !win.isVisible()) return
  // A drag must never be interrupted by the transparent edge: stay interactive until it ends.
  if (dragTimer) {
    applyIgnoreMouse(false)
    return
  }
  const cursor = screen.getCursorScreenPoint()
  const bounds = win.getBounds()
  const inside = isPointInPetRegion(hitRegion, cursor.x - bounds.x, cursor.y - bounds.y, {
    width: bounds.width,
    height: bounds.height
  })
  applyIgnoreMouse(!inside)
}

function startCursorHitPolling(): void {
  if (cursorHitTimer) return
  cursorHitTimer = setInterval(updateCursorHit, CURSOR_HIT_POLL_MS)
  cursorHitTimer.unref?.()
  updateCursorHit()
}

function stopCursorHitPolling(): void {
  if (cursorHitTimer) {
    clearInterval(cursorHitTimer)
    cursorHitTimer = null
  }
}

/** Sanitize a region reported by the pet renderer (window-local CSS px). */
function normalizeHitRegion(value: unknown): PetHitRegion | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const source = value as Record<string, unknown>
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((key) => source[key])
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null
  }
  const maxWidth = petWindowSize.width
  const maxHeight = petWindowSize.height
  const left = Math.max(0, Math.min(x, maxWidth))
  const top = Math.max(0, Math.min(y, maxHeight))
  return {
    x: left,
    y: top,
    width: Math.min(width, maxWidth - left),
    height: Math.min(height, maxHeight - top)
  }
}

/* ---------------- Window lifecycle ---------------- */

/** Merge a partial interaction-preferences patch and persist the validated result. */
function applyPetInteractions(value: unknown): PetInteractionPreferences {
  const raw =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  const current = readPetSettings().interactions ?? {}
  const rawQuiet =
    raw.quietHours && typeof raw.quietHours === 'object' && !Array.isArray(raw.quietHours)
      ? (raw.quietHours as Record<string, unknown>)
      : {}
  const currentQuiet =
    current.quietHours && typeof current.quietHours === 'object'
      ? (current.quietHours as unknown as Record<string, unknown>)
      : {}
  const resolved = resolvePetInteractionPreferences({
    ...current,
    ...raw,
    quietHours: { ...currentQuiet, ...rawQuiet }
  })
  patchPetSettings({ interactions: resolved })
  return resolved
}

/** Restore the default bottom-right position (used by the settings reset action). */
function resetPetPosition(): void {
  const position = defaultPetPosition()
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.setBounds({
      x: position.x,
      y: position.y,
      width: petWindowSize.width,
      height: petWindowSize.height
    })
  }
  patchPetSettings({
    x: position.x,
    y: position.y,
    size: petWindowSize.width
  })
}

/** Persist and apply a new pet scale. Resizes the window around its current center. */
function applyPetScale(value: unknown): number {
  const next = normalizePetScale(value)
  const nextSize = petWindowSizeForScale(next)

  if (!petWindow || petWindow.isDestroyed()) {
    petScale = next
    petWindowSize = nextSize
    patchPetSettings({ scale: next })
    return next
  }

  const old = petWindow.getBounds()
  const centerX = old.x + old.width / 2
  const centerY = old.y + old.height / 2
  petScale = next
  petWindowSize = nextSize
  const position = clampPetPosition(centerX - nextSize.width / 2, centerY - nextSize.height / 2)
  petWindow.setBounds({
    x: position.x,
    y: position.y,
    width: nextSize.width,
    height: nextSize.height
  })
  patchPetSettings({
    scale: next,
    size: nextSize.width,
    x: position.x,
    y: position.y
  })
  safeSend(petWindow.webContents, PET_IPC.scaleChanged, next)
  return next
}

function isPetSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return Boolean(petWindow && !petWindow.isDestroyed() && event.sender === petWindow.webContents)
}

function showMainWindowFromPet(): void {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

function sendPetCommand(command: PetCommand): void {
  if (!petWindow || petWindow.isDestroyed()) return
  safeSend(petWindow.webContents, PET_IPC.command, command)
}

function setPetAlwaysOnTop(value: boolean): void {
  alwaysOnTopEnabled = value
  patchPetSettings({ alwaysOnTop: value })
  if (petWindow && !petWindow.isDestroyed()) petWindow.setAlwaysOnTop(value)
}

/* ---------------- Native context menu ---------------- */

function buildExpressionSubmenu(): MenuItemConstructorOptions[] {
  const m = mainMessages()
  return PET_EXPRESSION_ORDER.map((expression: PetExpression) => ({
    label: m.pet.expression[expression],
    click: () => sendPetCommand({ type: 'expression', expression })
  }))
}

function buildActionSubmenu(): MenuItemConstructorOptions[] {
  const m = mainMessages()
  return PET_ACTION_ORDER.map((action: PetAction) => ({
    label: m.pet.action[action],
    click: () => sendPetCommand({ type: 'action', action })
  }))
}

function openPetMenu(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const m = mainMessages()
  // The menu is anchored to the window: make sure it is interactive while it is open (the cursor
  // poll restores click-through as soon as the pointer leaves the model).
  applyIgnoreMouse(false)
  const template: MenuItemConstructorOptions[] = [
    { label: m.pet.play, click: () => sendPetCommand({ type: 'action', action: randomAction() }) },
    { label: m.pet.expressions, submenu: buildExpressionSubmenu() },
    { label: m.pet.actions, submenu: buildActionSubmenu() },
    { type: 'separator' },
    {
      label: m.pet.showcase,
      type: 'checkbox',
      checked: showcaseEnabled,
      click: (item) => {
        showcaseEnabled = item.checked
        sendPetCommand({ type: 'showcase', enabled: showcaseEnabled })
      }
    },
    {
      label: m.pet.alwaysOnTop,
      type: 'checkbox',
      checked: alwaysOnTopEnabled,
      click: (item) => setPetAlwaysOnTop(item.checked)
    },
    { type: 'separator' },
    { label: m.pet.openApp, click: () => showMainWindowFromPet() },
    { label: m.pet.hide, click: () => hidePet() }
  ]
  Menu.buildFromTemplate(template).popup({ window: petWindow })
}

function randomAction(): PetAction {
  return PET_ACTION_ORDER[Math.floor(Math.random() * PET_ACTION_ORDER.length)]
}

/* ---------------- Public API ---------------- */

function loadPetPage(win: BrowserWindow): void {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/resource/pet.html`).catch((err) => {
      logger.error('[Pet] Failed to load pet page:', err)
    })
  } else {
    win.loadFile(join(__dirname, '../renderer/resource/pet.html')).catch((err) => {
      logger.error('[Pet] Failed to load pet page:', err)
    })
  }
}

export function createPetWindow(): BrowserWindow | null {
  if (petWindow && !petWindow.isDestroyed()) return petWindow

  const settings = readPetSettings()
  petScale = normalizePetScale(settings.scale)
  petWindowSize = petWindowSizeForScale(petScale)
  const position = resolveInitialPosition()
  alwaysOnTopEnabled = settings.alwaysOnTop ?? true

  const win = new BrowserWindow({
    width: petWindowSize.width,
    height: petWindowSize.height,
    x: position.x,
    y: position.y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    thickFrame: false,
    skipTaskbar: true,
    alwaysOnTop: alwaysOnTopEnabled,
    hasShadow: false,
    // A desktop pet must never steal keyboard focus from the app the user is typing in.
    focusable: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
      // Keep Chromium's default background throttling. An unfocused but visible window is not
      // "background"; a hidden/minimized/occluded one is. Disabling it here kept the render loop
      // running at full rate after the tray hid the pet.
    }
  })
  petWindow = win

  // Hard-lock the OS window to the tiny pet size. This also blocks Windows
  // Aero Snap / DPI resize gestures from growing the pet while it is dragged.
  win.setResizable(false)

  // The pet starts click-through; the renderer flips this off while the cursor is over the robot.
  win.setIgnoreMouseEvents(true, { forward: true })

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.showInactive()
    // Click-through is driven by the cursor poll from here on (see "Click-through hit region");
    // `forward: true` above stays as a best-effort hover path for platforms where it still works.
    startCursorHitPolling()
  })

  win.webContents.on('render-process-gone', (_event, details) => {
    logger.warn(`[Pet] Renderer exited reason=${details.reason} exitCode=${details.exitCode}`)
    stopDragPolling()
    // The reloaded page has not measured its model yet: use the whole window until it reports a
    // region again, otherwise the pet would stay click-through after a crash.
    hitRegion = null
    // Recover a dead renderer in place: a frozen transparent window would otherwise stay on the
    // desktop until the app restarts.
    if (details.reason !== 'clean-exit' && details.reason !== 'killed') {
      setTimeout(() => {
        if (petWindow === win && !win.isDestroyed()) win.webContents.reload()
      }, 600)
    }
  })

  win.on('closed', () => {
    stopDragPolling()
    stopCornerMove()
    stopCursorHitPolling()
    hitRegion = null
    ignoringMouse = true
    farewellStartedAt = 0
    if (petWindow === win) petWindow = null
    showcaseEnabled = false
  })

  // A frameless transparent window can still pick up an Aero-snap resize while
  // dragged on Windows. Keep it pinned to the tight pet size.
  let fixingPetSize = false
  const keepTightSize = (): void => {
    if (fixingPetSize || dragTimer || !petWindow || petWindow.isDestroyed()) return
    const [width, height] = petWindow.getSize()
    if (width === petWindowSize.width && height === petWindowSize.height) return
    fixingPetSize = true
    petWindow.setSize(petWindowSize.width, petWindowSize.height)
    fixingPetSize = false
  }
  win.on('resize', keepTightSize)
  win.on('maximize', () => {
    if (petWindow && !petWindow.isDestroyed()) petWindow.unmaximize()
    keepTightSize()
  })

  // Resize events are not emitted for every Windows snap/DPI interaction, so a
  // low-frequency guard also re-pins the window while and after dragging.
  const petSizeGuard = setInterval(() => {
    // The drag loop already applies position and size together; touching the
    // window size here mid-drag makes it stutter at display edges.
    if (dragTimer || !petWindow || petWindow.isDestroyed()) return
    // A hidden window cannot be Aero-snapped or resized; skip the native calls while hidden.
    if (!petWindow.isVisible()) return
    if (petWindow.isMaximized()) petWindow.unmaximize()
    const [width, height] = petWindow.getSize()
    if (width !== petWindowSize.width || height !== petWindowSize.height) {
      petWindow.setSize(petWindowSize.width, petWindowSize.height)
    }
  }, 100)
  win.on('closed', () => clearInterval(petSizeGuard))

  loadPetPage(win)
  logger.info('[Pet] Desktop pet window created')
  return win
}

export function isPetVisible(): boolean {
  return Boolean(petWindow && !petWindow.isDestroyed() && petWindow.isVisible())
}

/** Owner accessor for sibling modules (bubble window, interaction hub). */
export function getPetWindow(): BrowserWindow | null {
  return petWindow && !petWindow.isDestroyed() ? petWindow : null
}

export function showPet(): void {
  const win = createPetWindow()
  if (!win || win.isDestroyed()) return
  patchPetSettings({ visible: true })
  win.showInactive()
  // `ready-to-show` starts the poll on the first show; a later tray toggle has to restart it.
  startCursorHitPolling()
}

export function hidePet(): void {
  patchPetSettings({ visible: false })
  if (!petWindow || petWindow.isDestroyed()) return
  stopDragPolling()
  stopCornerMove()
  // Do not wake the process for a cursor that cannot hit a hidden window.
  stopCursorHitPolling()
  petWindow.hide()
}

export function togglePet(): void {
  if (isPetVisible()) hidePet()
  else showPet()
}

/* ---------------- Quit farewell ---------------- */

/**
 * Start the short farewell animation at the beginning of a quit.
 *
 * This only sends an IPC command and makes the departing window click-through; it never waits for
 * the renderer, so it cannot get in front of the quit teardown.
 */
function startPetFarewellAnimation(): void {
  if (farewellStartedAt !== 0) return
  if (!petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return
  if (petWindow.webContents.isDestroyed()) return
  farewellStartedAt = Date.now()
  applyIgnoreMouse(true)
  sendPetCommand({ type: 'exit' })
}

/**
 * Wait for the remainder of the farewell animation.
 *
 * The lifecycle calls this only after the bounded teardown has finished. If the teardown already
 * outlived the animation this resolves immediately, so the normal quit path pays no extra delay.
 */
async function settlePetFarewellAnimation(): Promise<void> {
  if (farewellStartedAt === 0) return
  const remaining = PET_EXIT_ANIMATION_MS + FAREWELL_GRACE_MS - (Date.now() - farewellStartedAt)
  farewellStartedAt = 0
  if (remaining <= 0) return
  await new Promise<void>((resolve) => {
    setTimeout(resolve, remaining)
  })
}

/** Reload the pet renderer so a newly selected model is mounted from scratch. */
function reloadPetPage(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  petWindow.webContents.reload()
}

async function petModelsSnapshot(): Promise<PetModelsSnapshot> {
  const models = await listPetModels()
  const settings = readPetSettings()
  const activeId =
    typeof settings.modelId === 'string' && models.some((model) => model.id === settings.modelId)
      ? settings.modelId
      : null
  return { activeId, models }
}

async function selectPetModel(id: unknown): Promise<PetModelsSnapshot> {
  const models = await listPetModels()
  if (id === null || id === undefined) {
    patchPetSettings({ modelId: null })
    reloadPetPage()
    return { activeId: null, models }
  }
  if (typeof id !== 'string' || !models.some((model) => model.id === id)) {
    throw new Error('Unknown pet model')
  }
  patchPetSettings({ modelId: id })
  reloadPetPage()
  return { activeId: id, models }
}

async function importAndSelectPetModel(): Promise<PetModelsSnapshot | null> {
  const imported = await importPetModel(getMainWindow())
  if (!imported) return null
  return selectPetModel(imported.id)
}

async function removePetModel(id: unknown): Promise<PetModelsSnapshot> {
  if (typeof id !== 'string') throw new Error('Invalid pet model id')
  await deletePetModel(id)
  if (readPetSettings().modelId === id) {
    patchPetSettings({ modelId: null })
    reloadPetPage()
  }
  return petModelsSnapshot()
}

/** Payload for the pet renderer: the active package descriptor plus its ES module source. */
async function loadActivePetModel(): Promise<PetModelLoadResult | null> {
  const descriptor = await resolvePetModel(readPetSettings())
  if (!descriptor) {
    logger.warn('[Pet] No desktop-pet model package is available')
    return null
  }
  return { model: descriptor, code: await readPetModel(descriptor) }
}

/** Auto-show on launch: the feature defaults to on, and an explicit hide is remembered. */
export function restorePetOnStartup(): void {
  if (readPetSettings().visible === false) return
  showPet()
}

/** Register every pet IPC channel exactly once (called before the main window is created). */
export function initPet(): void {
  if (petIpcRegistered) return
  petIpcRegistered = true

  // Display layout changes (monitor unplugged, resolution lowered) must never leave the pet
  // outside every work area: it is click-through and has no taskbar entry, so it cannot be rescued
  // by the user otherwise.
  screen.on('display-added', clampPetToDisplays)
  screen.on('display-removed', clampPetToDisplays)
  screen.on('display-metrics-changed', clampPetToDisplays)

  // The lifecycle runs the animation alongside the bounded teardown; it never owns the quit path.
  registerQuitAnimation({
    start: startPetFarewellAnimation,
    settle: settlePetFarewellAnimation
  })

  ipcMain.on(PET_IPC.show, () => showPet())
  ipcMain.on(PET_IPC.hide, () => hidePet())
  ipcMain.on(PET_IPC.toggle, () => togglePet())
  ipcMain.on(PET_IPC.openMainWindow, () => showMainWindowFromPet())
  ipcMain.on(PET_IPC.openMenu, () => openPetMenu())

  ipcMain.handle(PET_IPC.isVisible, () => isPetVisible())
  ipcMain.handle(PET_IPC.getState, (event): PetStateSnapshot => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const bounds = win && !win.isDestroyed() ? win.getBounds() : { x: 0, y: 0, ...petWindowSize }
    return {
      visible: isPetVisible(),
      alwaysOnTop: alwaysOnTopEnabled,
      scale: normalizePetScale(readPetSettings().scale),
      interactions: resolvePetInteractionPreferences(readPetSettings().interactions),
      activeModelId: readPetSettings().modelId ?? null,
      bounds
    }
  })
  ipcMain.handle(PET_IPC.setScale, (_event, value: unknown) => applyPetScale(value))
  ipcMain.handle(PET_IPC.setInteractions, (_event, value: unknown) => applyPetInteractions(value))
  ipcMain.handle(PET_IPC.resetPosition, () => resetPetPosition())
  ipcMain.handle(PET_IPC.modelsList, () => petModelsSnapshot())
  ipcMain.handle(PET_IPC.modelImport, () => importAndSelectPetModel())
  ipcMain.handle(PET_IPC.modelSelect, (_event, id: unknown) => selectPetModel(id))
  ipcMain.handle(PET_IPC.modelDelete, (_event, id: unknown) => removePetModel(id))
  ipcMain.handle(PET_IPC.modelLoad, () => loadActivePetModel())

  ipcMain.on(PET_IPC.dragStart, (event) => {
    if (!isPetSender(event)) return
    startDrag()
  })
  ipcMain.on(PET_IPC.dragEnd, (event) => {
    if (!isPetSender(event)) return
    endDrag()
  })
  ipcMain.on(PET_IPC.setIgnoreMouse, (event, ignore: unknown) => {
    if (!isPetSender(event) || typeof ignore !== 'boolean') return
    if (!petWindow || petWindow.isDestroyed()) return
    // Keep the change-detection state in sync; the cursor poll takes over on the next tick.
    ignoringMouse = ignore
    petWindow.setIgnoreMouseEvents(ignore, { forward: true })
  })
  ipcMain.on(PET_IPC.setHitRegion, (event, region: unknown) => {
    if (!isPetSender(event)) return
    hitRegion = normalizeHitRegion(region)
    updateCursorHit()
  })
  ipcMain.handle(PET_IPC.moveToCorner, async (event) => {
    if (!isPetSender(event)) return
    await movePetToCorner()
  })
  ipcMain.on(PET_IPC.setAlwaysOnTop, (_event, value: unknown) => {
    if (typeof value === 'boolean') setPetAlwaysOnTop(value)
  })

  logger.info('[Pet] IPC registered')
}
