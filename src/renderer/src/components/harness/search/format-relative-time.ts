import type { TFunction } from 'i18next'

/**
 * Relative conversation time: just now / 12 minutes / 3 hours / 1 day / Sep 10.
 * Non-component function: the caller passes the translation function `t`.
 *
 * Shared by the conversation rows and the centred search result rows so both show exactly the
 * same time label.
 */
export function formatRelativeTime(t: TFunction, value: string | null): string {
  if (!value) return ''
  const then = new Date(value).getTime()
  if (!Number.isFinite(then)) return ''
  const now = Date.now()
  const diff = Math.max(0, now - then)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour

  if (diff < minute) return t('harness.sidebar.timeJustNow')
  if (diff < hour) return t('harness.sidebar.timeMinutes', { count: Math.floor(diff / minute) })
  if (diff < day) return t('harness.sidebar.timeHours', { count: Math.floor(diff / hour) })
  if (diff < 7 * day) return t('harness.sidebar.timeDays', { count: Math.floor(diff / day) })

  const d = new Date(then)
  const nowDate = new Date(now)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return d.getFullYear() === nowDate.getFullYear()
    ? t('harness.sidebar.timeDate', { month: mm, day: dd })
    : t('harness.sidebar.timeFullDate', { year: d.getFullYear(), month: mm, day: dd })
}
