import { theme as antdTheme } from 'antd'
import type { ThemeConfig } from 'antd'

/**
 * RytenBench design tokens — the single source of truth for the app's visual language.
 *
 * This module is the only place that decides **seed values** (radius, control height, typography,
 * borders, shadows, neutral primary). Everything downstream derives from it:
 *
 * - `buildAntdTheme()` feeds antd's own CSS-in-JS engine (the behavior layer behind the adaptors);
 * - `getDesignTokens()` exposes the same computed token map to app code through `useToken()`;
 * - `buildTokenCss()` emits the `--rb-*` custom properties consumed by `styles/ui.css`.
 *
 * Why antd's derivation is reused: app code reads 45 token keys in ~100 files and relies on antd's
 * color math (`colorFillTertiary` = text color at 8% alpha in dark mode, etc.). Re-implementing
 * that derivation would risk silent contrast drift; deriving from our seeds keeps every existing
 * call site exact while the seeds and the CSS layer carry the redesign.
 *
 * Tokens are frozen by `tests/ui-design-system.test.mts`: adding a token key requires updating the
 * public contract there, and the CSS variables are checked for every key.
 */

export type ThemeMode = 'light' | 'dark'

/**
 * Neutral inverted primary button.
 *
 * User directive of 2026-11-27: the bright-blue solid primary block was rejected. Primary
 * buttons are the app's "strong" action, so they use the inverted text color instead of a brand
 * hue. This is a *component* token override: the global `colorPrimary` stays the ant-design blue
 * used by links, selection and focus rings, so semantic accents keep working.
 */
const NEUTRAL_PRIMARY_BUTTON: Record<ThemeMode, Record<string, string>> = {
  dark: {
    colorPrimary: '#f2f2f2',
    colorPrimaryHover: '#ffffff',
    colorPrimaryActive: '#d9d9d9',
    primaryColor: '#141414'
  },
  light: {
    colorPrimary: '#1f1f1f',
    colorPrimaryHover: '#000000',
    colorPrimaryActive: '#3d3d3d',
    primaryColor: '#ffffff'
  }
}

/**
 * Neutral interactive accent.
 *
 * User directive of 2026-12-16: blue content accents (links, tags, focus indicators, selection
 * highlights, progress/status elements) read as off-theme next to the gray/white surfaces, so the
 * global interactive accent follows the same neutral palette as the primary button.
 */
const NEUTRAL_ACCENT_TOKENS: Record<ThemeMode, Record<string, string>> = {
  dark: {
    colorPrimary: '#f2f2f2',
    colorPrimaryHover: '#ffffff',
    colorPrimaryActive: '#d9d9d9',
    colorPrimaryBg: '#282828',
    colorPrimaryBgHover: '#323232',
    colorPrimaryBorder: '#3d3d3d',
    colorPrimaryBorderHover: '#565656',
    colorPrimaryText: '#f2f2f2',
    colorPrimaryTextHover: '#ffffff',
    colorPrimaryTextActive: '#d9d9d9',
    colorLink: '#e4e4e4',
    colorLinkHover: '#ffffff',
    colorLinkActive: '#bdbdbd',
    colorInfo: '#a3a3a3'
  },
  light: {
    colorPrimary: '#1f1f1f',
    colorPrimaryHover: '#000000',
    colorPrimaryActive: '#3d3d3d',
    colorPrimaryBg: '#ebebeb',
    colorPrimaryBgHover: '#e2e2e2',
    colorPrimaryBorder: '#d4d4d4',
    colorPrimaryBorderHover: '#bcbcbc',
    colorPrimaryText: '#1f1f1f',
    colorPrimaryTextHover: '#000000',
    colorPrimaryTextActive: '#3d3d3d',
    colorLink: '#1f1f1f',
    colorLinkHover: '#000000',
    colorLinkActive: '#3d3d3d',
    colorInfo: '#525252'
  }
}

