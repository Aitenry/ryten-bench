import type { CSSProperties } from 'react'

/**
 * Shared visual contract for right-column panel tabs (browser panel, workspace file tabs and
 * terminal session tabs): one rounded 30px tab in the shared panel top bar.
 */
export interface RightPanelTabTheme {
  isDarkMode: boolean
  colorBgContainer: string
  colorText: string
  colorTextSecondary: string
  colorBorderSecondary: string
}

/** Tab button: rounded 8px, 30px tall, active tab connected to the panel surface by a hairline */
export function rightPanelTabStyle(
  theme: RightPanelTabTheme,
  active: boolean,
  options: { maxWidth?: number } = {}
): CSSProperties {
  const maxWidth = options.maxWidth ?? 140
  return {
    gap: 5,
    flex: '0 1 auto',
    minWidth: 64,
    maxWidth,
    height: 30,
    margin: 0,
    padding: '0 7px 0 8px',
    fontSize: 11.5,
    color: active ? theme.colorText : theme.colorTextSecondary,
    background: active
      ? theme.colorBgContainer
      : theme.isDarkMode
        ? 'rgba(255,255,255,.045)'
        : 'rgba(0,0,0,.045)',
    borderRadius: 8,
    border: `1px solid ${active ? theme.colorBorderSecondary : 'transparent'}`,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    transition: 'background .12s ease'
  }
}

/** 16px close glyph hit area inside a tab */
export function rightPanelTabCloseStyle(color: string): CSSProperties {
  return {
    width: 16,
    height: 16,
    flex: '0 0 auto',
    display: 'grid',
    placeItems: 'center',
    borderRadius: 4,
    color,
    fontSize: 10
  }
}

/** 26px square icon button in the panel top bar (new tab / new local terminal) */
export function rightPanelIconButtonStyle(color: string, marginLeft = 0): CSSProperties {
  return {
    width: 26,
    height: 26,
    flex: '0 0 auto',
    border: 'none',
    borderRadius: 7,
    background: 'transparent',
    color,
    cursor: 'pointer',
    display: 'grid',
    placeItems: 'center',
    ...(marginLeft ? { marginLeft } : {})
  }
}
