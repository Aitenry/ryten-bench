import { useCallback, useEffect, useRef, useState } from 'react'
import {
  PET_ACTION_ORDER,
  PET_EXPRESSION_ORDER,
  type PetAction,
  type PetExpression
} from '@shared/pet'
import { isPetAction, showcaseStep } from './showcase-cycle'

/**
 * Behaviour state machine for the desktop pet.
 *
 * Responsibilities:
 * - idle life: random blinking, looking around, thruster gimbal twitches and occasional small actions;
 * - one-shot expressions/actions that automatically return to the resting face;
 * - sleep after a long idle period and a surprised wake-up on interaction;
 * - the expression showcase cycle driven by the native pet menu.
 *
 * Windows/timers are all cleaned up on unmount; the pet window lives for the whole session, so
 * leaks would otherwise accumulate for hours.
 */

const ACTION_DURATION: Record<PetAction, number> = {
  jump: 950,
  bounce: 800,
  spin: 1000,
  flare: 1250,
  hug: 1250,
  shake: 700,
  dash: 900
}

/**
 * Idle time before the pet falls asleep.
 *
 * Host signals (chat activity, reminders) do not wake a sleeping pet by default, so a short timer
 * silently mutes every reaction: 10 s made the pet sleep before a user could even finish reading a
 * reply (production report 2026-12-07 — no feedback for running or finished tasks). Five minutes
 * keeps it awake while someone is working; a running turn also holds it awake through the
 * activity keep-alive.
 */
const IDLE_SLEEP_MS = 5 * 60_000

const BLINKABLE: ReadonlySet<PetExpression> = new Set([
  'neutral',
  'happy',
  'wink',
  'surprised',
  'curious',
  'shy',
  'sad'
])

export interface PetMood {
  expression: PetExpression
  blink: boolean
  look: { x: number; y: number }
  action: PetAction | null
  thrusterTwitch: number
  sleeping: boolean
  showcase: boolean
  /** Any user interaction: resets the sleep timer and wakes the pet. */
  interact: () => void
  /** Host activity: resets the idle-sleep timer without waking or changing expression. */
  noteActivity: () => void
  /** Show an expression for a while, then fall back to the resting face. */
  setExpression: (expression: PetExpression, holdMs?: number) => void
  triggerAction: (action: PetAction) => void
  /** Click reaction: every click shows the heart face and plays the heart action. */
  poke: () => void
  setLookAt: (normalizedX: number, normalizedY: number) => void
  setShowcase: (enabled: boolean) => void
  wake: () => void
}