/** Hairline borders: the app separates surfaces with 1px lines instead of heavy shadows. */
const BORDER_TOKENS: Record<ThemeMode, Record<string, string>> = {
  dark: {
    colorBorder: 'rgba(255, 255, 255, 0.15)',
    colorBorderSecondary: 'rgba(255, 255, 255, 0.08)',
    colorSplit: 'rgba(255, 255, 255, 0.09)'
  },
  light: {
    colorBorder: 'rgba(17, 17, 19, 0.16)',
    colorBorderSecondary: 'rgba(17, 17, 19, 0.09)',
    colorSplit: 'rgba(17, 17, 19, 0.09)'
  }
}

/** Floating layers get a layered, low-contrast shadow; flat surfaces get none. */
const SHADOW_TOKENS: Record<ThemeMode, Record<string, string>> = {
  dark: {
    boxShadow:
      '0 1px 2px 0 rgba(0, 0, 0, 0.42), 0 12px 32px -8px rgba(0, 0, 0, 0.62), 0 4px 12px -4px rgba(0, 0, 0, 0.4)',
    boxShadowSecondary:
      '0 2px 6px 0 rgba(0, 0, 0, 0.4), 0 18px 44px -12px rgba(0, 0, 0, 0.68)',
    boxShadowTertiary: '0 1px 2px 0 rgba(0, 0, 0, 0.36)'
  },
  light: {
    boxShadow:
      '0 1px 2px 0 rgba(17, 17, 19, 0.05), 0 12px 32px -8px rgba(17, 17, 19, 0.16), 0 4px 12px -4px rgba(17, 17, 19, 0.08)',
    boxShadowSecondary:
      '0 2px 6px 0 rgba(17, 17, 19, 0.06), 0 18px 44px -12px rgba(17, 17, 19, 0.2)',
    boxShadowTertiary: '0 1px 2px 0 rgba(17, 17, 19, 0.06)'
  }
}

/**
 * Geometry and typography seeds.
 *
 * The product UI is denser than ant-design's default: 13px type, 30px controls, 8px radius.
 * Changing these four seeds is the single largest visual change of the redesign, and it is
 * deliberately centralised here.
 */
const GEOMETRY_TOKENS = {
  borderRadius: 8,
  borderRadiusLG: 12,
  borderRadiusSM: 6,
  controlHeight: 30,
  controlHeightSM: 26,
  controlHeightLG: 34,
  fontSize: 13,
  fontSizeSM: 12,
  fontSizeLG: 15,
  lineHeight: 1.55,
  fontFamily:
    "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Arial, sans-serif",
  motionDurationFast: '0.1s',
  motionDurationMid: '0.16s',
  motionDurationSlow: '0.22s',
  wireframe: false
} as const

/**
 * Component-level seeds. Only tokens that antd really exposes for a component belong here;
 * everything else is a structural rule in `styles/ui.css`.
 */
