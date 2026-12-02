/**
 * Small display formatters for the Data Platform area.
 *
 * Local on purpose: the existing `formatBytes` helper lives in the connected Lattice module, and
 * the data area must not import Lattice code (the pristine bundle must stay free of it).
 */
import dayjs from 'dayjs'

/** Placeholder for an absent / invalid value (a symbol, not UI copy). */
const EMPTY = '—'

const BYTE_UNITS = ['KB', 'MB', 'GB', 'TB', 'PB'] as const

/** Human-readable byte count: `0 B`, `320 B`, `1.4 KB`, `12 MB`. */
export function formatByteSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return EMPTY
  if (!Number.isFinite(bytes) || bytes < 0) return EMPTY
  if (bytes < 1024) return `${Math.round(bytes)} B`
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  const digits = value < 10 ? 1 : 0
  return `${value.toFixed(digits)} ${BYTE_UNITS[unitIndex]}`
}

/** Local `YYYY-MM-DD HH:mm` rendering of an ISO timestamp; invalid input renders the placeholder. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return EMPTY
  const value = dayjs(iso)
  return value.isValid() ? value.format('YYYY-MM-DD HH:mm') : EMPTY
}

/** Local `YYYY-MM-DD HH:mm` rendering of an epoch-millisecond timestamp (scheduler state). */
export function formatEpochTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return EMPTY
  const value = dayjs(ms)
  return value.isValid() ? value.format('YYYY-MM-DD HH:mm') : EMPTY
}

/** Plain integer rendering; invalid input renders the placeholder. */
export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY
  return String(Math.round(value))
}
