/**
 * App activity feed: the shell's dynamic "what is running right now" surface.
 *
 * The main process owns the data (one `ActivityCenter`) and pushes a complete snapshot to the
 * renderer. Producers only describe **what** runs, never how it is drawn: every user-facing string
 * is an i18n key plus data parameters, so the renderer can translate the snapshot in either locale.
 */

/** IPC channels of the activity feed. */
export const ACTIVITY_CHANNELS = {
  /** Renderer asks for the current snapshot (invoke). */
  snapshot: 'app-activity:snapshot',
  /** Main pushes a new snapshot (send). */
  changed: 'app-activity:changed',
  /** Renderer confirms it has seen the failed items (invoke); they are removed. */
  acknowledge: 'app-activity:acknowledge'
} as const

export type ActivityKind = 'chat' | 'plugin' | 'evolution' | 'workspace'

export type ActivityState = 'running' | 'failed'

export type ActivityTargetKind = 'topic' | 'plugin' | 'workspace' | 'memory'

/** Summary priority: a failure is always shown first, then this order decides the primary item. */
export const ACTIVITY_KIND_PRIORITY: Readonly<Record<ActivityKind, number>> = {
  chat: 0,
  plugin: 1,
  evolution: 2,
  workspace: 3
}

/** Right-aligned statistic of one activity (already data, not prose). */
export interface ActivityStat {
  readonly key: string
  readonly params?: Readonly<Record<string, string | number>>
}

export interface ActivityProgress {
  readonly current: number
  readonly total: number
}

export interface ActivityTarget {
  readonly kind: ActivityTargetKind
  readonly id?: string
}

/** One running (or failed) activity. */
export interface ActivityItem {
  readonly id: string
  readonly kind: ActivityKind
  readonly state: ActivityState
  /** i18n key, e.g. `activity.chat.title` (defined in both shell locale files). */
  readonly titleKey: string
  /** Data interpolated into the title (topic snippet, plugin id). */
  readonly params?: Readonly<Record<string, string | number>>
  /** Optional statistic for the right edge; without it the renderer shows elapsed time. */
  readonly stat?: ActivityStat
  /** Optional known progress; the renderer draws a 2px bar. */
  readonly progress?: ActivityProgress
  readonly startedAt: number
  readonly updatedAt: number
  readonly target?: ActivityTarget
}

/** Complete feed state; `revision` only grows. */
export interface ActivitySnapshot {
  readonly revision: number
  readonly items: readonly ActivityItem[]
}

/** Surface exposed by the preload bridge as `window.api.activity`. */
export interface ActivityApi {
  getSnapshot(): Promise<ActivitySnapshot>
  acknowledgeFailures(): Promise<void>
  onChanged(listener: (snapshot: ActivitySnapshot) => void): () => void
}

/** Bounds shared by the center and the UI. */
export const ACTIVITY_LIMITS = {
  /** More than this many concurrent activities is treated as a leak: the oldest is dropped. */
  maxItems: 20,
  /** A failed activity disappears after this long if the panel is never opened. */
  failedTtlMs: 10 * 60 * 1000,
  /** A running activity with no update for this long is considered abandoned. */
  staleTtlMs: 30 * 60 * 1000,
  /** Trailing coalescing window for renderer pushes. */
  emitIntervalMs: 150
} as const