const COMPONENT_TOKENS = (mode: ThemeMode): NonNullable<ThemeConfig['components']> => ({
  Button: {
    ...NEUTRAL_PRIMARY_BUTTON[mode],
    primaryShadow: 'none',
    defaultShadow: 'none',
    dangerShadow: 'none',
    fontWeight: 500,
    contentFontSize: GEOMETRY_TOKENS.fontSize
  },
  Switch: {
    trackHeight: 20,
    trackMinWidth: 36,
    trackHeightSM: 16,
    trackMinWidthSM: 28,
    handleSize: 16,
    handleSizeSM: 12,
    trackPadding: 2
  },
  Slider: {
    railSize: 3,
    handleSize: 12,
    handleSizeHover: 14,
    controlSize: 20,
    dotSize: 4
  },
  Segmented: {
    trackBg: 'rgba(127, 127, 127, 0.1)',
    trackPadding: 2,
    itemSelectedBg: mode === 'dark' ? '#1f1f1f' : '#ffffff',
    itemSelectedColor: mode === 'dark' ? '#f2f2f2' : '#18181b',
    itemColor: mode === 'dark' ? 'rgba(242, 242, 242, 0.65)' : 'rgba(17, 17, 19, 0.65)',
    itemHoverColor: mode === 'dark' ? '#f2f2f2' : '#18181b',
    itemHoverBg: 'rgba(127, 127, 127, 0.08)'
  },
  Tag: {
    defaultBg: 'rgba(127, 127, 127, 0.08)',
    defaultColor: mode === 'dark' ? 'rgba(242, 242, 242, 0.72)' : 'rgba(17, 17, 19, 0.72)'
  },
  Table: {
    headerBg: 'transparent',
    headerColor: mode === 'dark' ? 'rgba(242, 242, 242, 0.45)' : 'rgba(17, 17, 19, 0.45)',
    rowHoverBg: 'rgba(127, 127, 127, 0.06)',
    borderColor: mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : 'rgba(17, 17, 19, 0.09)'
  },
  Tabs: {
    titleFontSize: GEOMETRY_TOKENS.fontSize,
    horizontalItemPadding: '8px 2px',
    horizontalItemGutter: 20,
    inkBarColor: mode === 'dark' ? '#f2f2f2' : '#18181b',
    itemColor: mode === 'dark' ? 'rgba(242, 242, 242, 0.55)' : 'rgba(17, 17, 19, 0.55)',
    itemSelectedColor: mode === 'dark' ? '#f2f2f2' : '#18181b',
    itemHoverColor: mode === 'dark' ? '#f2f2f2' : '#18181b'
  },
  Collapse: {
    headerPadding: '7px 10px',
    contentPadding: '2px 10px 8px',
    headerBg: 'transparent',
    contentBg: 'transparent'
  },
  Modal: {
    titleFontSize: 15,
    titleColor: mode === 'dark' ? '#f2f2f2' : '#18181b',
    contentBg: mode === 'dark' ? '#2c2c2e' : '#ffffff',
    headerBg: mode === 'dark' ? '#2c2c2e' : '#ffffff',
    footerBg: 'transparent'
  },
  Message: {
    contentPadding: '8px 12px',
    contentBg: mode === 'dark' ? '#2c2c2e' : '#ffffff'
  },
  Notification: {
    width: 360
  },
  Card: {
    headerHeight: 40,
    headerFontSize: GEOMETRY_TOKENS.fontSize,
    bodyPadding: 16,
    bodyPaddingSM: 12,
    headerPadding: 16,
    headerPaddingSM: 12
  },
  Form: {
    labelColor: mode === 'dark' ? 'rgba(242, 242, 242, 0.65)' : 'rgba(17, 17, 19, 0.65)',
    labelFontSize: 12,
    itemMarginBottom: 14,
    verticalLabelPadding: '0 0 6px'
  },
  Pagination: {
    itemSize: 28,
    itemSizeSM: 24,
    itemActiveBg: mode === 'dark' ? '#f2f2f2' : '#1f1f1f',
    itemActiveColor: mode === 'dark' ? '#141414' : '#ffffff',
    itemActiveColorHover: mode === 'dark' ? '#141414' : '#ffffff',
    itemBg: 'transparent'
  },
  Alert: {
    defaultPadding: '8px 12px',
    withDescriptionPadding: '10px 14px'
  },
  Progress: {
    lineBorderRadius: 999,
    remainingColor: 'rgba(127, 127, 127, 0.16)'
  },
  Dropdown: {
    paddingBlock: 5
  }
})

/** Build the antd theme configuration for a mode (also used by `getDesignTokens`). */
export function buildAntdTheme(mode: ThemeMode): ThemeConfig {
  const isDark = mode === 'dark'
  return {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      ...GEOMETRY_TOKENS,
      ...NEUTRAL_ACCENT_TOKENS[mode],
      ...BORDER_TOKENS[mode],
      ...SHADOW_TOKENS[mode],
      // Elevated / popup surface: the confirmation card surface (#2c2c2e in dark mode) is the
      // single elevated layer for modals, drawers, popovers and floating panels.
      colorBgElevated: isDark ? '#2c2c2e' : '#ffffff'
    },
    components: COMPONENT_TOKENS(mode)
  }
}

