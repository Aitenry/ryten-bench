/**
 * Main-process owner of the pet's interaction bubble window.
 *
 * The bubble is a separate transparent window because the pet itself stays a tiny 150-ish px
 * window. It never takes focus, follows the pet's position and reuses one BrowserWindow instead of
 * creating one per notification.
 */
import { BrowserWindow, screen, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { safeSend } from '../safe-send'
import { getPetWindow } from './index'
import type { PetBubblePayload } from '../../shared/pet-interactions'
import { PET_IPC } from '../../shared/pet'

const BUBBLE_WIDTH = 300
const BUBBLE_HEIGHT = 144
const BUBBLE_GAP = 8
const BUBBLE_MARGIN = 8

let bubbleWindow: BrowserWindow | null = null
let hideTimer: NodeJS.Timeout | null = null
let pendingPayload: PetBubblePayload | null = null
let followWindow: BrowserWindow | null = null
let followListener: (() => void) | null = null

function clearHideTimer(): void {
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

function stopFollowingPet(): void {
  if (followWindow && followListener) {
    followWindow.off('move', followListener)
    followWindow.off('resize', followListener)
    followWindow.off('hide', hidePetBubble)
  }
  followWindow = null
  followListener = null
}

function positionBubble(): void {
  if (!bubbleWindow || bubbleWindow.isDestroyed()) return
  const pet = getPetWindow()
  if (!pet || pet.isDestroyed() || !pet.isVisible()) {
    hidePetBubble()
    return
  }
  const [petWidth, petHeight] = pet.getSize()
  const [petX, petY] = pet.getPosition()
  const center = { x: petX + petWidth / 2, y: petY + petHeight / 2 }
  const { workArea } = screen.getDisplayNearestPoint(center)
  const width = Math.min(BUBBLE_WIDTH, Math.max(180, workArea.width - BUBBLE_MARGIN * 2))
  const height = BUBBLE_HEIGHT
  const desiredX = petX + petWidth / 2 - width / 2
  const x = Math.round(
    Math.min(
      Math.max(desiredX, workArea.x + BUBBLE_MARGIN),
      workArea.x + workArea.width - width - BUBBLE_MARGIN
    )
  )
  const above = petY - height - BUBBLE_GAP
  const below = petY + petHeight + BUBBLE_GAP
  const y = Math.round(
    above >= workArea.y + BUBBLE_MARGIN
      ? above
      : Math.min(below, workArea.y + workArea.height - height - BUBBLE_MARGIN)
  )
  bubbleWindow.setBounds({ x, y, width, height })
}

function followPet(): void {
  const pet = getPetWindow()
  if (!pet || pet.isDestroyed()) return
  if (followWindow === pet && followListener) return
  stopFollowingPet()
  followWindow = pet
  followListener = () => positionBubble()
  pet.on('move', followListener)
  pet.on('resize', followListener)
  pet.on('hide', hidePetBubble)
}

function createBubbleWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: BUBBLE_WIDTH,
    height: BUBBLE_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    thickFrame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      backgroundThrottling: false
    }
  })
  bubbleWindow = win
  win.setIgnoreMouseEvents(false)

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    if (!pendingPayload) return
    positionBubble()
    win.showInactive()
    safeSend(win.webContents, PET_IPC.bubble, pendingPayload)
    pendingPayload = null
  })

  win.on('closed', () => {
    clearHideTimer()
    stopFollowingPet()
    if (bubbleWindow === win) bubbleWindow = null
    pendingPayload = null
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/resource/pet-bubble.html`).catch(() => {
      hidePetBubble()
    })
  } else {
    win.loadFile(join(__dirname, '../renderer/resource/pet-bubble.html')).catch(() => {
      hidePetBubble()
    })
  }
  return win
}

/** Show/replace the bubble. The payload text is already validated by the interaction hub. */
export function showPetBubble(payload: PetBubblePayload): void {
  clearHideTimer()
  pendingPayload = payload
  const win = bubbleWindow && !bubbleWindow.isDestroyed() ? bubbleWindow : createBubbleWindow()
  if (win.webContents.isLoading()) {
    // ready-to-show sends the pending payload
  } else {
    positionBubble()
    if (!win.isVisible()) win.showInactive()
    safeSend(win.webContents, PET_IPC.bubble, payload)
    pendingPayload = null
  }
  followPet()
  hideTimer = setTimeout(() => hidePetBubble(), Math.max(1_000, payload.ttlMs))
}

export function hidePetBubble(): void {
  clearHideTimer()
  pendingPayload = null
  stopFollowingPet()
  if (bubbleWindow && !bubbleWindow.isDestroyed() && bubbleWindow.isVisible()) {
    bubbleWindow.hide()
  }
}

export function isPetBubbleSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return Boolean(
    bubbleWindow && !bubbleWindow.isDestroyed() && event.sender === bubbleWindow.webContents
  )
}

export function disposePetBubble(): void {
  clearHideTimer()
  stopFollowingPet()
  pendingPayload = null
  if (bubbleWindow && !bubbleWindow.isDestroyed()) bubbleWindow.destroy()
  bubbleWindow = null
}
