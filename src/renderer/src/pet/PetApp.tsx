import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  PET_DEFAULT_SCALE,
  PET_EXPRESSION_ORDER,
  normalizePetScale,
  type PetAction,
  type PetCommand,
  type PetExpression
} from '@shared/pet'
import Pet3D from './Pet3D'
import { PetExitBurst } from './PetExitBurst'
import { usePetMood } from './usePetMood'
import { usePetSignals } from './usePetSignals'
import './pet.css'

/**
 * Pet window root.
 *
 * The window is a frameless transparent 360×360 square, so this component owns everything a
 * normal OS window chrome would provide:
 * - a transparent Three.js canvas (the SVG robot was replaced by the finished 3D model);
 * - click-through outside the robot silhouette (hit-testing is done in code against an
 *   approximate 2D projection of the 3D body/thruster layout);
 * - drag-to-move (the main process polls the global cursor, which stays accurate on mixed DPI);
 * - the single-click heart reaction, double click opens the app, right click opens the native menu;
 * - the farewell animation played when the app quits;
 * - the mood state machine that drives expressions, actions and the sleep cycle.
 */

interface DragSession {
  startX: number
  startY: number
  moved: boolean
}

const DRAG_THRESHOLD_PX = 6
const DOUBLE_CLICK_MS = 320
const VIEW = 150

/** Point-in-rotated-ellipse test, in 360×360 view units. */
function inEllipse(
  x: number,
  y: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rotation = 0
): boolean {
  const dx = x - cx
  const dy = y - cy
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  const localX = dx * cos + dy * sin
  const localY = -dx * sin + dy * cos
  return (localX * localX) / (rx * rx) + (localY * localY) / (ry * ry) <= 1
}

/**
 * Whether a window-relative point is over the robot silhouette.
 *
 * The numbers approximate the 3D pet projection inside the 360×360 window: the shell body is
 * centred slightly above the middle and the four detached thruster pods sit on the diagonals.
 * The pods are part of the clickable silhouette so a click near the shell still reaches the pet.
 */
function hitsPet(clientX: number, clientY: number): boolean {
  if (window.innerWidth <= 0 || window.innerHeight <= 0) return false
  const x = (clientX / window.innerWidth) * VIEW
  const y = (clientY / window.innerHeight) * VIEW

  if (inEllipse(x, y, 42, 65, 14, 9, -0.62)) return true
  if (inEllipse(x, y, 108, 65, 14, 9, 0.62)) return true
  if (inEllipse(x, y, 43, 115, 12, 8, -0.785)) return true
  if (inEllipse(x, y, 107, 115, 12, 8, 0.785)) return true
  return inEllipse(x, y, 75, 79, 24, 23)
}

/** Debug/preview mode: stable faces for the visual smoke test, no idle random actions. */
const PREVIEW_MODE =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('preview') === '1'