/**
 * Public token contract: every key app code reads. Kept as a literal tuple so the boundary test
 * can assert both directions (code -> tokens and CSS variables -> tokens).
 */
export const DESIGN_TOKEN_KEYS = [
  'colorTextTertiary',
  'colorTextSecondary',
  'colorBorderSecondary',
  'colorText',
  'colorPrimary',
  'colorFillQuaternary',
  'colorFillTertiary',
  'colorError',
  'colorBgContainer',
  'colorPrimaryBg',
  'colorBgElevated',
  'colorSuccess',
  'colorFillSecondary',
  'colorWarning',
  'colorTextQuaternary',
  'borderRadiusLG',
  'colorBorder',
  'colorPrimaryBorder',
  'colorBgLayout',
  'colorErrorBg',
  'boxShadowSecondary',
  'colorWarningBg',
  'colorWarningText',
  'colorSuccessBg',
  'colorErrorText',
  'colorWarningBorder',
  'colorSplit',
  'boxShadowTertiary',
  'colorFill',
  'colorPrimaryText',
  'colorErrorBorder',
  'colorTextHeading',
  'colorSuccessText',
  'fontSize',
  'colorPrimaryBgHover',
  'colorPrimaryBorderHover',
  'colorFillAlter',
  'lineHeight',
  'colorLink',
  'borderRadius',
  'colorSuccessBorder',
  'colorSuccessBgHover',
  'colorSuccessBorderHover',
  'colorPrimaryActive',
  'boxShadow'
] as const

export type DesignTokenKey = (typeof DESIGN_TOKEN_KEYS)[number]

const tokenCache = new Map<ThemeMode, ReturnType<typeof antdTheme.getDesignToken>>()

/** Computed token map for a mode. Memoised: the derivation walks ~535 tokens. */
export function getDesignTokens(mode: ThemeMode): ReturnType<typeof antdTheme.getDesignToken> {
  let cached = tokenCache.get(mode)
  if (!cached) {
    cached = antdTheme.getDesignToken(buildAntdTheme(mode))
    tokenCache.set(mode, cached)
  }
  return cached
}

export type DesignTokens = ReturnType<typeof getDesignTokens>

/**
 * Extra visual constants that are not antd tokens (they describe the redesign itself).
 * Mode-scoped, stable across themes.
 */
const SURFACE_TOKENS: Record<
  ThemeMode,
  {
    controlOn: string
    controlOnHover: string
    controlOnActive: string
    controlOnFg: string
    controlOff: string
    borderStrong: string
    popupBg: string
    tooltipBg: string
    tooltipFg: string
    mask: string
    focusRing: string
    focusRingStrong: string
    skeleton: string
    skeletonHighlight: string
    /** Restored semantic blue for color markers that must stand out from the neutral accent */
    accentBlue: string
    accentBlueBg: string
    accentBlueBorder: string
    /** Risk-confirmation (Modal.confirm) dialog palette; mirrors the shared risk-confirm surface */
    confirmSurface: string
    confirmBorder: string
    confirmTitle: string
    confirmBody: string
    confirmWarning: string
    confirmClose: string
    confirmCancelBorder: string
    confirmCancelText: string
    /** Translucent action-button fills used inside popup windows (confirm / save / delete) */
    actionSurface: string
    actionSurfaceHover: string
    actionSurfaceActive: string
    actionBorder: string
    actionFg: string
    actionHighlight: string
    dangerSurface: string
    dangerSurfaceHover: string
    dangerSurfaceActive: string
    dangerBorder: string
    dangerFg: string
    dangerHighlight: string
    /** Readable danger text / soft hover fill for danger menu rows (both themes) */
    dangerText: string
    dangerTextHover: string
    dangerHoverBg: string
    cancelSurface: string
    cancelSurfaceHover: string
    cancelHighlight: string
  }
