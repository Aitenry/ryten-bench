import type {
  NotificationActivity,
  NotificationKind,
  NotificationPreferences,
  NotificationTarget
} from '../../shared/notifications'

/**
 * Main-process notification center: turns an attention event into **one** OS notification.
 *
 * Why a separate center instead of calling `new Notification()` at each emit point:
 * - the "should this bother the user" decision is policy (window focused? master/per-kind switch,
 *   minimize/hide) and must be the same for host events and plugin calls;
 * - the same attention event can be raised several times in a row (a question resolving and the
 *   next one of the same turn, a goal round chain), so toasts are coalesced by key;
 * - the presenter is injected, so the policy/coalescing can be unit-tested without Electron.
 *
 * This module is deliberately **pure** (no electron / database imports): the emit sites pass the
 * already-localized title/body, and `index.ts` wires the default presenter + window activity.
 */

/** A notification currently on screen (returned by the presenter) */
export interface NotificationToast {
  onClick(callback: () => void): void
  close(): void
}

/** OS-notification presenter (Electron in production, a fake in tests) */
export interface NotificationPresenter {
  present(input: { title: string; body: string; silent?: boolean }): NotificationToast
}

/** One attention event to raise (already localized) */
export interface NotificationRequest {
  kind: NotificationKind
  title: string
  body: string
  /** Where a click should land (omit for a notification that only notifies) */
  target?: NotificationTarget
  /** Coalescing key: a newer notification with the same key replaces the older toast */
  dedupeKey?: string
  silent?: boolean
}

export interface NotificationCenterDeps {
  activity: () => NotificationActivity
  preferences: () => NotificationPreferences
  presenter: NotificationPresenter
  /** Click handler: restore/focus the window and (optionally) open `topicId` (wired in index.ts) */
  onActivate?: (request: NotificationRequest) => void
  /**
   * Pure policy function (shared/notifications `shouldNotify`). Injected instead of imported so this
   * module has **no runtime imports** and the coalescing logic can be unit-tested in plain Node.
   */
  shouldNotify: (
    activity: NotificationActivity,
    preferences: NotificationPreferences,
    kind: NotificationKind
  ) => boolean
  now?: () => number
  dedupeWindowMs?: number
}

interface LiveToast {
  at: number
  toast: NotificationToast
}

export interface NotificationRequestEvent {
  request: NotificationRequest
  /** True when a toast was actually presented; false when policy/dedupe suppressed it. */
  delivered: boolean
  /** Coalescing key used by the center (available even when the toast was suppressed). */
  dedupeKey: string
}

export type NotificationRequestListener = (event: NotificationRequestEvent) => void

export class NotificationCenter {
  private deps: NotificationCenterDeps
  private readonly live = new Map<string, LiveToast>()
  private readonly requestListeners = new Set<NotificationRequestListener>()

  constructor(deps: NotificationCenterDeps) {
    this.deps = deps
  }

  /**
   * Observe every notification request, delivered or suppressed.
   *
   * The desktop pet uses this to mirror attention events without duplicating the notification
   * policy. Returns an unsubscribe function.
   */
  onRequest(listener: NotificationRequestListener): () => void {
    this.requestListeners.add(listener)
    return () => this.requestListeners.delete(listener)
  }

  private emitRequest(
    request: NotificationRequest,
    delivered: boolean,
    dedupeKey: string
  ): void {
    for (const listener of this.requestListeners) {
      try {
        listener({ request, delivered, dedupeKey })
      } catch (err) {
        // A pet/UI listener must never break the notification that the host operation needs.
        console.warn('[notifications] Request listener failed:', err)
      }
    }
  }

  /** Replace the injected dependencies (used once at startup when the window exists) */
  configure(deps: NotificationCenterDeps): void {
    this.deps = deps
  }

  /**
   * Raise one notification. Returns whether a toast was shown (policy said yes and the presenter
   * accepted it); never throws — a failing OS notification must not affect the host operation that
   * needed the user's attention.
   */
  notify(request: NotificationRequest): boolean {
    try {
      const now = this.deps.now?.() ?? Date.now()
      const windowMs = this.deps.dedupeWindowMs ?? 8000
      const key =
        request.dedupeKey ??
        `${request.kind}:${request.target?.kind === 'harness-topic' ? request.target.topicId : ''}:${request.title}:${request.body}`
      if (!this.deps.shouldNotify(this.deps.activity(), this.deps.preferences(), request.kind)) {
        this.emitRequest(request, false, key)
        return false
      }
      // Prune stale entries: a closed toast must not be closed twice, and an old key must not
      // suppress a genuinely new event.
      for (const [entryKey, entry] of [...this.live]) {
        if (now - entry.at >= windowMs) {
          entry.toast.close()
          this.live.delete(entryKey)
        }
      }
      const previous = this.live.get(key)
      if (previous) {
        // Coalesce: replace the visible toast instead of stacking duplicates.
        previous.toast.close()
        this.live.delete(key)
      }
      const toast = this.deps.presenter.present({
        title: request.title,
        body: request.body,
        silent: request.silent
      })
      toast.onClick(() => {
        this.live.delete(key)
        try {
          this.deps.onActivate?.(request)
        } catch (err) {
          console.warn('[notifications] Activate handler failed:', err)
        }
      })
      this.live.set(key, { at: now, toast })
      this.emitRequest(request, true, key)
      return true
    } catch (err) {
      console.warn('[notifications] Failed to present notification (ignored):', err)
      return false
    }
  }

  /** Close every visible toast (shutdown / tests) */
  dispose(): void {
    for (const { toast } of this.live.values()) {
      try {
        toast.close()
      } catch {
        // A failed close on shutdown is irrelevant
      }
    }
    this.live.clear()
  }
}
