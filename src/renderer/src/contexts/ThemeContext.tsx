import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo } from 'react'
import type { ThemeMode } from '@renderer/types/settings'
import { normalizeThemeMode, resolveThemeMode, type EffectiveTheme } from '@shared/theme'
import { UiProvider } from '@renderer/ui'
import { ThemeContext, type ThemeContextType } from './ThemeContextCore'

/**
 * Theme state owner.
 *
 * This file owns **state and persistence only**; the visual layer lives in `@renderer/ui`
 * (`UiProvider`): neutral primary buttons, compact geometry, the `--rb-*` tokens and the antd
 * ConfigProvider that feeds the behaviour layer. Keeping the two apart means the persisted
 * mode (settings IPC + preload seed) can change without touching the design system, and the
 * design system can be restyled without touching persistence.
 *
 * The initial mode is resolved **synchronously from the preload seed** before the first render:
 * the main process resolves the saved theme before creating the window, so there is no
 * "light first, then dark" flash frame. The time-based `auto` rule is only a fallback for
 * environments without the preload bridge.
 */
const getInitialTheme = (): { mode: ThemeMode; effective: EffectiveTheme } => {
  try {
    const seeded = window.api?.systemSettings?.initialTheme
    if (seeded) {
      return {
        mode: normalizeThemeMode(seeded.mode),
        effective: seeded.effective === 'dark' ? 'dark' : 'light'
      }
    }
  } catch {
    // Bridge unavailable: use the defaults below
  }
  return { mode: 'auto', effective: resolveThemeMode('auto') }
}

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [initialTheme] = useState(getInitialTheme)
  const [themeMode, setThemeModeState] = useState<ThemeMode>(initialTheme.mode)
  const [effectiveTheme, setEffectiveTheme] = useState<EffectiveTheme>(initialTheme.effective)

  // Reconcile with the persisted settings on mount (async; the first paint already used the
  // preload seed above, so this must not be the only source of truth)
  useEffect(() => {
    const loadTheme = async (): Promise<void> => {
      try {
        const settings = await window.api.systemSettings.getAll()
        const savedTheme = settings.theme as ThemeMode | undefined
        const mode = normalizeThemeMode(savedTheme)
        setThemeModeState(mode)
        setEffectiveTheme(resolveThemeMode(mode))
      } catch {
        // Fall back to the seeded/default theme when loading fails
      }
    }
    loadTheme()
  }, [])

  // Auto mode: refresh the effective theme once per minute based on the time
  useEffect(() => {
    if (themeMode !== 'auto') return
    setEffectiveTheme(resolveThemeMode('auto'))
    const interval = setInterval(() => {
      setEffectiveTheme(resolveThemeMode('auto'))
    }, 60_000)
    return () => clearInterval(interval)
  }, [themeMode])

  // Sync Tailwind v4's dark class onto the document root element. The design-system token
  // block in `ui.css` keys off the same class, so both halves switch in one commit.
  //
  // `useLayoutEffect`, not `useEffect`: the `--rb-*` variables live under `.dark`, so applying the
  // class after paint would flash the light token block for one frame on a dark start. The
  // preload seed already resolved the mode synchronously, so this runs before the first paint.
  const isDark = effectiveTheme === 'dark'
  useLayoutEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
  }, [isDark])

  /**
   * Switch theme: commit React state in one go (the whole tree switches together); persistence is
   * done asynchronously and does not block the UI.
   *
   * The system button strip on the right of the title bar (Window Controls Overlay) is sent the new
   * colors by ShellTitleBar in useLayoutEffect, **before paint**—so it recolors in the same frame
   * as the UI. Do not change shell CSS variables earlier or delay the React commit: that splits the
   * UI into "shell changes first, content later", leaving half a theme for a few hundred
   * milliseconds, which looks even worse (user 2026-11-19: "it's getting worse the more you edit").
   */
  const setThemeMode = useCallback(async (mode: ThemeMode): Promise<void> => {
    const next = resolveThemeMode(mode)
    setThemeModeState(mode)
    setEffectiveTheme(next)
    try {
      await window.api.systemSettings.update({ theme: mode })
    } catch {
      // Handle silently
    }
  }, [])

  const contextValue = useMemo<ThemeContextType>(
    () => ({
      themeMode,
      effectiveTheme,
      setThemeMode
    }),
    [themeMode, effectiveTheme, setThemeMode]
  )

  /**
   * `UiProvider` owns the locale (it reads the active language itself) and the whole design
   * system, so switching a language or a theme mode never remounts the app tree.
   */
  return (
    <ThemeContext.Provider value={contextValue}>
      <UiProvider mode={isDark ? 'dark' : 'light'}>{children}</UiProvider>
    </ThemeContext.Provider>
  )
}
