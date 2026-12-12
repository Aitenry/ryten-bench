/**
 * Lock-screen numbers shared by the main process and the settings UI.
 *
 * The auto-lock durations are a **finite enum**, not arbitrary numbers: the settings page offers
 * only these values and the main process accepts only these, so a hand-edited settings file with
 * something like `autoLockMinutes: 0.0001` cannot lock the UI out. Keeping the enum in `shared`
 * makes the dropdown and the validator consume the same list; previously the renderer repeated the
 * four values and a fifth tier added in main would have been invisible in the UI.
 */

/** Auto-lock duration (minutes) on first write / when unset. */
export const DEFAULT_AUTO_LOCK_MINUTES = 5

/** Auto-lock durations (minutes) offered on the settings page; 0 = disable auto-lock. */
export const AUTO_LOCK_MINUTES_OPTIONS = [0, 1, 5, 15, 30] as const

export type AutoLockMinutes = (typeof AUTO_LOCK_MINUTES_OPTIONS)[number]

/** Whether this is a valid auto-lock duration. */
export function isAutoLockMinutes(value: unknown): value is AutoLockMinutes {
  return (
    typeof value === 'number' && (AUTO_LOCK_MINUTES_OPTIONS as readonly number[]).includes(value)
  )
}
