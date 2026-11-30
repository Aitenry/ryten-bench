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
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...base, kinds: { ...base.kinds } }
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
      typeof source.onlyWhenInactive === 'boolean' ? source.onlyWhenInactive : base.onlyWhenInactive,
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

/** Main → renderer event used by a notification click: focus the window and open that session */
export const NOTIFICATION_OPEN_TOPIC_CHANNEL = 'harness:harness-open-topic'

/** Input a plugin may pass to the host notification API */
export interface PluginNotificationInput {
  title: string
  body: string
  /** Optional target session; clicking focuses the window and opens it */
  topicId?: number
  /** Optional dedupe key (same key within the coalesce window replaces the toast) */
  dedupeKey?: string
  silent?: boolean
}
