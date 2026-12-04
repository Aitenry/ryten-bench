/**
 * Pure helpers of the shell activity dock (no React, no Electron): the unit tests pin the summary
 * rules and the time formatting without rendering the app.
 */
import {
  ACTIVITY_KIND_PRIORITY,
  type ActivityItem,
  type ActivityProgress
} from '../../../../../../shared/activity.ts'

/** Failure always wins; otherwise the fixed kind priority, then the most recently updated. */
export function pickPrimaryActivity(items: readonly ActivityItem[]): ActivityItem | null {
  if (items.length === 0) return null
  const failed = items.filter((item) => item.state === 'failed')
  const pool = failed.length > 0 ? failed : items
  return [...pool].sort((a, b) => {
    const byState = Number(a.state === 'failed') - Number(b.state === 'failed')
    if (byState !== 0) return byState
    const byKind = ACTIVITY_KIND_PRIORITY[a.kind] - ACTIVITY_KIND_PRIORITY[b.kind]
    if (byKind !== 0) return byKind
    return b.updatedAt - a.updatedAt
  })[0]
}

/** `12s`, `4m 20s`, `1h 05m`; never negative, never localized words (the shell stays compact). */
export function formatElapsed(startedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes < 60) return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** 0–100 integer, clamped; `null` when the total is unknown or not positive. */
export function progressPercent(progress: ActivityProgress | undefined): number | null {
  if (!progress || !Number.isFinite(progress.total) || progress.total <= 0) return null
  const ratio = progress.current / progress.total
  return Math.min(100, Math.max(0, Math.round(ratio * 100)))
}