> = {
  dark: {
    controlOn: '#f2f2f2',
    controlOnHover: '#ffffff',
    controlOnActive: '#d9d9d9',
    controlOnFg: '#141414',
    controlOff: 'rgba(255, 255, 255, 0.18)',
    borderStrong: 'rgba(255, 255, 255, 0.24)',
    popupBg: '#2c2c2e',
    tooltipBg: '#2c2c2e',
    tooltipFg: '#f2f2f2',
    mask: 'rgba(0, 0, 0, 0.55)',
    focusRing: 'rgba(242, 242, 242, 0.34)',
    focusRingStrong: 'rgba(242, 242, 242, 0.5)',
    skeleton: 'rgba(255, 255, 255, 0.06)',
    skeletonHighlight: 'rgba(255, 255, 255, 0.1)',
    accentBlue: '#1668dc',
    accentBlueBg: '#15325b',
    accentBlueBorder: '#15325b',
    confirmSurface: '#2c2c2e',
    confirmBorder: 'rgba(255, 255, 255, 0.055)',
    confirmTitle: '#f9fafb',
    confirmBody: '#cfd3d6',
    confirmWarning: '#f59e0b',
    confirmClose: '#c9cdd1',
    confirmCancelBorder: 'rgba(255, 255, 255, 0.14)',
    confirmCancelText: '#ececef',
    actionSurface:
      'linear-gradient(180deg, rgba(255, 255, 255, 0.19), rgba(255, 255, 255, 0.10))',
    actionSurfaceHover:
      'linear-gradient(180deg, rgba(255, 255, 255, 0.26), rgba(255, 255, 255, 0.15))',
    actionSurfaceActive:
      'linear-gradient(180deg, rgba(255, 255, 255, 0.22), rgba(255, 255, 255, 0.12))',
    actionBorder: 'rgba(255, 255, 255, 0.17)',
    actionFg: '#ffffff',
    actionHighlight: 'rgba(255, 255, 255, 0.15)',
    dangerSurface:
      'linear-gradient(180deg, rgba(255, 99, 99, 0.56), rgba(214, 58, 61, 0.48))',
    dangerSurfaceHover:
      'linear-gradient(180deg, rgba(255, 104, 104, 0.68), rgba(220, 64, 67, 0.60))',
    dangerSurfaceActive:
      'linear-gradient(180deg, rgba(230, 82, 82, 0.64), rgba(196, 54, 57, 0.58))',
    dangerBorder: 'rgba(255, 138, 138, 0.45)',
    dangerFg: '#ffffff',
    dangerHighlight: 'rgba(255, 255, 255, 0.18)',
    dangerText: '#ff9a9a',
    dangerTextHover: '#ffd0d0',
    dangerHoverBg: 'rgba(255, 99, 99, 0.16)',
    cancelSurface:
      'linear-gradient(180deg, rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0.035))',
    cancelSurfaceHover:
      'linear-gradient(180deg, rgba(255, 255, 255, 0.12), rgba(255, 255, 255, 0.07))',
    cancelHighlight: 'rgba(255, 255, 255, 0.06)'
  },
  light: {
    controlOn: '#1f1f1f',
    controlOnHover: '#000000',
    controlOnActive: '#3d3d3d',
    controlOnFg: '#ffffff',
    controlOff: 'rgba(17, 17, 19, 0.18)',
    borderStrong: 'rgba(17, 17, 19, 0.26)',
    popupBg: '#ffffff',
    tooltipBg: '#ffffff',
    tooltipFg: 'rgba(0, 0, 0, 0.88)',
    mask: 'rgba(17, 17, 19, 0.42)',
    focusRing: 'rgba(17, 17, 19, 0.24)',
    focusRingStrong: 'rgba(17, 17, 19, 0.4)',
    skeleton: 'rgba(17, 17, 19, 0.06)',
    skeletonHighlight: 'rgba(17, 17, 19, 0.1)',
    accentBlue: '#1677ff',
    accentBlueBg: '#e6f4ff',
    accentBlueBorder: '#91caff',
    confirmSurface: '#ffffff',
    confirmBorder: 'rgba(17, 17, 19, 0.08)',
    confirmTitle: '#18181b',
    confirmBody: 'rgba(17, 17, 19, 0.65)',
    confirmWarning: '#d97706',
    confirmClose: 'rgba(17, 17, 19, 0.5)',
    confirmCancelBorder: 'rgba(17, 17, 19, 0.14)',
    confirmCancelText: '#1f1f1f',
    actionSurface: 'linear-gradient(180deg, rgba(17, 17, 19, 0.12), rgba(17, 17, 19, 0.07))',
    actionSurfaceHover: 'linear-gradient(180deg, rgba(17, 17, 19, 0.16), rgba(17, 17, 19, 0.10))',
    actionSurfaceActive: 'linear-gradient(180deg, rgba(17, 17, 19, 0.20), rgba(17, 17, 19, 0.13))',
    actionBorder: 'rgba(17, 17, 19, 0.12)',
    actionFg: '#18181b',
    actionHighlight: 'rgba(255, 255, 255, 0.5)',
    dangerSurface: 'linear-gradient(180deg, rgba(255, 77, 79, 0.18), rgba(255, 77, 79, 0.10))',
    dangerSurfaceHover: 'linear-gradient(180deg, rgba(255, 77, 79, 0.26), rgba(255, 77, 79, 0.16))',
    dangerSurfaceActive: 'linear-gradient(180deg, rgba(255, 77, 79, 0.32), rgba(255, 77, 79, 0.22))',
    dangerBorder: 'rgba(255, 77, 79, 0.36)',
    dangerFg: '#c92a2f',
    dangerHighlight: 'rgba(255, 255, 255, 0.65)',
    dangerText: '#c92a2f',
    dangerTextHover: '#a61f24',
    dangerHoverBg: 'rgba(255, 77, 79, 0.10)',
    cancelSurface: 'linear-gradient(180deg, rgba(17, 17, 19, 0.05), rgba(17, 17, 19, 0.025))',
    cancelSurfaceHover: 'linear-gradient(180deg, rgba(17, 17, 19, 0.09), rgba(17, 17, 19, 0.05))',
    cancelHighlight: 'rgba(255, 255, 255, 0.5)'
  }
}

