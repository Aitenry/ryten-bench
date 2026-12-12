import React from 'react'
import { Button, theme } from '@renderer/ui'
import { useTranslation } from '@renderer/i18n'

/**
 * Global error boundary: any uncaught React render error in the renderer makes React 19 unmount
 * the whole component tree, which shows up as a white-screen crash. This boundary falls back to
 * a recoverable notice card (reloading returns to the notes page) so the app never dies silently.
 * Styling follows an editorial look: monospace labels plus a single accent color, nothing fancy.
 */
export class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[AppErrorBoundary] Caught unhandled render error:', error, info.componentStack)
  }

  private handleReload = (): void => {
    window.location.hash = '#/notes'
    window.location.reload()
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return <BoundaryCard error={this.state.error} onReload={this.handleReload} />
    }
    return this.props.children
  }
}

export interface PanelErrorBoundaryProps {
  children: React.ReactNode
  /**
   * Localized name of the panel the user is looking at (shown in the fallback). Optional: the
   * fallback already renders where the panel was, so it stays meaningful without one.
   */
  label?: string
  /**
   * Identity of the content currently mounted (file path, tab id, conversation id…). When it
   * changes a previous failure is cleared, so switching away from the broken content recovers
   * without a reload.
   */
  resetKey?: unknown
  /** Optional "close the broken panel/tab" action rendered next to Retry. */
  onClose?: () => void
}

interface PanelErrorBoundaryState {
  error: Error | null
  resetKey: unknown
}

/**
 * Pane-local error boundary for heavy assistant panels (HARNESS-U-02).
 *
 * The app root already has {@link AppErrorBoundary}, but that boundary is intentionally coarse: a
 * render error in the diff view, the markdown/mermaid renderer, the browser panel, the workspace
 * editor or the terminal would unmount the entire shell and destroy an in-flight turn view. This
 * boundary contains the failure to the pane that threw and offers a recover affordance (retry, or
 * close when the panel owns a close action), so the rest of the assistant UI keeps working.
 *
 * Two members are pure/testable without a DOM:
 * - {@link PanelErrorBoundary.getDerivedStateFromError} records the failure;
 * - {@link PanelErrorBoundary.getDerivedStateFromProps} clears it when `resetKey` changes.
 */
export class PanelErrorBoundary extends React.Component<
  PanelErrorBoundaryProps,
  PanelErrorBoundaryState
> {
  state: PanelErrorBoundaryState = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: Error): Partial<PanelErrorBoundaryState> {
    return { error }
  }

  static getDerivedStateFromProps(
    props: PanelErrorBoundaryProps,
    state: PanelErrorBoundaryState
  ): Partial<PanelErrorBoundaryState> | null {
    if (props.resetKey !== state.resetKey) {
      return { resetKey: props.resetKey, error: null }
    }
    return null
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(
      `[PanelErrorBoundary] Isolated a render failure in the ${
        this.props.label ?? 'assistant'
      } panel:`,
      error,
      info.componentStack
    )
  }

  private handleRetry = (): void => {
    this.setState({ error: null })
  }

  render(): React.ReactNode {
    const { error } = this.state
    if (!error) return <>{this.props.children}</>
    return (
      <PanelCrashCard
        label={this.props.label}
        error={error}
        onRetry={this.handleRetry}
        onClose={this.props.onClose}
      />
    )
  }
}

/**
 * Fallback card of a failed panel. Exported so the offline regression suite can render it (and so
 * the panel wrapper stays free of presentation details).
 */
export const PanelCrashCard: React.FC<{
  label?: string
  error: Error
  onRetry?: () => void
  onClose?: () => void
}> = ({ label, error, onRetry, onClose }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const eyebrow = label
    ? `${t('shell.errorBoundary.eyebrow')} · ${label}`
    : t('shell.errorBoundary.eyebrow')
  return (
    <div
      data-panel-error-boundary="1"
      style={{
        flex: 1,
        minHeight: 0,
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        overflow: 'auto'
      }}
    >
      <div
        style={{
          maxWidth: 420,
          width: '100%',
          background: token.colorFillQuaternary,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: 12,
          padding: '16px 18px 14px'
        }}
      >
        <div
          style={{
            fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
            fontSize: 10.5,
            letterSpacing: '0.12em',
            color: token.colorError,
            marginBottom: 8
          }}
        >
          {eyebrow}
        </div>
        <div style={{ fontSize: 13, fontWeight: 600, color: token.colorText, marginBottom: 8 }}>
          {t('shell.errorBoundary.title')}
        </div>
        <div
          style={{
            fontSize: 11.5,
            lineHeight: 1.6,
            color: token.colorTextSecondary,
            marginBottom: 14,
            fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
            wordBreak: 'break-all',
            maxHeight: 96,
            overflowY: 'auto'
          }}
        >
          {error.message || String(error)}
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          {onClose && (
            <Button size="small" onClick={onClose}>
              {t('common.action.close')}
            </Button>
          )}
          {onRetry && (
            <Button size="small" type="primary" onClick={onRetry}>
              {t('common.action.retry')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

const BoundaryCard: React.FC<{ error: Error; onReload: () => void }> = ({ error, onReload }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: token.colorBgLayout,
        padding: 24
      }}
    >
      <div
        style={{
          maxWidth: 460,
          width: '100%',
          background: token.colorBgContainer,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: 12,
          padding: '28px 28px 24px'
        }}
      >
        <div
          style={{
            fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
            fontSize: 11,
            letterSpacing: '0.14em',
            color: token.colorError,
            marginBottom: 10
          }}
        >
          {t('shell.errorBoundary.eyebrow')}
        </div>
        <div style={{ fontSize: 15, fontWeight: 600, color: token.colorText, marginBottom: 10 }}>
          {t('shell.errorBoundary.title')}
        </div>
        <div
          style={{
            fontSize: 12.5,
            lineHeight: 1.7,
            color: token.colorTextSecondary,
            marginBottom: 20,
            fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
            wordBreak: 'break-all',
            maxHeight: 120,
            overflowY: 'auto'
          }}
        >
          {error.message || String(error)}
        </div>
        <button
          onClick={onReload}
          style={{
            height: 34,
            padding: '0 18px',
            border: 'none',
            borderRadius: 8,
            background: token.colorPrimary,
            color: token.colorBgContainer,
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer'
          }}
        >
          {t('shell.errorBoundary.reload')}
        </button>
      </div>
    </div>
  )
}

export default AppErrorBoundary