const PetApp: React.FC = () => {
  const mood = usePetMood(PREVIEW_MODE)
  const {
    expression,
    action,
    sleeping,
    interact,
    noteActivity,
    setExpression,
    triggerAction,
    poke,
    setShowcase,
    wake
  } = mood

  const [dragging, setDragging] = useState(false)
  const [hovering, setHovering] = useState(false)
  /** App quit: the pet plays its farewell animation, then the main process closes the window. */
  const [exiting, setExiting] = useState(false)
  /** The sleep pose starts only after the window has finished gliding to the corner. */
  const [sleepPose, setSleepPose] = useState(false)
  const [petScale, setPetScale] = useState(PET_DEFAULT_SCALE)

  // Host signals (assistant/notifications/schedules/plugins/system) drive expressions/actions.
  usePetSignals({ sleeping, setExpression, triggerAction, wake, noteActivity })

  const dragRef = useRef<DragSession | null>(null)
  const ignoreRef = useRef(true)
  const lastClickRef = useRef(0)
  const draggingRef = useRef(false)

  useEffect(() => {
    draggingRef.current = dragging
  }, [dragging])

  // Scale is persisted in the main process and can be changed live from Settings.
  useEffect(() => {
    let cancelled = false
    window.api.pet
      .getState()
      .then((state) => {
        if (!cancelled) setPetScale(normalizePetScale(state.scale))
      })
      .catch(() => undefined)
    const unsubscribe = window.api.pet.onScale((value) => {
      setPetScale(normalizePetScale(value))
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  // On the idle sleep transition the window glides to the bottom-right corner first.
  // Only after that movement completes do the thrusters retract, so the retraction
  // itself happens in place instead of while the window is sliding.
  useEffect(() => {
    if (!sleeping) {
      setSleepPose(false)
      return
    }
    let cancelled = false
    window.api.pet.moveToCorner().finally(() => {
      if (!cancelled) setSleepPose(true)
    })
    return () => {
      cancelled = true
    }
  }, [sleeping])

  /** Keep the main-process click-through flag in sync (and avoid redundant IPC). */
  const applyIgnore = useCallback((ignore: boolean) => {
    if (ignoreRef.current === ignore) return
    ignoreRef.current = ignore
    window.api.pet.setIgnoreMouse(ignore)
  }, [])

  // Start click-through: the transparent corners must never block desktop clicks.
  useEffect(() => {
    window.api.pet.setIgnoreMouse(true)
  }, [])

  // A small "hello" on launch makes it immediately clear the pet is interactive.
  useEffect(() => {
    if (PREVIEW_MODE) return
    const timer = window.setTimeout(() => {
      setExpression('happy', 1600)
      triggerAction('flare')
    }, 800)
    return () => window.clearTimeout(timer)
  }, [setExpression, triggerAction])

  /**
   * Debug/preview hook used by the visual smoke test.
   *
   * Loading `pet.html?preview=1` exposes a tiny setter on `window` so screenshots can put the
   * robot into any expression without the native menu. The production pet page never passes the
   * query, so nothing is exposed there.
   */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('preview') !== '1') return
    const previewApi = {
      setExpression: (expression: PetExpression) => setExpression(expression, 0),
      action: (action: PetAction) => triggerAction(action),
      showcase: (enabled: boolean) => setShowcase(enabled),
      exit: () => {
        setExpression('wink', 0)
        setExiting(true)
      }
    }
    ;(
      window as unknown as {
        __petPreview?: typeof previewApi
      }
    ).__petPreview = previewApi
    const requested = params.get('expression')
    if (requested && (PET_EXPRESSION_ORDER as readonly string[]).includes(requested)) {
      window.setTimeout(() => setExpression(requested as PetExpression, 0), 1400)
    }
    return () => {
      delete (
        window as unknown as {
          __petPreview?: typeof previewApi
        }
      ).__petPreview
    }
  }, [setExpression, setShowcase, triggerAction])

  // Native pet-menu commands (expressions / actions / showcase cycle) and the quit farewell.
  useEffect(() => {
    const unsubscribe = window.api.pet.onCommand((command: PetCommand) => {
      if (command.type === 'exit') {
        // Do not wake or reset the mood: the pet is leaving, so keep the farewell non-interactive.
        applyIgnore(true)
        setHovering(false)
        setExpression('wink', 0)
        setExiting(true)
        return
      }
      interact()
      switch (command.type) {
        case 'expression':
          setExpression(command.expression, command.expression === 'sleepy' ? 0 : 6000)
          if (command.expression === 'angry') triggerAction('shake')
          break
        case 'action':
          triggerAction(command.action)
          break
        case 'showcase':
          setShowcase(command.enabled)
          break
        case 'wake':
          wake()
          break
        default:
          break
      }
    })
    return unsubscribe
  }, [applyIgnore, interact, setExpression, setShowcase, triggerAction, wake])

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const overPet = hitsPet(event.clientX, event.clientY)
    const isDragging = Boolean(dragRef.current?.moved)
    if (!draggingRef.current && !isDragging) {
      applyIgnore(!overPet)
      setHovering(overPet)
    }

    const session = dragRef.current
    if (!session || session.moved) return
    const dx = event.screenX - session.startX
    const dy = event.screenY - session.startY
    if (Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
      session.moved = true
      setDragging(true)
      setHovering(false)
      window.api.pet.startDrag()
    }
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    if (!hitsPet(event.clientX, event.clientY)) {
      // Defensive: the transparent corner should already be click-through, but a stale hover
      // state must never start a drag from empty space.
      applyIgnore(true)
      return
    }
    event.preventDefault()
    applyIgnore(false)
    interact()
    dragRef.current = { startX: event.screenX, startY: event.screenY, moved: false }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic events may not support capture; normal pointermove still works over the window.
    }
  }

  const finishDrag = (): void => {
    window.api.pet.endDrag()
    setDragging(false)
    interact()
    setExpression('happy', 1200)
    triggerAction('bounce')
  }

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const session = dragRef.current
    dragRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // Not captured / already released: ignore.
    }

    if (!session) return
    if (session.moved) {
      finishDrag()
      return
    }

    const now = performance.now()
    if (now - lastClickRef.current < DOUBLE_CLICK_MS) {
      lastClickRef.current = 0
      interact()
      window.api.pet.openMainWindow()
      setExpression('happy', 1600)
      triggerAction('flare')
    } else {
      lastClickRef.current = now
      poke()
    }
  }

  const handlePointerCancel = (): void => {
    if (dragRef.current?.moved) finishDrag()
    dragRef.current = null
  }

  const handlePointerLeave = (): void => {
    if (draggingRef.current) return
    setHovering(false)
    applyIgnore(true)
  }

  const hideToPointer = (clientX: number, clientY: number): void => {
    applyIgnore(!hitsPet(clientX, clientY))
  }

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
    event.preventDefault()
    hideToPointer(event.clientX, event.clientY)
    interact()
    window.api.pet.openMenu()
  }

  return (
    <div
      className={`pet-app${dragging ? ' is-dragging' : ''}${hovering ? ' is-hovering' : ''}${
        exiting ? ' is-dissolving' : ''
      }`}
      data-sleeping={sleeping ? 'true' : 'false'}
      data-sleep-pose={sleepPose ? 'true' : 'false'}
      data-exiting={exiting ? 'true' : 'false'}
    >
      <Pet3D expression={expression} action={action} sleeping={sleepPose} scale={petScale} />
      <div
        className="pet-overlay"
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        onContextMenu={handleContextMenu}
        role="presentation"
      />
      <PetExitBurst active={exiting} />
    </div>
  )
}

export default PetApp
