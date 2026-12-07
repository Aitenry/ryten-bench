/**
 * Desktop pet ↔ host interactions.
 *
 * The main process is the only producer of `PetSignal`s: domain events (assistant activity, OS
 * notifications, schedules, plugins, power state) are normalised by the interaction hub and then
 * delivered to the pet renderer, which only plays an expression/action. The pet deliberately shows
 * **no notification cards**: the OS notification is the single place where the message text lives,
 * so the pet never duplicates it on screen.
 */
import type { PetAction, PetExpression } from './pet'

/** Which host subsystem produced a signal (also selects the user's per-source switch). */
export type PetSignalSource =
  | 'assistant'
  | 'notification'
  | 'schedule'
  | 'plugin'
  | 'system'

/** A smaller number always wins. */
export type PetSignalPriority = 'ambient' | 'normal' | 'high' | 'critical'

/** Target the signal refers to (kept for dedupe keys and future navigation). */
export type PetOpenTarget =
  | { kind: 'harness-topic'; topicId: number }
  | { kind: 'plugin-route'; pluginId: string; path: string }
  | { kind: 'schedule'; scheduleId?: string }
  | { kind: 'activity' }
  | { kind: 'settings-pet' }

/** One short-lived reaction produced by the main-process interaction hub. */
export interface PetSignal {
  id: string
  source: PetSignalSource
  kind: string
  priority: PetSignalPriority
  expression?: PetExpression
  action?: PetAction
  target?: PetOpenTarget
  dedupeKey?: string
  cooldownMs?: number
  /** Whether a sleeping pet may be woken for this signal. */
  wake?: boolean
  /** Filled by the hub: the renderer must not play expression/action when false. */
  animate?: boolean
  /** Reset the idle-sleep timer without waking or otherwise changing expression. */
  keepAwake?: boolean
  createdAt: number
  expiresAt?: number
}

/** Sleep/visibility state reported by the pet renderer to the hub. */
export interface PetRuntimeState {
  sleeping: boolean
}

export interface PetQuietHours {
  enabled: boolean
  /** Local `HH:mm` in 24h notation. */
  start: string
  /** Local `HH:mm` in 24h notation; may be earlier than `start` for an overnight window. */
  end: string
}

/** User preferences for host interactions. Persisted under `pet.interactions`. */
export interface PetInteractionPreferences {
  assistant: boolean
  notifications: boolean
  schedules: boolean
  plugins: boolean
  system: boolean
  music: boolean
  wakeOnAlert: boolean
  quietHours: PetQuietHours
}

export const DEFAULT_PET_INTERACTIONS: PetInteractionPreferences = {
  assistant: true,
  notifications: true,
  schedules: true,
  plugins: true,
  system: true,
  music: false,
  wakeOnAlert: false,
  quietHours: { enabled: false, start: '23:00', end: '08:00' }
}

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asTime(value: unknown, fallback: string): string {
  return typeof value === 'string' && HH_MM.test(value) ? value : fallback
}

/** Validate persisted settings (settings files are user-editable, so never trust shape). */
export function resolvePetInteractionPreferences(
  raw: unknown
): PetInteractionPreferences {
  const base = DEFAULT_PET_INTERACTIONS
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...base, quietHours: { ...base.quietHours } }
  }
  const source = raw as Record<string, unknown>
  const rawQuiet =
    source.quietHours && typeof source.quietHours === 'object' && !Array.isArray(source.quietHours)
      ? (source.quietHours as Record<string, unknown>)
      : {}

  return {
    assistant: asBoolean(source.assistant, base.assistant),
    notifications: asBoolean(source.notifications, base.notifications),
    schedules: asBoolean(source.schedules, base.schedules),
    plugins: asBoolean(source.plugins, base.plugins),
    system: asBoolean(source.system, base.system),
    music: asBoolean(source.music, base.music),
    wakeOnAlert: asBoolean(source.wakeOnAlert, base.wakeOnAlert),
    quietHours: {
      enabled: asBoolean(rawQuiet.enabled, base.quietHours.enabled),
      start: asTime(rawQuiet.start, base.quietHours.start),
      end: asTime(rawQuiet.end, base.quietHours.end)
    }
  }
}

/** True when the local clock is inside the configured quiet-hours window. */
export function isInsideQuietHours(
  quietHours: PetQuietHours,
  now: Date = new Date()
): boolean {
  if (!quietHours.enabled) return false
  const [startHour, startMinute] = quietHours.start.split(':').map(Number)
  const [endHour, endMinute] = quietHours.end.split(':').map(Number)
  const minutes = now.getHours() * 60 + now.getMinutes()
  const start = startHour * 60 + startMinute
  const end = endHour * 60 + endMinute
  if (start === end) return false
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end
}

/** Stable dedupe key for a signal, preferring the producer-provided one. */
export function petSignalDedupeKey(signal: PetSignal): string {
  if (signal.dedupeKey) return signal.dedupeKey
  const targetId =
    signal.target?.kind === 'harness-topic'
      ? `topic:${signal.target.topicId}`
      : signal.target?.kind === 'plugin-route'
        ? `plugin:${signal.target.pluginId}:${signal.target.path}`
        : signal.target?.kind === 'schedule'
          ? `schedule:${signal.target.scheduleId ?? ''}`
          : ''
  return `${signal.source}:${signal.kind}:${targetId}`
}
