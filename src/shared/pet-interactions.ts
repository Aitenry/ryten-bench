/**
 * Desktop pet ↔ host interactions.
 *
 * The main process is the only producer of `PetSignal`s: domain events (assistant activity, OS
 * notifications, schedules, plugins, power state) are normalised by the interaction hub and then
 * delivered to the pet renderer. The pet may only send back a small allow-listed `PetIntent`;
 * opening targets is validated here and in the main process, never by raw URL/path.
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

/** Target the pet may ask the host to open. */
export type PetOpenTarget =
  | { kind: 'harness-topic'; topicId: number }
  | { kind: 'plugin-route'; pluginId: string; path: string }
  | { kind: 'schedule'; scheduleId?: string }
  | { kind: 'activity' }
  | { kind: 'settings-pet' }

export interface PetBubbleAction {
  label: string
  intent: PetIntent
}

export interface PetBubble {
  title?: string
  /** Plain text only; never HTML/Markdown. */
  text: string
  ttlMs?: number
  actions?: PetBubbleAction[]
}

/** Anything the pet renderer is allowed to do in response to a host signal. */
export type PetIntent =
  | { type: 'open'; target: PetOpenTarget }
  | { type: 'dismiss'; signalId: string }
  | { type: 'ack'; signalId: string }
  | { type: 'snooze'; signalId: string; minutes: number }

/** One short-lived reaction produced by the main-process interaction hub. */
export interface PetSignal {
  id: string
  source: PetSignalSource
  kind: string
  priority: PetSignalPriority
  expression?: PetExpression
  action?: PetAction
  bubble?: PetBubble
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

/** Payload sent to the pet bubble window. */
export interface PetBubblePayload {
  signalId: string
  title?: string
  text: string
  ttlMs: number
  actions: Array<{ label: string; intent: PetIntent }>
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

export type PetReminderMode = 'animation' | 'bubble'

/** User preferences for host interactions. Persisted under `pet.interactions`. */
export interface PetInteractionPreferences {
  assistant: boolean
  notifications: boolean
  schedules: boolean
  plugins: boolean
  system: boolean
  music: boolean
  mode: PetReminderMode
  wakeOnAlert: boolean
  quietHours: PetQuietHours
  bubbleDurationMs: number
}

export const DEFAULT_PET_INTERACTIONS: PetInteractionPreferences = {
  assistant: true,
  notifications: true,
  schedules: true,
  plugins: true,
  system: true,
  music: false,
  mode: 'bubble',
  wakeOnAlert: false,
  quietHours: { enabled: false, start: '23:00', end: '08:00' },
  bubbleDurationMs: 6500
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
  const duration =
    typeof source.bubbleDurationMs === 'number' && Number.isFinite(source.bubbleDurationMs)
      ? Math.min(20_000, Math.max(2_000, Math.round(source.bubbleDurationMs)))
      : base.bubbleDurationMs

  return {
    assistant: asBoolean(source.assistant, base.assistant),
    notifications: asBoolean(source.notifications, base.notifications),
    schedules: asBoolean(source.schedules, base.schedules),
    plugins: asBoolean(source.plugins, base.plugins),
    system: asBoolean(source.system, base.system),
    music: asBoolean(source.music, base.music),
    mode: source.mode === 'animation' || source.mode === 'bubble' ? source.mode : base.mode,
    wakeOnAlert: asBoolean(source.wakeOnAlert, base.wakeOnAlert),
    quietHours: {
      enabled: asBoolean(rawQuiet.enabled, base.quietHours.enabled),
      start: asTime(rawQuiet.start, base.quietHours.start),
      end: asTime(rawQuiet.end, base.quietHours.end)
    },
    bubbleDurationMs: duration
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

/** Validate an opening target at the trust boundary. */
export function sanitizePetOpenTarget(target: unknown): PetOpenTarget | undefined {
  if (!target || typeof target !== 'object' || Array.isArray(target)) return undefined
  const raw = target as Record<string, unknown>

  if (raw.kind === 'harness-topic') {
    return typeof raw.topicId === 'number' && Number.isFinite(raw.topicId)
      ? { kind: 'harness-topic', topicId: raw.topicId }
      : undefined
  }
  if (raw.kind === 'plugin-route') {
    if (typeof raw.pluginId !== 'string' || typeof raw.path !== 'string') return undefined
    if (
      !raw.path.startsWith('/') ||
      raw.path.includes('*') ||
      raw.path.includes(':') ||
      raw.path.includes('..') ||
      raw.path.includes('\\')
    ) {
      return undefined
    }
    return { kind: 'plugin-route', pluginId: raw.pluginId, path: raw.path }
  }
  if (raw.kind === 'schedule') {
    return typeof raw.scheduleId === 'string' || raw.scheduleId === undefined
      ? { kind: 'schedule', ...(typeof raw.scheduleId === 'string' ? { scheduleId: raw.scheduleId } : {}) }
      : undefined
  }
  if (raw.kind === 'activity' || raw.kind === 'settings-pet') return { kind: raw.kind }
  return undefined
}

/** Validate an intent coming back from the pet renderer. */
export function sanitizePetIntent(intent: unknown): PetIntent | undefined {
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return undefined
  const raw = intent as Record<string, unknown>

  if (raw.type === 'open') {
    const target = sanitizePetOpenTarget(raw.target)
    return target ? { type: 'open', target } : undefined
  }
  if (raw.type === 'dismiss') {
    return typeof raw.signalId === 'string' && raw.signalId.length <= 200
      ? { type: 'dismiss', signalId: raw.signalId }
      : undefined
  }
  if (raw.type === 'ack') {
    return typeof raw.signalId === 'string' && raw.signalId.length <= 200
      ? { type: 'ack', signalId: raw.signalId }
      : undefined
  }
  if (raw.type === 'snooze') {
    if (typeof raw.signalId !== 'string' || raw.signalId.length > 200) return undefined
    if (typeof raw.minutes !== 'number' || !Number.isFinite(raw.minutes)) return undefined
    return {
      type: 'snooze',
      signalId: raw.signalId,
      minutes: Math.min(24 * 60, Math.max(1, Math.round(raw.minutes)))
    }
  }
  return undefined
}
