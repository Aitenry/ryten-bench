/**
 * Pure delivery policy for desktop-pet host signals.
 *
 * The hub asks this object whether a signal may animate the pet, show a bubble or wake a sleeping
 * pet. It owns no Electron state, takes the clock and host context as input, and is therefore
 * covered by plain Node tests (`tests/pet-interaction-policy.test.mts`).
 */
import {
  isInsideQuietHours,
  petSignalDedupeKey,
  type PetInteractionPreferences,
  type PetSignal,
  type PetSignalPriority,
  type PetSignalSource
} from '../../shared/pet-interactions.ts'

export interface PetPolicyContext {
  now: number
  petVisible: boolean
  petSleeping: boolean
  mainWindowFocused: boolean
  preferences: PetInteractionPreferences
  /** Priority of the bubble currently on screen, if any. */
  activeBubblePriority?: PetSignalPriority
}

export interface PetPolicyDecision {
  animate: boolean
  bubble: boolean
  wake: boolean
  reason: string
}

const PRIORITY_WEIGHT: Readonly<Record<PetSignalPriority, number>> = {
  ambient: 0,
  normal: 1,
  high: 2,
  critical: 3
}

const DEFAULT_COOLDOWN_MS: Readonly<Record<PetSignalPriority, number>> = {
  ambient: 60_000,
  normal: 15_000,
  high: 10_000,
  critical: 5_000
}

/** Global cap: more bubbles than this in one minute would turn the pet into a toast stack. */
const GLOBAL_BUBBLE_LIMIT = 4
const GLOBAL_BUBBLE_WINDOW_MS = 60_000

const SOURCE_SWITCH: Readonly<Record<PetSignalSource, keyof PetInteractionPreferences>> = {
  assistant: 'assistant',
  notification: 'notifications',
  schedule: 'schedules',
  plugin: 'plugins',
  system: 'system'
}

function sourceEnabled(
  source: PetSignalSource,
  preferences: PetInteractionPreferences
): boolean {
  return preferences[SOURCE_SWITCH[source]] === true
}

function isHigherOrEqual(a: PetSignalPriority, b: PetSignalPriority): boolean {
  return PRIORITY_WEIGHT[a] >= PRIORITY_WEIGHT[b]
}

export class PetInteractionPolicy {
  private readonly lastDelivery = new Map<string, number>()
  private readonly bubbleTimes: number[] = []

  /** Drop a signal that is malformed/expired before it reaches the decision table. */
  private isExpired(signal: PetSignal, now: number): boolean {
    return typeof signal.expiresAt === 'number' && signal.expiresAt <= now
  }

  decide(signal: PetSignal, context: PetPolicyContext): PetPolicyDecision {
    const { now, preferences } = context

    if (!context.petVisible) {
      return { animate: false, bubble: false, wake: false, reason: 'pet-hidden' }
    }
    if (!sourceEnabled(signal.source, preferences)) {
      return { animate: false, bubble: false, wake: false, reason: 'source-disabled' }
    }
    if (this.isExpired(signal, now)) {
      return { animate: false, bubble: false, wake: false, reason: 'expired' }
    }
    if (isInsideQuietHours(preferences.quietHours, new Date(now)) && signal.priority !== 'critical') {
      return { animate: false, bubble: false, wake: false, reason: 'quiet-hours' }
    }

    const key = petSignalDedupeKey(signal)
    const cooldown = signal.cooldownMs ?? DEFAULT_COOLDOWN_MS[signal.priority]
    const last = this.lastDelivery.get(key)
    if (last !== undefined && now - last < cooldown) {
      return { animate: false, bubble: false, wake: false, reason: 'cooldown' }
    }

    const wantsWake =
      context.petSleeping &&
      preferences.wakeOnAlert &&
      signal.wake === true &&
      isHigherOrEqual(signal.priority, 'normal')

    let animate = true
    let bubble = Boolean(signal.bubble) && preferences.mode === 'bubble'
    let reason = 'deliver'

    // Only a strictly higher-priority alert may replace the bubble on screen; equal-priority
    // bursts (for example ten permission requests) must not flash one bubble after another.
    if (
      bubble &&
      context.activeBubblePriority &&
      PRIORITY_WEIGHT[signal.priority] <= PRIORITY_WEIGHT[context.activeBubblePriority]
    ) {
      bubble = false
      reason = 'animate-only-active-bubble'
    }

    // Foreground attention: the user is already looking at the app, so avoid a second toast.
    if (bubble && context.mainWindowFocused) {
      bubble = false
      reason = 'animate-only-foreground'
    }

    // Sleep policy: by default host signals never wake the pet. High/critical alerts may still
    // show a bubble while the pet keeps sleeping; ordinary completions are ignored.
    if (context.petSleeping && !wantsWake) {
      animate = false
      if (!bubble || !isHigherOrEqual(signal.priority, 'high')) {
        bubble = false
        return { animate: false, bubble: false, wake: false, reason: 'sleeping' }
      }
      reason = 'sleeping-bubble'
    }

    if (bubble) {
      const recent = this.bubbleTimes.filter((at) => now - at < GLOBAL_BUBBLE_WINDOW_MS)
      this.bubbleTimes.length = 0
      this.bubbleTimes.push(...recent)
      if (this.bubbleTimes.length >= GLOBAL_BUBBLE_LIMIT) {
        bubble = false
        reason = 'bubble-rate-limit'
      } else {
        this.bubbleTimes.push(now)
      }
    }

    return {
      animate,
      bubble,
      wake: wantsWake,
      reason
    }
  }

  /** Record that a signal was actually delivered (dedupe/cooldown anchor). */
  markDelivered(signal: PetSignal, now: number): void {
    this.lastDelivery.set(petSignalDedupeKey(signal), now)
  }

  /** Test/diagnostic hook. */
  reset(): void {
    this.lastDelivery.clear()
    this.bubbleTimes.length = 0
  }
}
