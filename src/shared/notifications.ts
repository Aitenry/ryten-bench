/**
 * Shared contract for OS-level attention notifications.
 *
 * Requirement (user, 2026-11-30): when the window is minimized / hidden / not focused, the app must
 * raise an operating-system notification for things that need a human — a permission/authorization
 * request, a question that needs a reply, a plan that needs approval, a completed task — and the
 * same mechanism must be available to plugins as an abstract host capability.
 *
 * This file is pure (no electron / node imports) so the policy can be unit-tested in plain Node and
 * consumed by the settings UI on the renderer side.
 */

/** What needs the user's attention (drives the copy, the icon and the per-kind setting) */
export type NotificationKind =
  | 'permission'
  | 'question'
  | 'plan-review'
  | 'turn-complete'
  | 'schedule-complete'
  | 'subagent-complete'
  | 'plugin'

/** All kinds, in the order the settings UI lists them */
export const NOTIFICATION_KINDS: readonly NotificationKind[] = [
  'permission',
  'question',
  'plan-review',
  'turn-complete',
  'schedule-complete',
  'plugin'
]

/**
 * Kinds with a settings row. Sub-agent completions have no row on purpose (they are noisy and
 * default off; a user enabling them would need the generic plugin toggle logic, not a row here).
 */
export const NOTIFICATION_SETTING_KINDS = [
  'permission',
  'question',
  'plan-review',
  'turn-complete',
  'schedule-complete',
  'plugin'
] as const satisfies readonly NotificationKind[]

/** Persisted preferences (top-level `notifications` setting) */
export interface NotificationPreferences {
  /** Master switch: off = no OS notifications at all */
  enabled: boolean
  /**
   * Only notify while the user is elsewhere (window not focused / minimized / hidden). Default on:
   * a notification for something the user is already looking at is noise.
   */
  onlyWhenInactive: boolean
  /** Per-kind switches (missing entries fall back to the defaults) */
  kinds: Record<NotificationKind, boolean>
}

/** Defaults: everything on, only when the user is not already looking at the window */
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: true,
  onlyWhenInactive: true,
  kinds: {
    permission: true,
    question: true,
    'plan-review': true,
    'turn-complete': true,
    'schedule-complete': true,
    'subagent-complete': false,
    plugin: true
  }
}

/** Main-window activity snapshot the policy decides from */
export interface NotificationActivity {
  focused: boolean
  minimized: boolean
  visible: boolean
}

/**
 * Sanitize a persisted value into complete preferences.
 *
 * Settings come from disk / the renderer channel, so every field is validated: unknown kinds are
 * ignored, non-boolean values fall back to the default, `kinds` is merged per kind.
 */
export function resolveNotificationPreferences(raw: unknown): NotificationPreferences {
  const base = DEFAULT_NOTIFICATION_PREFERENCES
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ...base, kinds: { ...base.kinds } }
  const source = raw as Record<string, unknown>
  const rawKinds =
    source.kinds && typeof source.kinds === 'object' && !Array.isArray(source.kinds)
      ? (source.kinds as Record<string, unknown>)
      : {}
  const kinds = { ...base.kinds }
  for (const kind of Object.keys(base.kinds) as NotificationKind[]) {
    const value = rawKinds[kind]
    if (typeof value === 'boolean') kinds[kind] = value
  }
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : base.enabled,
    onlyWhenInactive:
      typeof source.onlyWhenInactive === 'boolean'
        ? source.onlyWhenInactive
        : base.onlyWhenInactive,
    kinds
  }
}

/**
 * Whether a notification of `kind` should be shown right now.
 *
 * - master off / kind off → no;
 * - `onlyWhenInactive` on and the window is focused → no (the user is already looking at it);
 * - minimized / hidden counts as "away" even when Chromium still reports focus on some platforms.
 */
export function shouldNotify(
  activity: NotificationActivity,
  preferences: NotificationPreferences,
  kind: NotificationKind
): boolean {
  if (!preferences.enabled) return false
  if (!preferences.kinds[kind]) return false
  if (!preferences.onlyWhenInactive) return true
  const active = activity.focused && activity.visible && !activity.minimized
  return !active
}

/** Coalesce window: a newer notification with the same key replaces the older toast within this time */
export const NOTIFICATION_DEDUPE_WINDOW_MS = 8000

/**
 * Where a notification click should land.
 *
 * - `harness-topic`: focus the window and open that assistant session (host attention events);
 * - `plugin-route`: navigate to a page contributed by a plugin (e.g. an IM conversation), so a
 *   plugin notification can bring the user to its own UI instead of a harness session.
 */
export type NotificationTarget =
  | { kind: 'harness-topic'; topicId: number }
  | { kind: 'plugin-route'; pluginId: string; path: string }

/** Main → renderer event used by a notification click; payload is `{ target: NotificationTarget }` */
export const NOTIFICATION_OPEN_TARGET_CHANNEL = 'harness:notification-open-target'

/** Input a plugin may pass to the host notification API */
export interface PluginNotificationInput {
  title: string
  body: string
  /** Where a click lands (omit for a notification that only notifies) */
  target?: NotificationTarget
  /** @deprecated shorthand for `target: { kind: 'harness-topic', topicId }` */
  topicId?: number
  /** Optional dedupe key (same key within the coalesce window replaces the toast) */
  dedupeKey?: string
  silent?: boolean
}

/**
 * Normalize plugin input into a click target.
 *
 * `topicId` is the legacy shorthand from the first plugin-notification version and keeps working so
 * that already-published plugins do not lose their click-through.
 */
export function notificationTargetOf(
  input: Pick<PluginNotificationInput, 'target' | 'topicId'>
): NotificationTarget | undefined {
  if (input.target) return input.target
  if (typeof input.topicId === 'number') return { kind: 'harness-topic', topicId: input.topicId }
  return undefined
}

/**
 * Validate a target that came across an untrusted boundary (plugin code).
 *
 * Only the two known shapes are accepted, and a plugin route must be a concrete absolute path —
 * `*` / `:` would let one plugin's notification swallow another plugin's routes.
 */
export function sanitizeNotificationTarget(target: unknown): NotificationTarget | undefined {
  if (!target || typeof target !== 'object') return undefined
  const raw = target as { kind?: unknown; topicId?: unknown; pluginId?: unknown; path?: unknown }
  if (raw.kind === 'harness-topic') {
    return typeof raw.topicId === 'number' && Number.isFinite(raw.topicId)
      ? { kind: 'harness-topic', topicId: raw.topicId }
      : undefined
  }
  if (raw.kind === 'plugin-route') {
    if (typeof raw.pluginId !== 'string' || typeof raw.path !== 'string') return undefined
    if (!raw.path.startsWith('/') || raw.path.includes('*') || raw.path.includes(':'))
      return undefined
    return { kind: 'plugin-route', pluginId: raw.pluginId, path: raw.path }
  }
  return undefined
}