/**
 * Width of a risk-confirmation dialog (Modal.confirm). Shared by call sites that configure the
 * imperative confirm API and pinned against `ui.css` by the design-system contract test.
 */
export const CONFIRM_DIALOG_WIDTH = 440

/** Map a computed antd token to the CSS custom property the stylesheet reads. */
const CSS_VAR_MAP: Record<string, string> = {
  colorBgLayout: 'bg-layout',
  colorBgContainer: 'bg-container',
  colorBgElevated: 'bg-elevated',
  colorBgSpotlight: 'bg-spotlight',
  colorText: 'text',
  colorTextSecondary: 'text-secondary',
  colorTextTertiary: 'text-tertiary',
  colorTextQuaternary: 'text-quaternary',
  colorTextHeading: 'text-heading',
  colorFill: 'fill',
  colorFillSecondary: 'fill-secondary',
  colorFillTertiary: 'fill-tertiary',
  colorFillQuaternary: 'fill-quaternary',
  colorFillAlter: 'fill-alter',
  colorBorder: 'border',
  colorBorderSecondary: 'border-secondary',
  colorSplit: 'split',
  colorPrimary: 'primary',
  colorPrimaryHover: 'primary-hover',
  colorPrimaryActive: 'primary-active',
  colorPrimaryBg: 'primary-bg',
  colorPrimaryBgHover: 'primary-bg-hover',
  colorPrimaryBorder: 'primary-border',
  colorPrimaryBorderHover: 'primary-border-hover',
  colorPrimaryText: 'primary-text',
  colorSuccess: 'success',
  colorSuccessBg: 'success-bg',
  colorSuccessText: 'success-text',
  colorSuccessBorder: 'success-border',
  colorWarning: 'warning',
  colorWarningBg: 'warning-bg',
  colorWarningText: 'warning-text',
  colorWarningBorder: 'warning-border',
  colorError: 'error',
  colorErrorBg: 'error-bg',
  colorErrorText: 'error-text',
  colorErrorBorder: 'error-border',
  colorInfo: 'info',
  colorLink: 'link',
  borderRadius: 'radius',
  borderRadiusLG: 'radius-lg',
  borderRadiusSM: 'radius-sm',
  fontSize: 'font-size',
  fontSizeSM: 'font-size-sm',
  fontSizeLG: 'font-size-lg',
  lineHeight: 'line-height',
  controlHeight: 'control-height',
  controlHeightSM: 'control-height-sm',
  controlHeightLG: 'control-height-lg',
  motionDurationFast: 'motion-fast',
  motionDurationMid: 'motion-mid',
  motionDurationSlow: 'motion-slow',
  boxShadow: 'shadow',
  boxShadowSecondary: 'shadow-secondary',
  boxShadowTertiary: 'shadow-tertiary'
}

