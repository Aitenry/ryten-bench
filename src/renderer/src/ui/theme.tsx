import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo } from 'react'
import { App as AntdApp, ConfigProvider, theme as antdTheme } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import enUS from 'antd/locale/en_US'
import { useLanguage } from '@renderer/hooks/useLanguage'
import {
  buildAntdTheme,
  getDesignTokens,
  UI_TOKEN_CSS,
  type DesignTokens,
  type ThemeMode
} from './tokens'

/**
 * The design-system provider.
 *
 * Responsibilities:
 * 1. Feed the neutral/compact seed tokens to ant-design's engine (the behavior layer behind the
 *    adaptors still in `ui/components`).
 * 2. Expose the computed token map to app code (`useToken`), replacing `theme.useToken()`.
 * 3. Emit the `--rb-*` custom properties (`UI_TOKEN_CSS`) once and mark the document root so the
 *    stylesheet in `ui.css` can restyle both in-tree and portalled elements.
 * 4. Provide the antd App context (`message` / `modal` / `notification`) used by 35 files.
 *
 * The provider is mounted by `contexts/ThemeContext.tsx`, which keeps owning the persisted theme
 * mode; this file never reads or writes settings.
 */

interface UiTokenContextValue {
  mode: ThemeMode
  token: DesignTokens
}

const UiTokenContext = createContext<UiTokenContextValue | null>(null)

/** Mark `<body>` once, before React renders, so portal roots (message, dropdown, modal) match. */
export function installUiRootClass(): void {
  if (typeof document === 'undefined') return
  document.body.classList.add('rb-ui')
}

export interface UiProviderProps {
  mode: ThemeMode
  children: React.ReactNode
}

export const UiProvider: React.FC<UiProviderProps> = ({ mode, children }) => {
  const { language } = useLanguage()
  const themeConfig = useMemo(() => buildAntdTheme(mode), [mode])
  const contextValue = useMemo<UiTokenContextValue>(
    () => ({ mode, token: getDesignTokens(mode) }),
    [mode]
  )

  // The `<html class="dark">` toggle is owned by the theme context; this effect only records the
  // resolved mode for CSS/debug hooks (`[data-rb-theme]`).
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    document.documentElement.dataset.rbTheme = mode
    document.body.classList.add('rb-ui')
  }, [mode])

  // Keep Electron's native overlay in sync when the mode flips without a full remount.
  useEffect(() => {
    if (typeof document === 'undefined') return
    document.documentElement.style.colorScheme = mode
  }, [mode])

  return (
    <ConfigProvider
      locale={language === 'en-US' ? enUS : zhCN}
      theme={themeConfig}
      getPopupContainer={() => document.body}
      modal={{ centered: true }}
    >
      <style id="rb-ui-tokens" dangerouslySetInnerHTML={{ __html: UI_TOKEN_CSS }} />
      <AntdApp message={{ top: 44 }}>
        <UiTokenContext.Provider value={contextValue}>{children}</UiTokenContext.Provider>
      </AntdApp>
    </ConfigProvider>
  )
}

/**
 * Token hook with the same call shape as `theme.useToken()` from ant-design.
 *
 * App code only reads `.token` (verified across the 100 call sites); the return type therefore
 * exposes exactly that. Returning the full antd result would require a second antd theme context
 * and reintroduce the coupling this layer removes.
 */
export function useToken(): { token: DesignTokens } {
  const context = useContext(UiTokenContext)
  // Defensive fallback: a component rendered outside the provider (tests, isolated previews)
  // still gets the light tokens instead of throwing.
  return context ? { token: context.token } : { token: getDesignTokens('light') }
}

/** The `theme` facade that replaces `import { theme } from 'antd'` at call sites. */
export const theme = {
  useToken,
  getDesignToken: antdTheme.getDesignToken,
  defaultAlgorithm: antdTheme.defaultAlgorithm,
  darkAlgorithm: antdTheme.darkAlgorithm
}

export type { ThemeMode }
export { getDesignTokens, buildAntdTheme }