export function usePetMood(preview = false): PetMood {
  const [expression, setExpressionState] = useState<PetExpression>('neutral')
  const [blink, setBlink] = useState(false)
  const [look, setLook] = useState({ x: 0, y: 0 })
  const [action, setAction] = useState<PetAction | null>(null)
  const [thrusterTwitch, setThrusterTwitch] = useState(0)
  const [sleeping, setSleeping] = useState(false)
  const [showcase, setShowcaseState] = useState(false)

  const sleepingRef = useRef(false)
  const showcaseRef = useRef(false)
  const expressionRef = useRef<PetExpression>('neutral')
  const lastInteractionRef = useRef(Date.now())
  const lastPointerRef = useRef(0)

  const expressionTimerRef = useRef<number | null>(null)
  const actionTimerRef = useRef<number | null>(null)
  const actionStartTimerRef = useRef<number | null>(null)

  useEffect(() => {
    sleepingRef.current = sleeping
  }, [sleeping])

  useEffect(() => {
    showcaseRef.current = showcase
  }, [showcase])

  useEffect(() => {
    expressionRef.current = expression
  }, [expression])

  const clearExpressionTimer = useCallback(() => {
    if (expressionTimerRef.current !== null) {
      window.clearTimeout(expressionTimerRef.current)
      expressionTimerRef.current = null
    }
  }, [])

  const restingExpression = useCallback(
    (): PetExpression => (sleepingRef.current ? 'sleepy' : 'neutral'),
    []
  )

  const setExpression = useCallback(
    (next: PetExpression, holdMs = 0) => {
      clearExpressionTimer()
      setExpressionState(next)
      if (holdMs > 0) {
        expressionTimerRef.current = window.setTimeout(() => {
          setExpressionState(restingExpression())
          expressionTimerRef.current = null
        }, holdMs)
      }
    },
    [clearExpressionTimer, restingExpression]
  )

  const triggerAction = useCallback((next: PetAction) => {
    // The showcase used to call this with `undefined` (fractional array index), which scheduled a
    // `NaN` timer; refuse anything that is not a real action instead of arming a dead animation.
    if (!isPetAction(next)) return
    if (actionTimerRef.current !== null) window.clearTimeout(actionTimerRef.current)
    if (actionStartTimerRef.current !== null) window.clearTimeout(actionStartTimerRef.current)
    // A 20ms gap lets the CSS animation restart even when the same action is triggered twice.
    setAction(null)
    actionStartTimerRef.current = window.setTimeout(() => {
      setAction(next)
      actionStartTimerRef.current = null
    }, 20)
    actionTimerRef.current = window.setTimeout(() => {
      setAction(null)
      actionTimerRef.current = null
    }, 20 + ACTION_DURATION[next])
  }, [])

  const wake = useCallback(() => {
    lastInteractionRef.current = Date.now()
    if (!sleepingRef.current) return
    sleepingRef.current = false
    setSleeping(false)
    setExpression('surprised', 900)
    triggerAction('jump')
  }, [setExpression, triggerAction])

  const interact = useCallback(() => {
    lastInteractionRef.current = Date.now()
    if (sleepingRef.current) wake()
  }, [wake])

  /** Host activity keeps the pet awake without any user interaction or wake-up animation. */
  const noteActivity = useCallback(() => {
    lastInteractionRef.current = Date.now()
    // Host work (a running assistant turn) must never leave the pet in the sleeping pose. Wake
    // silently: the startle animation is for a user click, not for every keep-alive.
    if (!sleepingRef.current) return
    sleepingRef.current = false
    setSleeping(false)
    setExpressionState('neutral')
  }, [])

  const poke = useCallback(() => {
    interact()
    setExpression('love', 1500)
    triggerAction('hug')
  }, [interact, setExpression, triggerAction])

  const setLookAt = useCallback((normalizedX: number, normalizedY: number) => {
    lastPointerRef.current = Date.now()
    const x = Math.max(-6.5, Math.min(6.5, (normalizedX - 0.5) * 16))
    const y = Math.max(-5.5, Math.min(5.5, (normalizedY - 0.56) * 14))
    setLook({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 })
  }, [])

  const setShowcase = useCallback(
    (enabled: boolean) => {
      lastInteractionRef.current = Date.now()
      if (sleepingRef.current) {
        sleepingRef.current = false
        setSleeping(false)
      }
      setShowcaseState(enabled)
      if (!enabled) {
        clearExpressionTimer()
        setExpressionState('neutral')
      }
    },
    [clearExpressionTimer]
  )

  /* ---------------- Idle blinking ---------------- */

  useEffect(() => {
    if (preview) return
    let alive = true
    let timer = 0

    const schedule = (): void => {
      timer = window.setTimeout(
        () => {
          if (!alive) return
          if (
            !sleepingRef.current &&
            !showcaseRef.current &&
            BLINKABLE.has(expressionRef.current) &&
            document.visibilityState === 'visible'
          ) {
            setBlink(true)
            window.setTimeout(() => setBlink(false), 130)
            // Occasional double blink feels more alive than a metronome.
            if (Math.random() < 0.18) {
              window.setTimeout(() => {
                setBlink(true)
                window.setTimeout(() => setBlink(false), 120)
              }, 260)
            }
          }
          schedule()
        },
        2200 + Math.random() * 3600
      )
    }

    schedule()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [preview])

  /* ---------------- Idle gaze ---------------- */

  useEffect(() => {
    if (preview) return
    const timer = window.setInterval(() => {
      if (sleepingRef.current || showcaseRef.current) return
      if (Date.now() - lastPointerRef.current < 1800) return
      setLook({
        x: Math.round((Math.random() * 2 - 1) * 5 * 10) / 10,
        y: Math.round((Math.random() * 2 - 1) * 3.5 * 10) / 10
      })
    }, 2800)
    return () => window.clearInterval(timer)
  }, [preview])

  /* ---------------- Idle sleep ---------------- */

  useEffect(() => {
    if (preview) return
    const timer = window.setInterval(() => {
      if (sleepingRef.current || showcaseRef.current) return
      if (Date.now() - lastInteractionRef.current < IDLE_SLEEP_MS) return
      sleepingRef.current = true
      setSleeping(true)
      clearExpressionTimer()
      setExpressionState('sleepy')
      setLook({ x: 0, y: 2 })
    }, 4000)
    return () => window.clearInterval(timer)
  }, [clearExpressionTimer, preview])

  /* ---------------- Random micro-behaviour ---------------- */

  useEffect(() => {
    if (preview) return
    let alive = true
    let timer = 0

    const schedule = (): void => {
      timer = window.setTimeout(
        () => {
          if (!alive) return
          if (!sleepingRef.current && !showcaseRef.current) {
            // Do not stomp a one-shot expression while its hold is still running: host signals
            // (the completion sparkle) used to be replaced by idle randomness within a second.
            if (
              Date.now() - lastInteractionRef.current > 2600 &&
              expressionTimerRef.current === null
            ) {
              if (Math.random() < 0.55) {
                const next = PET_ACTION_ORDER[Math.floor(Math.random() * PET_ACTION_ORDER.length)]
                // Idle should stay subtle: no wild jump/dash at rest.
                triggerAction(next === 'dash' || next === 'jump' ? 'bounce' : next)
              } else {
                const quiet: PetExpression[] = ['neutral', 'curious', 'happy', 'wink', 'shy']
                setExpression(quiet[Math.floor(Math.random() * quiet.length)], 1400)
              }
              setThrusterTwitch((value) => value + 1)
            }
          }
          schedule()
        },
        6500 + Math.random() * 6500
      )
    }

    schedule()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [preview, setExpression, triggerAction])

  /* ---------------- Showcase cycle ---------------- */

  useEffect(() => {
    if (!showcase) return
    clearExpressionTimer()
    let index = 0
    setExpressionState(showcaseStep(0).expression)
    const timer = window.setInterval(() => {
      index = (index + 1) % PET_EXPRESSION_ORDER.length
      const step = showcaseStep(index)
      setExpressionState(step.expression)
      if (step.action) triggerAction(step.action)
    }, 2200)
    return () => window.clearInterval(timer)
  }, [showcase, clearExpressionTimer, triggerAction])

  /* ---------------- Cleanup ---------------- */

  useEffect(
    () => () => {
      if (expressionTimerRef.current !== null) window.clearTimeout(expressionTimerRef.current)
      if (actionTimerRef.current !== null) window.clearTimeout(actionTimerRef.current)
      if (actionStartTimerRef.current !== null) window.clearTimeout(actionStartTimerRef.current)
    },
    []
  )

  return {
    expression,
    blink,
    look,
    action,
    thrusterTwitch,
    sleeping,
    showcase,
    interact,
    noteActivity,
    setExpression,
    triggerAction,
    poke,
    setLookAt,
    setShowcase,
    wake
  }
}
