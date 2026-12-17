import React, { useCallback, useEffect, useRef, useState } from 'react'
import { theme } from '@renderer/ui'
import { RiAddLine, RiTerminalBoxLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { harnessApi, type PtySessionView } from '../../api/harness'
import { HARNESS_TOP_BAR_HEIGHT } from '../../utils/harness/topBarLayout'
import {
  rightPanelIconButtonStyle,
  rightPanelTabCloseStyle,
  rightPanelTabStyle
} from '../../utils/harness/rightPanelTabStyles'
import { useAgentTerminals } from '../../hooks/useAgentTerminals'
import TerminalEmulator from './TerminalEmulator'
import AgentTerminalView from './AgentTerminalView'

/**
 * Right-hand "Terminal" panel showing both terminal kinds in one session-tab row:
 *  - **AI**: read-only live monitor for the model-side persistent `terminal_*` sessions (status,
 *    full transcript, copy, close), tagged `AI` in the tab;
 *  - **Local**: the existing user-owned node-pty + xterm.js interactive shells, tagged `Local`.
 *
 * The two implementations stay separate on purpose (line-mode sentinel protocol vs. real PTY);
 * this panel only presents their windows together so model terminal activity is observable.
 */

export interface TerminalPanelRequest {
  scope: 'ai' | 'local'
  /** AI: session to focus after opening */
  sessionId?: string
  /** Monotonic token so repeated requests to the same session still apply */
  nonce: number
}

interface TerminalPanelProps {
  /** Current topic; null is allowed (session belongs to 0, cwd falls back to the user's home directory) */
  topicId: number | null
  isDarkMode: boolean
  colorBgContainer: string
  colorText: string
  colorTextSecondary: string
  colorTextTertiary: string
  /** Page-level open request (from Start page = local, from a terminal tool card = AI) */
  request?: TerminalPanelRequest | null
  onRunningCountChange?: (count: number) => void
  onClosePanel?: () => void
}

const TERMINAL_ERROR_KEYS = {
  'too-many-sessions': 'harness.terminalPanel.tooMany',
  'no-shell': 'harness.terminalPanel.noShell',
  'spawn-failed': 'harness.terminalPanel.failed'
} as const

type TerminalErrorKey =
  (typeof TERMINAL_ERROR_KEYS)[keyof typeof TERMINAL_ERROR_KEYS] | 'harness.terminalPanel.failed'

const errorKey = (code: string | undefined): TerminalErrorKey => {
  if (code && code in TERMINAL_ERROR_KEYS) {
    return TERMINAL_ERROR_KEYS[code as keyof typeof TERMINAL_ERROR_KEYS]
  }
  return 'harness.terminalPanel.failed'
}

/** Matches MAX_SESSIONS_PER_TOPIC in the main process: hide the "+" entry once local tabs are full */
const MAX_LOCAL_TERMINAL_TABS = 3

interface SessionTabProps {
  kind: 'ai' | 'local'
  sessionId: string
  label: string
  tagLabel: string
  title?: string
  active: boolean
  dotColor: string
  isDarkMode: boolean
  colorTextSecondary: string
  colorTextTertiary: string
  tabTheme: {
    isDarkMode: boolean
    colorBgContainer: string
    colorText: string
    colorTextSecondary: string
    colorBorderSecondary: string
  }
  onSelect: () => void
  onClose: () => void
  closeTitle?: string
}

/** Shared session tab for AI monitor and local PTY windows (the kind tag distinguishes them) */
const SessionTab: React.FC<SessionTabProps> = ({
  kind,
  sessionId,
  label,
  tagLabel,
  title,
  active,
  dotColor,
  isDarkMode,
  colorTextSecondary,
  colorTextTertiary,
  tabTheme,
  onSelect,
  onClose,
  closeTitle
}) => (
  <button
    type="button"
    {...(kind === 'ai'
      ? { 'data-agent-session-id': sessionId }
      : { 'data-terminal-session-id': sessionId })}
    title={title}
    onClick={onSelect}
    className="terminal-tab-btn flex items-center"
    style={rightPanelTabStyle(tabTheme, active)}
  >
    <span
      style={{
        width: 6,
        height: 6,
        borderRadius: '50%',
        background: dotColor,
        flex: '0 0 auto'
      }}
    />
    <span
      data-terminal-tab-kind={kind}
      style={{
        flex: '0 0 auto',
        fontSize: 9.5,
        lineHeight: '14px',
        padding: '0 4px',
        borderRadius: 4,
        fontWeight: 600,
        background: isDarkMode ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)',
        color: colorTextSecondary
      }}
    >
      {tagLabel}
    </span>
    <span
      className="truncate"
      style={{ flex: '1 1 auto', minWidth: 0, textAlign: 'left' }}
    >
      {label}
    </span>
    <span
      role="presentation"
      {...(kind === 'ai'
        ? { 'data-agent-terminal-close-tab': '1' }
        : { 'data-terminal-close-tab': '1' })}
      title={closeTitle}
      className="terminal-tab-close"
      onClick={(event) => {
        event.stopPropagation()
        onClose()
      }}
      style={rightPanelTabCloseStyle(colorTextTertiary)}
    >
      ✕
    </span>
  </button>
)