/** antd exposes `colorInfo` but not every alias the stylesheet wants as a variable. */
const EXTRA_VAR_SOURCES: Record<string, (tokens: DesignTokens) => string> = {
  info: (tokens) => tokens.colorInfo
}

const px = (value: string | number): string =>
  typeof value === 'number' ? `${value}px` : String(value)

/** Build the `--rb-*` custom properties for one mode. */
function tokenVars(mode: ThemeMode): string {
  const tokens = getDesignTokens(mode)
  const record = tokens as unknown as Record<string, string | number>
  const lines: string[] = []
  for (const [tokenKey, varName] of Object.entries(CSS_VAR_MAP)) {
    const value = record[tokenKey]
    if (value === undefined) continue
    lines.push(`  --rb-${varName}: ${typeof value === 'number' ? px(value) : value};`)
  }
  for (const [varName, read] of Object.entries(EXTRA_VAR_SOURCES)) {
    lines.push(`  --rb-${varName}: ${read(tokens)};`)
  }
  const surface = SURFACE_TOKENS[mode]
  for (const [key, value] of Object.entries(surface)) {
    lines.push(`  --rb-${key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}: ${value};`)
  }
  return lines.join('\n')
}

/**
 * Global stylesheet for the design tokens. Both modes are emitted once; the `.dark` class on
 * `<html>` switches the block, matching the class the theme provider already toggles.
 *
 * Rendering this as a `<style>` element inside the provider (instead of duplicating values in
 * `ui.css`) keeps a single source of truth: change a seed above and both app code and CSS move.
 */
export const UI_TOKEN_CSS = `:root {\n${tokenVars('light')}\n}\n\n.dark {\n${tokenVars('dark')}\n}\n`

/**
 * Custom-property names defined by `UI_TOKEN_CSS` (without the `--rb-` prefix).
 * The design-system test uses this to guarantee that every `var(--rb-*)` in `ui.css` resolves.
 */
export const UI_CSS_VARS: readonly string[] = [
  ...new Set([...UI_TOKEN_CSS.matchAll(/--rb-([\w-]+)\s*:/g)].map((match) => match[1]))
]

/** Short display name for logs/debugging. */
export function describeUiTheme(mode: ThemeMode): string {
  const tokens = getDesignTokens(mode)
  return `mode=${mode} bg=${tokens.colorBgContainer} text=${tokens.colorText} font=${tokens.fontSize}px control=${tokens.controlHeight}px`
}
