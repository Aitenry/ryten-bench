/**
 * `ActivityCenter` — the main-process source of truth for the shell activity feed.
 *
 * Producers (`harness-start-stream`, plugin install/uninstall, the embedding indexer, the evolution
 * reviewer) announce work here; the renderer only receives immutable snapshots. The class is
 * Electron-free and clock-injectable so the unit tests run in plain Node.
 *
 * Rules:
 * - one item per `id` (a producer updating the same work keeps its `startedAt`);
 * - `done()` removes the item immediately, `fail()` keeps it until acknowledged or `failedTtlMs`;
 * - snapshots are coalesced (`emitIntervalMs`) and carry a monotonically increasing `revision`;
 * - a leaked running item (no update for `staleTtlMs`) and over-capacity items are dropped here.
 */
import {
  ACTIVITY_KIND_PRIORITY,
  ACTIVITY_LIMITS,
  type ActivityItem,
  type ActivityKind,
  type ActivityProgress,
  type ActivitySnapshot,
  type ActivityStat,
  type ActivityTarget
} from '../../shared/activity.ts'

export interface ActivityStart {
  /** Stable id; a second `begin` with the same id updates the existing item. */
  readonly id?: string
  readonly kind: ActivityKind
  readonly titleKey: string
  readonly params?: Readonly<Record<string, string | number>>
  readonly stat?: ActivityStat
  readonly progress?: ActivityProgress
  readonly target?: ActivityTarget
}

export interface ActivityPatch {
  readonly titleKey?: string
  readonly params?: Readonly<Record<string, string | number>>
  /** `null` clears the statistic. */
  readonly stat?: ActivityStat | null
  /** `null` clears the progress bar. */
  readonly progress?: ActivityProgress | null
  readonly target?: ActivityTarget
}

export interface ActivityHandle {
  readonly id: string
  update(patch: ActivityPatch): void
  done(): void
  fail(): void
}

export interface ActivityCenterOptions {
  readonly now?: () => number
  readonly emitIntervalMs?: number
}

function sortItems(items: ActivityItem[]): ActivityItem[] {
  return items.sort((a, b) => {
    if (a.state !== b.state) return a.state === 'failed' ? -1 : 1
    const byKind = ACTIVITY_KIND_PRIORITY[a.kind] - ACTIVITY_KIND_PRIORITY[b.kind]
    if (byKind !== 0) return byKind
    return b.updatedAt - a.updatedAt
  })
}

export class ActivityCenter {
  private readonly items = new Map<string, ActivityItem>()
  /** Epoch ms when each failed item was marked, used by the TTL sweep. */
  private readonly failedAt = new Map<string, number>()
  private readonly listeners = new Set<(snapshot: ActivitySnapshot) => void>()
  private readonly now: () => number
  private readonly emitIntervalMs: number
  private revision = 0
  private emitTimer: ReturnType<typeof setTimeout> | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private generatedIds = 0

  constructor(options: ActivityCenterOptions = {}) {
    this.now = options.now ?? Date.now
    this.emitIntervalMs = options.emitIntervalMs ?? ACTIVITY_LIMITS.emitIntervalMs
    // Keeps abandoned items from living forever even when the renderer never asks for a snapshot.
    this.sweepTimer = setInterval(() => this.sweep(), 60_000)
    this.sweepTimer.unref?.()
  }

  begin(input: ActivityStart): ActivityHandle {
    const id = input.id ?? `activity-${++this.generatedIds}`
    const now = this.now()
    const existing = this.items.get(id)
    const item: ActivityItem = {
      id,
      kind: input.kind,
      state: 'running',
      titleKey: input.titleKey,
      ...(input.params ? { params: input.params } : {}),
      ...(input.stat ? { stat: input.stat } : {}),
      ...(input.progress ? { progress: input.progress } : {}),
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
      ...(input.target
        ? { target: input.target }
        : existing?.target
          ? { target: existing.target }
          : {})
    }
    this.items.set(id, item)
    this.failedAt.delete(id)
    this.enforceCapacity()
    this.emitSoon()
    return this.handle(id)
  }

