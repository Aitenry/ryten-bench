import React, { useCallback, useEffect, useRef, useState } from 'react'
import { theme } from '@renderer/ui'
import { RiTerminalBoxLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { harnessApi, type PtySessionView } from '../../api/harness'
import { HARNESS_TOP_BAR_HEIGHT } from '../../utils/harness/topBarLayout'
import TerminalEmulator from './TerminalEmulator'

/**
 * Right-hand "Terminal" panel (a **real** terminal for the user).
 *
 * Rendering/input: xterm.js; process shell: main-process node-pty (a real TTY). Opening the panel
 * with no session creates one automatically by default; a process is killed only when its tab is
 * closed — collapsing the panel does not terminate the terminal (reopening replays the buffer and
 * you can keep using it).
 *
 * This is a separate implementation from the model-side `terminal_*` line-mode sessions: that one
 * is for the model to call, this one is for humans.
 */

interface TerminalPanelProps {
  /** Current topic; null is allowed (session belongs to 0, cwd falls back to the user's home directory) */
  topicId: number | null
  isDarkMode: boolean
  colorBgContainer: string
  colorText: string
  colorTextSecondary: string
  colorTextTertiary: string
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

const TerminalPanel: React.FC<TerminalPanelProps> = ({
  topicId,
  isDarkMode,
  colorBgContainer,
  colorText,
  colorTextSecondary,
  colorTextTertiary,
  onRunningCountChange,
  onClosePanel
}) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()

  const [sessions, setSessions] = useState<PtySessionView[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const activeIdRef = useRef<string | null>(null)
  activeIdRef.current = activeId
  /** Auto-create is attempted only once (no rebuild after the user closes the last session by hand; reset when the panel is reopened) */
  const autoOpenedRef = useRef(false)

  const loadSessions = useCallback(async (): Promise<PtySessionView[]> => {
    try {
      const result = await harnessApi.ptyTerminal.list(topicId ?? 0)
      const list = result.ok ? result.sessions : []
      setSessions(list)
      setActiveId((prev) =>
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

  const openSession = useCallback(async (): Promise<void> => {
    if (opening) return
    setOpening(true)
    setError(null)
    try {
      const result = await harnessApi.ptyTerminal.open({
        topicId: topicId ?? 0,
        // Give a common initial size; FitAddon resizes immediately after mounting
        cols: 100,
        rows: 30
      })
      if (!result.ok) {
        setError(t(errorKey(result.error)))
        return
      }
      await loadSessions()
      setActiveId(result.session.sessionId)
    } catch (err) {
      setError(String(err))
    } finally {
      setOpening(false)
    }
  }, [loadSessions, opening, t, topicId])

  const closeSession = useCallback(
    async (sessionId: string): Promise<void> => {
      try {
        await harnessApi.ptyTerminal.close(sessionId)
      } catch (err) {
        console.warn('[pty-terminal] close failed:', err)
      }
      if (activeIdRef.current === sessionId) setActiveId(null)
      await loadSessions()
    },
    [loadSessions]
  )

  // Topic switch / first mount: refetch the list (auto-create flag reset)
  useEffect(() => {
    setSessions([])
    setActiveId(null)
    setError(null)
    autoOpenedRef.current = false
    setLoading(true)
    void loadSessions().finally(() => setLoading(false))
  }, [loadSessions])

  // Panel opened with no sessions → auto-create a real terminal by default (only after the first
  // load completes; manually closing the last session later does not rebuild it)
  useEffect(() => {
    if (loading || autoOpenedRef.current) return
    autoOpenedRef.current = true
    if (sessions.length === 0 && !error) void openSession()
  }, [error, loading, openSession, sessions.length])

  // Refresh tabs when the session list changes (created by the model/other windows, process exit, close)
  useEffect(() => {
    const unsubscribe = harnessApi.ptyTerminal.onSessionsChanged(() => {
      void loadSessions()
    })
    return unsubscribe
  }, [loadSessions])

  // Sync the alive count to the top-bar badge
  useEffect(() => {
    onRunningCountChange?.(sessions.filter((session) => session.alive).length)
  }, [onRunningCountChange, sessions])

  /**
   * No empty panel without terminals (user, 2026-11-27):
   * creation failed, or the user closed the last session → automatically collapse the whole
   * terminal sidebar. On first open with no sessions the auto-create above handles it; it is not
   * closed here.
   */
  const hadSessionsRef = useRef(false)
  useEffect(() => {
    if (sessions.length > 0) hadSessionsRef.current = true
  }, [sessions.length])
  useEffect(() => {
    if (loading || opening) return
    if (sessions.length > 0) return
    if (error || hadSessionsRef.current) onClosePanel?.()
  }, [error, loading, onClosePanel, opening, sessions.length])

  return (
    <div
      className="flex flex-col h-full overflow-hidden"
      style={{ background: colorBgContainer, borderRadius: token.borderRadiusLG }}
      data-terminal-panel="1"
    >
      {/* Header bar: same light gray strip as the workspace panel; height is the shared
          right-column top bar (see utils/harness/topBarLayout.ts) */}
      <div
        className="flex items-center"
        style={{
          height: HARNESS_TOP_BAR_HEIGHT,
          flex: `0 0 ${HARNESS_TOP_BAR_HEIGHT}px`,
          gap: 7,
          padding: '0 8px 0 12px',
          background: isDarkMode ? '#252526' : '#f3f3f3',
          borderBottom: `1px solid ${isDarkMode ? '#1e1e1e' : '#e4e4e4'}`
        }}
      >
        <RiTerminalBoxLine size={15} style={{ color: colorTextSecondary }} />
        <span style={{ fontSize: 12.5, fontWeight: 600, color: colorText }}>
          {t('harness.terminalPanel.title')}
        </span>
        {sessions.length > 0 ? (
          <span
            className="inline-flex items-center"
            style={{
              gap: 5,
              height: 18,
              padding: '0 7px',
              borderRadius: 999,
              background: 'rgba(73,170,25,.14)',
              color: '#3f9414',
              fontSize: 10,
              fontWeight: 600
            }}
          >
            <span
              style={{ width: 5, height: 5, borderRadius: '50%', background: 'currentColor' }}
            />
            {t('harness.terminalPanel.runningCount', {
              count: sessions.filter((session) => session.alive).length
            })}
          </span>
        ) : null}
        <span style={{ flex: 1 }} />
      </div>

      {/* Session tabs */}
      <div
        className="flex items-stretch overflow-hidden"
        style={{
          height: 33,
          flex: '0 0 33px',
          background: isDarkMode ? '#252526' : '#f3f3f3',
          borderBottom: `1px solid ${isDarkMode ? '#1e1e1e' : '#e0e0e0'}`
        }}
      >
        {sessions.map((session) => {
          const active = session.sessionId === activeId
          return (
            <button
              key={session.sessionId}
              type="button"
              data-terminal-session-id={session.sessionId}
              onClick={() => setActiveId(session.sessionId)}
              className="flex items-center"
              style={{
                gap: 6,
                height: 33,
                maxWidth: 170,
                padding: '0 9px 0 11px',
                fontSize: 11.5,
                color: active ? colorText : colorTextSecondary,
                background: active ? colorBgContainer : isDarkMode ? '#2d2d2d' : '#ececec',
                border: 'none',
                borderTop: `2px solid ${active ? token.colorPrimary : 'transparent'}`,
                borderRight: `1px solid ${isDarkMode ? '#1e1e1e' : '#e0e0e0'}`,
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              <span
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: '50%',
                  background: session.alive ? '#49aa19' : '#b9bec7',
                  flex: '0 0 auto'
                }}
              />
              <span className="truncate" style={{ maxWidth: 96 }}>
                {session.shell}
              </span>
              <span
                role="presentation"
                data-terminal-close-tab="1"
                onClick={(event) => {
                  event.stopPropagation()
                  void closeSession(session.sessionId)
                }}
                style={{ color: colorTextTertiary, fontSize: 10, marginLeft: 2 }}
              >
                ✕
              </span>
            </button>
          )
        })}
      </div>

      {/* Terminal body: xterm.js + node-pty (with no sessions the panel closes automatically, so no empty state / new-session entry is shown) */}
      {loading ? (
        <div style={{ padding: 14, fontSize: 12, color: colorTextTertiary }}>
          {t('harness.terminalPanel.loading')}
        </div>
      ) : sessions.length > 0 ? (
        <TerminalEmulator
          key={activeId ?? 'none'}
          sessionId={activeId ?? ''}
          isDarkMode={isDarkMode}
          onExited={() => void loadSessions()}
        />
      ) : null}
    </div>
  )
}

export default TerminalPanel
