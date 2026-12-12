/**
 * Pure delivery policy for desktop-pet host signals.
 *
 * The hub asks this object whether a signal may animate the pet or wake a sleeping pet. The pet
 * shows **no notification cards** (the OS notification carries the text), so the policy only
 * decides between "animate" / "wake" / "drop". It owns no Electron state, takes the clock and host
 * context as input, and is covered by plain Node tests (`tests/pet-interaction-policy.test.mts`).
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
  preferences: PetInteractionPreferences
}

export interface PetPolicyDecision {
  animate: boolean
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

const SOURCE_SWITCH: Readonly<Record<PetSignalSource, keyof PetInteractionPreferences>> = {
  assistant: 'assistant',
  notification: 'notifications',
  schedule: 'schedules',
  plugin: 'plugins',
  system: 'system'
}

function sourceEnabled(source: PetSignalSource, preferences: PetInteractionPreferences): boolean {
  return preferences[SOURCE_SWITCH[source]] === true
}

function isHigherOrEqual(a: PetSignalPriority, b: PetSignalPriority): boolean {
  return PRIORITY_WEIGHT[a] >= PRIORITY_WEIGHT[b]
}

export class PetInteractionPolicy {
  private readonly lastDelivery = new Map<string, number>()

  /** Drop a signal that is malformed/expired before it reaches the decision table. */
  private isExpired(signal: PetSignal, now: number): boolean {
    return typeof signal.expiresAt === 'number' && signal.expiresAt <= now
  }

  decide(signal: PetSignal, context: PetPolicyContext): PetPolicyDecision {
    const { now, preferences } = context

    if (!context.petVisible) {
      return { animate: false, wake: false, reason: 'pet-hidden' }
    }
    if (!sourceEnabled(signal.source, preferences)) {
      return { animate: false, wake: false, reason: 'source-disabled' }
    }
    if (this.isExpired(signal, now)) {
      return { animate: false, wake: false, reason: 'expired' }
    }
    if (
      isInsideQuietHours(preferences.quietHours, new Date(now)) &&
      signal.priority !== 'critical'
    ) {
      return { animate: false, wake: false, reason: 'quiet-hours' }
    }

    const key = petSignalDedupeKey(signal)
    const cooldown = signal.cooldownMs ?? DEFAULT_COOLDOWN_MS[signal.priority]
    const last = this.lastDelivery.get(key)
    if (last !== undefined && now - last < cooldown) {
      return { animate: false, wake: false, reason: 'cooldown' }
    }

    const wantsWake =
      context.petSleeping &&
      preferences.wakeOnAlert &&
      signal.wake === true &&
      isHigherOrEqual(signal.priority, 'normal')

    // Sleep policy: by default host signals never wake the pet; ordinary completions are ignored
    // while it sleeps (a running turn keeps it awake through the activity keep-alive instead).
    if (context.petSleeping && !wantsWake) {
      return { animate: false, wake: false, reason: 'sleeping' }
    }

    return { animate: true, wake: wantsWake, reason: 'deliver' }
  }

  /** Record that a signal was actually delivered (dedupe/cooldown anchor). */
  markDelivered(signal: PetSignal, now: number): void {
    this.lastDelivery.set(petSignalDedupeKey(signal), now)
  }

  /** Test/diagnostic hook. */
  reset(): void {
    this.lastDelivery.clear()
  }
}