const TerminalPanel: React.FC<TerminalPanelProps> = ({
  topicId,
  isDarkMode,
  colorBgContainer,
  colorText,
  colorTextSecondary,
  colorTextTertiary,
  request,
  onRunningCountChange,
  onClosePanel
}) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()

  const [activeTabKind, setActiveTabKind] = useState<'ai' | 'local'>(
    request?.scope === 'local' ? 'local' : 'ai'
  )
  const requestNonceRef = useRef<number | null>(request?.nonce ?? null)

  // ── AI terminal sessions (model-side terminal_* tools) ───────────────────
  const {
    sessions: agentSessions,
    loading: agentLoading,
    closeSession: closeAgentSession
  } = useAgentTerminals(topicId)
  const [agentActiveId, setAgentActiveId] = useState<string | null>(
    request?.scope === 'ai' ? (request.sessionId ?? null) : null
  )
  const [requestedAgentSessionId, setRequestedAgentSessionId] = useState<string | null>(
    request?.scope === 'ai' ? (request.sessionId ?? null) : null
  )

  // ── Local PTY terminals (user-owned interactive shells) ──────────────────
  const [localSessions, setLocalSessions] = useState<PtySessionView[]>([])
  const [localActiveId, setLocalActiveId] = useState<string | null>(null)
  const [localLoading, setLocalLoading] = useState(true)
  const [localOpening, setLocalOpening] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const localActiveIdRef = useRef<string | null>(null)
  localActiveIdRef.current = localActiveId
  const autoOpenedRef = useRef(false)
  const hadLocalSessionsRef = useRef(false)

  // Apply a new page-level open request (new nonce)
  useEffect(() => {
    if (!request || requestNonceRef.current === request.nonce) return
    requestNonceRef.current = request.nonce
    setActiveTabKind(request.scope)
    if (request.scope === 'ai') {
      setRequestedAgentSessionId(request.sessionId ?? null)
      if (request.sessionId) setAgentActiveId(request.sessionId)
    } else {
      setRequestedAgentSessionId(null)
      autoOpenedRef.current = false
    }
  }, [request])

  // Keep the selected AI session valid as sessions open/close/exit
  useEffect(() => {
    if (agentSessions.length === 0) {
      setAgentActiveId(null)
      return
    }
    setAgentActiveId((prev) => {
      if (
        requestedAgentSessionId &&
        agentSessions.some((session) => session.sessionId === requestedAgentSessionId)
      ) {
        return requestedAgentSessionId
      }
      if (prev && agentSessions.some((session) => session.sessionId === prev)) return prev
      return agentSessions[0].sessionId
    })
  }, [agentSessions, requestedAgentSessionId])

  const activeAgentSession =
    agentSessions.find((session) => session.sessionId === agentActiveId) ??
    (requestedAgentSessionId
      ? agentSessions.find((session) => session.sessionId === requestedAgentSessionId)
      : undefined) ??
    agentSessions[0] ??
    null

  const selectAgentSession = useCallback((sessionId: string): void => {
    setRequestedAgentSessionId(null)
    setAgentActiveId(sessionId)
  }, [])

  const handleCloseAgentSession = useCallback(
    async (sessionId: string): Promise<void> => {
      setRequestedAgentSessionId(null)
      await closeAgentSession(sessionId)
    },
    [closeAgentSession]
  )

  const loadLocalSessions = useCallback(async (): Promise<PtySessionView[]> => {
    try {
      const result = await harnessApi.ptyTerminal.list(topicId ?? 0)
      const list = result.ok ? result.sessions : []
      setLocalSessions(list)
      setLocalActiveId((prev) =>
        prev && list.some((session) => session.sessionId === prev)
          ? prev
          : (list[0]?.sessionId ?? null)
      )
      onRunningCountChange?.(list.filter((session) => session.alive).length)
      return list
    } catch (err) {
      console.warn('[pty-terminal] Failed to list sessions:', err)
      return []
    }
  }, [onRunningCountChange, topicId])

  const openLocalSession = useCallback(async (): Promise<void> => {
    if (localOpening) return
    setLocalOpening(true)
    setLocalError(null)
    try {
      const result = await harnessApi.ptyTerminal.open({
        topicId: topicId ?? 0,
        // Give a common initial size; FitAddon resizes immediately after mounting
        cols: 100,
        rows: 30
      })
      if (!result.ok) {
        setLocalError(t(errorKey(result.error)))
        return
      }
      await loadLocalSessions()
      setLocalActiveId(result.session.sessionId)
    } catch (err) {
      setLocalError(String(err))
    } finally {
      setLocalOpening(false)
    }
  }, [loadLocalSessions, localOpening, t, topicId])

  const closeLocalSession = useCallback(
    async (sessionId: string): Promise<void> => {
      try {
        await harnessApi.ptyTerminal.close(sessionId)
      } catch (err) {
        console.warn('[pty-terminal] close failed:', err)
      }
      if (localActiveIdRef.current === sessionId) setLocalActiveId(null)
      await loadLocalSessions()
    },
    [loadLocalSessions]
  )

  const createLocalTerminal = useCallback((): void => {
    setActiveTabKind('local')
    autoOpenedRef.current = true
    void openLocalSession()
  }, [openLocalSession])

  // Topic switch / first mount: refetch local sessions (auto-create flag reset)
  useEffect(() => {
    setLocalSessions([])
    setLocalActiveId(null)
    setLocalError(null)
    autoOpenedRef.current = false
    hadLocalSessionsRef.current = false
    setLocalLoading(true)
    void loadLocalSessions().finally(() => setLocalLoading(false))
  }, [loadLocalSessions])

  // Local tab active with no sessions → auto-create a real terminal by default
  useEffect(() => {
    if (activeTabKind !== 'local' || localLoading || localOpening || autoOpenedRef.current) return
    if (localSessions.length > 0 || localError) return
    autoOpenedRef.current = true
    void openLocalSession()
  }, [
    activeTabKind,
    localError,
    localLoading,
    localOpening,
    localSessions.length,
    openLocalSession
  ])

  // Refresh local tabs when sessions change (created by the user / other windows / process exit)
  useEffect(() => {
    const unsubscribe = harnessApi.ptyTerminal.onSessionsChanged(() => {
      void loadLocalSessions()
    })
    return unsubscribe
  }, [loadLocalSessions])

  // Sync the local alive count to the top-bar badge
  useEffect(() => {
    onRunningCountChange?.(localSessions.filter((session) => session.alive).length)
  }, [onRunningCountChange, localSessions])

  /**
   * Local window closed/failed while active: switch to an AI window if one exists, otherwise
   * collapse the panel (same behavior as the old local-only panel).
   */
  useEffect(() => {
    if (localSessions.length > 0) hadLocalSessionsRef.current = true
  }, [localSessions.length])
  useEffect(() => {
    if (activeTabKind !== 'local' || localLoading || localOpening) return
    if (localSessions.length > 0) return
    if (!localError && !hadLocalSessionsRef.current) return
    if (agentSessions.length > 0) setActiveTabKind('ai')
    else onClosePanel?.()
  }, [
    activeTabKind,
    agentSessions.length,
    localError,
    localLoading,
    localOpening,
    localSessions.length,
    onClosePanel
  ])

  // AI window closed while active and a local window exists → switch to that local window
  useEffect(() => {
    if (activeTabKind !== 'ai' || agentLoading) return
    if (agentSessions.length > 0) return
    if (localSessions.length > 0) setActiveTabKind('local')
  }, [activeTabKind, agentLoading, agentSessions.length, localSessions.length])

  const tabs = [
    ...agentSessions.map((session) => ({
      kind: 'ai' as const,
      id: session.sessionId,
      shell: session.shell,
      title: session.cwd,
      active: activeTabKind === 'ai' && session.sessionId === activeAgentSession?.sessionId,
      dotColor:
        session.status === 'running'
          ? 'var(--rb-accent-blue)'
          : session.alive
            ? '#49aa19'
            : '#b9bec7'
    })),
    ...localSessions.map((session) => ({
      kind: 'local' as const,
      id: session.sessionId,
      shell: session.shell,
      title: undefined,
      active: activeTabKind === 'local' && session.sessionId === localActiveId,
      dotColor: session.alive ? '#49aa19' : '#b9bec7'
    }))
  ]

  return (
    <div
      className="flex flex-col h-full overflow-hidden"
      style={{ background: colorBgContainer, borderRadius: token.borderRadiusLG }}
      data-terminal-panel="1"
      data-terminal-active-kind={activeTabKind}
    >
      {/* Single top bar: browser/workspace-style rounded tabs with kind tags + new-local button */}
      <div
        className="flex items-center overflow-hidden"
        style={{
          height: HARNESS_TOP_BAR_HEIGHT,
          flex: `0 0 ${HARNESS_TOP_BAR_HEIGHT}px`,
          gap: 4,
          padding: '0 6px',
          background: isDarkMode ? '#252526' : '#f0f0f2',
          borderBottom: `1px solid ${isDarkMode ? '#1e1e1e' : '#e2e2e5'}`
        }}
      >
        <span
          style={{
            width: 26,
            height: 26,
            flex: '0 0 auto',
            display: 'grid',
            placeItems: 'center',
            color: colorTextSecondary
          }}
        >
          <RiTerminalBoxLine size={15} />
        </span>
        <div
          className="terminal-tabstrip flex items-center"
          style={{
            flex: 1,
            minWidth: 0,
            height: '100%',
            gap: 2,
            overflowX: 'auto',
            overflowY: 'hidden'
          }}
        >
          {tabs.map((tab) => (
            <SessionTab
              key={`${tab.kind}:${tab.id}`}
              kind={tab.kind}
              sessionId={tab.id}
              label={tab.shell}
              tagLabel={t(
                tab.kind === 'ai'
                  ? 'harness.terminalPanel.tabTagAi'
                  : 'harness.terminalPanel.tabTagLocal'
              )}
              title={tab.title}
              active={tab.active}
              dotColor={tab.dotColor}
              isDarkMode={isDarkMode}
              colorTextSecondary={colorTextSecondary}
              colorTextTertiary={colorTextTertiary}
              tabTheme={{
                isDarkMode,
                colorBgContainer,
                colorText,
                colorTextSecondary,
                colorBorderSecondary: token.colorBorderSecondary
              }}
              onSelect={() => {
                setActiveTabKind(tab.kind)
                if (tab.kind === 'ai') {
                  selectAgentSession(tab.id)
                } else {
                  setRequestedAgentSessionId(null)
                  setLocalActiveId(tab.id)
                }
              }}
              onClose={() => {
                if (tab.kind === 'ai') void handleCloseAgentSession(tab.id)
                else void closeLocalSession(tab.id)
              }}
              closeTitle={
                tab.kind === 'ai' ? t('harness.terminalPanel.agentClose') : undefined
              }
            />
          ))}
          {localSessions.length < MAX_LOCAL_TERMINAL_TABS ? (
            <button
              type="button"
              data-terminal-new-local
              className="terminal-icon-btn"
              onClick={() => createLocalTerminal()}
              title={t('harness.terminalPanel.newLocal')}
              aria-label={t('harness.terminalPanel.newLocal')}
              style={rightPanelIconButtonStyle(colorTextSecondary, 2)}
            >
              <RiAddLine size={15} />
            </button>
          ) : null}
        </div>
      </div>

      {activeTabKind === 'ai' ? (
        agentLoading && agentSessions.length === 0 ? (
          <div style={{ padding: 14, fontSize: 12, color: colorTextTertiary }}>
            {t('harness.terminalPanel.loading')}
          </div>
        ) : activeAgentSession ? (
          <AgentTerminalView
            key={activeAgentSession.sessionId}
            session={activeAgentSession}
            isDarkMode={isDarkMode}
            onClose={() => void handleCloseAgentSession(activeAgentSession.sessionId)}
          />
        ) : (
          <div
            data-agent-terminal-empty-state
            className="flex flex-col items-center justify-center flex-1 min-h-0"
            style={{ gap: 8, padding: '24px 20px', textAlign: 'center' }}
          >
            <div
              style={{
                width: 40,
                height: 40,
                display: 'grid',
                placeItems: 'center',
                borderRadius: 12,
                background: isDarkMode ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)',
                color: colorTextTertiary
              }}
            >
              <RiTerminalBoxLine size={20} />
            </div>
            <div style={{ fontSize: 13, fontWeight: 600, color: colorTextSecondary }}>
              {t('harness.terminalPanel.agentEmpty')}
            </div>
            <div
              style={{
                fontSize: 11.5,
                lineHeight: 1.6,
                color: colorTextTertiary,
                maxWidth: 290
              }}
            >
              {t('harness.terminalPanel.agentEmptyHint')}
            </div>
            <button
              type="button"
              data-agent-switch-local
              onClick={() => createLocalTerminal()}
              style={{
                marginTop: 4,
                height: 26,
                padding: '0 10px',
                borderRadius: 8,
                border: `1px solid ${token.colorBorderSecondary}`,
                background: 'transparent',
                color: colorTextSecondary,
                fontSize: 11.5,
                cursor: 'pointer'
              }}
            >
              {t('harness.terminalPanel.newLocal')}
            </button>
          </div>
        )
      ) : localLoading || localOpening ? (
        <div style={{ padding: 14, fontSize: 12, color: colorTextTertiary }}>
          {t('harness.terminalPanel.loading')}
        </div>
      ) : localError && localSessions.length === 0 ? (
        <div style={{ padding: 14, fontSize: 12, color: colorTextTertiary }}>{localError}</div>
      ) : localSessions.length > 0 ? (
        <TerminalEmulator
          key={localActiveId ?? 'none'}
          sessionId={localActiveId ?? ''}
          isDarkMode={isDarkMode}
          onExited={() => void loadLocalSessions()}
        />
      ) : null}
      <style>{terminalPanelStyles}</style>
    </div>
  )
}

const terminalPanelStyles = `
.terminal-icon-btn:hover { background: rgba(127,127,127,.14); }
.terminal-tab-btn:hover { background: rgba(127,127,127,.12); }
.terminal-tab-close:hover { background: rgba(127,127,127,.2); color: inherit; }
.terminal-tabstrip { scrollbar-width: none; -ms-overflow-style: none; }
.terminal-tabstrip::-webkit-scrollbar { display: none; width: 0; height: 0; }
`

export default TerminalPanel
