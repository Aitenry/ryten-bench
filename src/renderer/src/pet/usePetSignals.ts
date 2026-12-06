/**
 * Renderer reaction queue for host interactions.
 *
 * The main-process hub has already applied priority/dedupe/cooldown/sleep policy. This hook only
 * turns the delivered signal into mood/scene calls and reports the sleep state back, so the pet
 * remains a pure presentation layer.
 */
import { useEffect, useRef } from 'react'
import type { PetAction, PetExpression } from '@shared/pet'
import type { PetSignal } from '@shared/pet-interactions'

interface PetSignalOptions {
  sleeping: boolean
  setExpression: (expression: PetExpression, holdMs?: number) => void
  triggerAction: (action: PetAction) => void
  wake: () => void
  noteActivity: () => void
}

const AMBIENT_HOLD_MS = 4_200
const NOTICE_HOLD_MS = 2_400

export function usePetSignals({
  sleeping,
  setExpression,
  triggerAction,
  wake,
  noteActivity
}: PetSignalOptions): void {
  const sleepingRef = useRef(sleeping)
  const setExpressionRef = useRef(setExpression)
  const triggerActionRef = useRef(triggerAction)
  const wakeRef = useRef(wake)
  const noteActivityRef = useRef(noteActivity)

  useEffect(() => {
    sleepingRef.current = sleeping
  }, [sleeping])

  useEffect(() => {
    setExpressionRef.current = setExpression
    triggerActionRef.current = triggerAction
    wakeRef.current = wake
    noteActivityRef.current = noteActivity
  }, [setExpression, triggerAction, wake, noteActivity])

  useEffect(() => {
    return window.api.pet.onSignal((signal: PetSignal) => {
      if (signal.keepAwake) noteActivityRef.current()
      if (signal.animate === false) return
      if (sleepingRef.current && signal.wake !== true) return

      if (sleepingRef.current && signal.wake === true) {
        wakeRef.current()
      }
      if (signal.expression) {
        setExpressionRef.current(
          signal.expression,
          signal.priority === 'ambient' ? AMBIENT_HOLD_MS : NOTICE_HOLD_MS
        )
      }
      if (signal.action) triggerActionRef.current(signal.action)
    })
  }, [])

  // The hub needs to know this before it can enforce "system alerts never wake by default".
  useEffect(() => {
    window.api.pet.reportState({ sleeping })
  }, [sleeping])
}
