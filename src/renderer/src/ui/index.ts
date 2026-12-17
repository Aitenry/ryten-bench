/**
 * RytenBench UI — the app's only design-system entry point.
 *
 * Renderer code imports components, tokens and imperative services from here:
 *
 *     import { Button, Modal, theme, App } from '@renderer/ui'
 *
 * `antd` is an implementation detail of `ui/components/antd-adapters.ts` plus `ui/tokens.ts`;
 * direct imports are rejected by the ESLint boundary (see `eslint.config.mjs`) and by
 * `tests/ui-boundary.test.mts`.
 *
 * Plugin host bridge (`plugin-host/host-ui.ts`) and workshop plugin templates intentionally keep
 * importing the real packages — plugins rely on that contract.
 */
export * from './components/antd-adapters'
export { RiskConfirmDialog } from './components/RiskConfirmDialog'
export type { RiskConfirmDialogProps } from './components/RiskConfirmDialog'
export { theme, useToken, UiProvider, installUiRootClass } from './theme'
export {
  getDesignTokens,
  buildAntdTheme,
  DESIGN_TOKEN_KEYS,
  CONFIRM_DIALOG_WIDTH
} from './tokens'
export type { DesignTokens, DesignTokenKey, ThemeMode } from './tokens'
export type * from './types'
