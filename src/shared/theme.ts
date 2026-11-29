/**
 * Theme resolution shared by the main process, the preload bridge and the renderer.
 *
 * Why this lives in `shared/`: the startup splash used to read the theme asynchronously *after*
 * the first paint (an effect, which additionally waited for the database to initialize), so a
 * user who saved the dark theme still saw the light/daytime splash first and then a flip to dark.
 * The main process now resolves the saved mode before creating the window and hands the result to
 * the preload, which means both sides must agree on the "auto" rule. Keeping one implementation
 * here prevents the main / renderer falling out of sync.
 */

export type ThemeModeValue = 'light' | 'dark' | 'auto'
export type EffectiveTheme = 'light' | 'dark'

/** Auto mode: 6:00 (inclusive) – 18:00 (exclusive) is the light theme, the rest is dark */
export const AUTO_THEME_DAY_START_HOUR = 6
export const AUTO_THEME_DAY_END_HOUR = 18

/** Narrow an arbitrary stored value to a valid theme mode */
export function isThemeMode(value: unknown): value is ThemeModeValue {
  return value === 'light' || value === 'dark' || value === 'auto'
}

/** Stored settings may be missing or hold an old/invalid value: fall back to "auto" */
export function normalizeThemeMode(value: unknown): ThemeModeValue {
  return isThemeMode(value) ? value : 'auto'
}

/**
 * Resolve the mode the UI should actually paint.
 *
 * `now` is injectable so the rule is testable without faking the clock globally.
 */
export function resolveThemeMode(mode: unknown, now: Date = new Date()): EffectiveTheme {
  if (mode === 'light' || mode === 'dark') return mode
  const hour = now.getHours()
  return hour >= AUTO_THEME_DAY_START_HOUR && hour < AUTO_THEME_DAY_END_HOUR ? 'light' : 'dark'
}