  update(id: string, patch: ActivityPatch): void {
    const existing = this.items.get(id)
    if (!existing) return
    const stat =
      patch.stat === undefined ? existing.stat : patch.stat === null ? undefined : patch.stat
    const progress =
      patch.progress === undefined
        ? existing.progress
        : patch.progress === null
          ? undefined
          : patch.progress
    const params = patch.params ?? existing.params
    const target = patch.target ?? existing.target
    // Rebuild the item instead of spreading the old one: a `null` patch has to *remove* the field,
    // and object spread would keep the previous value.
    const next: ActivityItem = {
      id: existing.id,
      kind: existing.kind,
      state: existing.state,
      titleKey: patch.titleKey ?? existing.titleKey,
      ...(params ? { params } : {}),
      ...(stat ? { stat } : {}),
      ...(progress ? { progress } : {}),
      startedAt: existing.startedAt,
      updatedAt: this.now(),
      ...(target ? { target } : {})
    }
    this.items.set(id, next)
    this.emitSoon()
  }

  done(id: string): void {
    if (!this.items.delete(id)) return
    this.failedAt.delete(id)
    this.emitSoon()
  }

  fail(id: string): void {
    const existing = this.items.get(id)
    if (!existing) return
    this.items.set(id, { ...existing, state: 'failed', updatedAt: this.now() })
    this.failedAt.set(id, this.now())
    this.emitSoon()
  }

  /** Removes the failed items after the panel has been opened; running items are untouched. */
  acknowledgeFailures(): void {
    let changed = false
    for (const item of [...this.items.values()]) {
      if (item.state !== 'failed') continue
      this.items.delete(item.id)
      this.failedAt.delete(item.id)
      changed = true
    }
    if (changed) this.emitSoon()
  }

  /** Drops every item (account/profile switch, shutdown). */
  clear(): void {
    if (this.items.size === 0) return
    this.items.clear()
    this.failedAt.clear()
    this.emitSoon()
  }

  getSnapshot(): ActivitySnapshot {
    this.sweep()
    const items = sortItems([...this.items.values()])
    return { revision: this.revision, items }
  }

  subscribe(listener: (snapshot: ActivitySnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Removes failed items past their TTL and running items that stopped updating. */
  sweep(): void {
    const now = this.now()
    let changed = false
    for (const item of [...this.items.values()]) {
      const failedAt = this.failedAt.get(item.id)
      if (item.state === 'failed' && failedAt !== undefined) {
        if (now - failedAt > ACTIVITY_LIMITS.failedTtlMs) {
          this.items.delete(item.id)
          this.failedAt.delete(item.id)
          changed = true
        }
        continue
      }
      if (now - item.updatedAt > ACTIVITY_LIMITS.staleTtlMs) {
        this.items.delete(item.id)
        changed = true
      }
    }
    if (changed) this.emitSoon()
  }

  /** Stops the internal timers (tests / process teardown). */
  dispose(): void {
    if (this.emitTimer) clearTimeout(this.emitTimer)
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.emitTimer = null
    this.sweepTimer = null
    this.listeners.clear()
  }

  private handle(id: string): ActivityHandle {
    return {
      id,
      update: (patch) => this.update(id, patch),
      done: () => this.done(id),
      fail: () => this.fail(id)
    }
  }

  /** Drops the least recently updated item when the feed exceeds its bound. */
  private enforceCapacity(): void {
    while (this.items.size > ACTIVITY_LIMITS.maxItems) {
      let oldest: ActivityItem | null = null
      for (const item of this.items.values()) {
        if (item.state === 'failed') continue
        if (!oldest || item.updatedAt < oldest.updatedAt) oldest = item
      }
      if (!oldest) return
      this.items.delete(oldest.id)
    }
  }

  private emitSoon(): void {
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      this.revision += 1
      const snapshot: ActivitySnapshot = {
        revision: this.revision,
        items: sortItems([...this.items.values()])
      }
      for (const listener of this.listeners) {
        try {
          listener(snapshot)
        } catch {
          // A renderer bridge that throws must not stop the other listeners.
        }
      }
    }, this.emitIntervalMs)
    this.emitTimer.unref?.()
  }
}
