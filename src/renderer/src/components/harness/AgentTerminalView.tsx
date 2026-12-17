import React, { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { theme } from '@renderer/ui'
import { useTranslation } from '@renderer/i18n'
import { RiCheckLine, RiCloseLine, RiFileCopyLine, RiTerminalBoxLine } from '@remixicon/react'
import { harnessApi, type TerminalSessionView } from '../../api/harness'
import { buildTerminalOptions, terminalTheme } from '../../utils/harness/terminalTheme'

/**
 * Read-only live monitor for one model-side persistent terminal session (`terminal_*`).
 *
 * Renders the session's observer transcript (full scrollback, independent from the model's unread
 * ring) in xterm.js with stdin disabled, plus a compact toolbar showing status / command / unread
 * count / copy / close. Transcript pulls are throttled (~100ms) in response to main-process
 * `harness:terminal-updated` events.
 */

interface TranscriptSnapshot {
  text: string
  plainText: string
  truncated: boolean
  droppedChars: number
  binary: boolean
}

interface AgentTerminalViewProps {
  session: TerminalSessionView
  isDarkMode: boolean
  onClose?: () => void
}

function formatDuration(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${seconds}s`
}

const AgentTerminalView: React.FC<AgentTerminalViewProps> = ({
  session,
  isDarkMode,
  onClose
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const containerRef = useRef<HTMLDivElement>(null)
  const mirrorRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const lastTextRef = useRef('')
  const requestSeq = useRef(0)
  const [snapshot, setSnapshot] = useState<TranscriptSnapshot | null>(null)
  const [copied, setCopied] = useState(false)
  const [tick, setTick] = useState(0)

  const running = session.status === 'running'
  const timedOut = Boolean(session.lastCommandTimedOut) && !running
  const activeCommand = session.runningCommand ?? session.lastCommand

  // Running command elapsed clock
  useEffect(() => {
    if (!running || !session.runningSince) return
    const id = setInterval(() => setTick((value) => value + 1), 1000)
    return () => clearInterval(id)
  }, [running, session.runningSince])
  void tick
  const elapsedSeconds = session.runningSince
    ? Math.max(0, Math.floor((Date.now() - session.runningSince) / 1000))
    : 0

  // Pull transcript immediately and after throttled update events
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    setSnapshot(null)
    setCopied(false)
    lastTextRef.current = ''

    const pull = async (): Promise<void> => {
      const seq = ++requestSeq.current
      try {
        const result = await harnessApi.terminal.transcript({
          sessionId: session.sessionId,
          maxChars: 200_000
        })
        if (cancelled || seq !== requestSeq.current) return
        if (result.ok) {
          setSnapshot({
            text: result.text,
            plainText: result.plainText,
            truncated: result.truncated,
            droppedChars: result.droppedChars,
            binary: result.binary
          })
        } else {
          setSnapshot({
            text: '',
            plainText: '',
            truncated: false,
            droppedChars: 0,
            binary: false
          })
        }
      } catch (err) {
        if (!cancelled) console.warn('[agent-terminal] Failed to read transcript:', err)
      }
    }

    void pull()
    const unsubscribe = harnessApi.terminal.onUpdated((event) => {
      if (!event || event.sessionId !== session.sessionId) return
      if (timer) return
      timer = setTimeout(() => {
        timer = null
        if (!cancelled) void pull()
      }, 100)
    })
    return () => {
      cancelled = true
      requestSeq.current += 1
      if (timer) clearTimeout(timer)
      unsubscribe()
    }
  }, [session.sessionId])

  // Read-only xterm instance
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const terminal = new Terminal(
      buildTerminalOptions(isDarkMode, { readOnly: true, convertEol: true })
    )
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(container)
    terminalRef.current = terminal
    fitRef.current = fit
    lastTextRef.current = ''

    const doFit = (): void => {
      try {
        fit.fit()
      } catch {
        // Container temporarily hidden: recompute on the next resize
      }
    }
    doFit()
    const resizeObserver = new ResizeObserver(doFit)
    resizeObserver.observe(container)

    return () => {
      resizeObserver.disconnect()
      terminal.dispose()
      terminalRef.current = null
      fitRef.current = null
    }
    // Theme changes only update options; see the next effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.sessionId])

  useEffect(() => {
    if (terminalRef.current) terminalRef.current.options.theme = terminalTheme(isDarkMode)
  }, [isDarkMode])

  // Append transcript deltas; reset when the bounded tail snapshot shifts
  useEffect(() => {
    const terminal = terminalRef.current
    if (!terminal || !snapshot) return
    const next = snapshot.text || ''
    const previous = lastTextRef.current
    if (next === previous) return
    const viewport = containerRef.current?.querySelector(
      '.xterm-viewport'
    ) as HTMLElement | null
    const atBottom =
      !viewport || viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 24
    if (previous && next.startsWith(previous)) {
      const delta = next.slice(previous.length)
      if (delta) terminal.write(delta)
    } else {
      terminal.reset()
      terminal.clear()
      if (next) terminal.write(next)
    }
    lastTextRef.current = next
    if (atBottom) requestAnimationFrame(() => terminal.scrollToBottom())
    if (mirrorRef.current) {
      mirrorRef.current.textContent = snapshot.plainText.slice(-200_000)
    }
  }, [snapshot])

  const copyOutput = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(snapshot?.plainText ?? '')
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch (err) {
      console.warn('[agent-terminal] Copy failed:', err)
    }
  }

  const statusColor = running
    ? 'var(--rb-accent-blue)'
    : timedOut
      ? '#c98a2b'
      : session.status === 'exited'
        ? token.colorTextTertiary
        : '#49aa19'
  const statusText = running
    ? t('harness.terminalPanel.agentRunningFor', {
        duration: formatDuration(elapsedSeconds)
      })
    : timedOut
      ? t('harness.terminalPanel.agentStatusTimedOut')
      : session.status === 'exited'
        ? t('harness.terminalPanel.agentStatusExited')
        : t('harness.terminalPanel.agentStatusIdle')
  const emptyOutput = snapshot !== null && snapshot.plainText.trim() === ''

  return (
    <div
      className="flex flex-col flex-1 min-h-0"
      data-agent-terminal="1"
      data-agent-terminal-session={session.sessionId}
    >
      <div
        className="flex flex-col shrink-0"
        data-agent-terminal-info
        style={{
          gap: 5,
          padding: '8px 12px 4px',
          borderBottom: `1px solid ${isDarkMode ? '#1e1e1e' : '#e4e4e4'}`
        }}
      >
        <div className="flex items-center min-w-0" style={{ gap: 6 }}>
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: statusColor,
              flexShrink: 0
            }}
          />
          <span
            data-agent-terminal-status
            style={{
              flex: '0 0 auto',
              fontSize: 11.5,
              fontWeight: 600,
              color: statusColor,
              whiteSpace: 'nowrap'
            }}
          >
            {statusText}
          </span>
          <span
            data-agent-terminal-session-id
            style={{
              flex: '0 0 auto',
              fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
              fontSize: 10.5,
              padding: '0 5px',
              lineHeight: '16px',
              borderRadius: 5,
              background: token.colorFillAlter,
              color: token.colorTextSecondary
            }}
          >
            {session.sessionId}
          </span>
          <span
            style={{
              flex: '0 0 auto',
              fontSize: 10.5,
              fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
              color: token.colorTextTertiary
            }}
          >
            {session.shell}
          </span>
          <span
            title={session.cwd}
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              fontSize: 10.5,
              color: token.colorTextTertiary,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap'
            }}
          >
            {session.cwd}
          </span>
          <button
            type="button"
            data-agent-terminal-copy
            onClick={() => void copyOutput()}
            title={t('harness.terminalPanel.agentCopy')}
            aria-label={t('harness.terminalPanel.agentCopy')}
            style={{
              flex: '0 0 auto',
              width: 24,
              height: 24,
              display: 'grid',
              placeItems: 'center',
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: 6,
              background: 'transparent',
              color: copied ? token.colorSuccess : token.colorTextSecondary,
              cursor: 'pointer',
              padding: 0
            }}
          >
            {copied ? <RiCheckLine size={13} /> : <RiFileCopyLine size={13} />}
          </button>
          {onClose ? (
            <button
              type="button"
              data-agent-terminal-close
              onClick={onClose}
              title={t('harness.terminalPanel.agentClose')}
              aria-label={t('harness.terminalPanel.agentClose')}
              style={{
                flex: '0 0 auto',
                width: 24,
                height: 24,
                display: 'grid',
                placeItems: 'center',
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: 6,
                background: 'transparent',
                color: token.colorTextSecondary,
                cursor: 'pointer',
                padding: 0
              }}
            >
              <RiCloseLine size={13} />
            </button>
          ) : null}
        </div>
        {activeCommand ? (
          <div
            className="flex items-center min-w-0"
            data-agent-terminal-command
            style={{
              gap: 5,
              fontSize: 11,
              fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
              color: token.colorTextSecondary
            }}
          >
            <span style={{ color: token.colorTextTertiary, flexShrink: 0 }}>$</span>
            <span
              title={activeCommand}
              style={{
                flex: '0 1 auto',
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap'
              }}
            >
              {activeCommand}
            </span>
            {session.unreadChars > 0 ? (
              <span
                data-agent-terminal-unread
                style={{
                  flex: '0 0 auto',
                  marginLeft: 'auto',
                  fontFamily: 'inherit',
                  fontSize: 10.5,
                  color: token.colorTextTertiary,
                  whiteSpace: 'nowrap'
                }}
              >
                {t('harness.terminalPanel.agentModelUnread', {
                  count: session.unreadChars
                })}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="agent-terminal" data-agent-terminal-body="1">
        <div ref={containerRef} className="agent-terminal-host" />
        <div
          ref={mirrorRef}
          className="agent-terminal-mirror"
          data-agent-terminal-text="1"
          aria-hidden="true"
        />
        {emptyOutput ? (
          <div
            className="flex flex-col items-center justify-center"
            data-agent-terminal-empty
            style={{
              position: 'absolute',
              inset: 0,
              gap: 6,
              pointerEvents: 'none',
              color: token.colorTextTertiary,
              fontSize: 11.5
            }}
          >
            <RiTerminalBoxLine size={20} style={{ opacity: 0.6 }} />
            <span>
              {running
                ? t('harness.terminalPanel.agentWaitingOutput')
                : t('harness.terminalPanel.agentNoTranscript')}
            </span>
          </div>
        ) : null}
        <style>{agentTerminalStyles}</style>
      </div>
    </div>
  )
}

const agentTerminalStyles = `
.agent-terminal { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; margin: 10px; border-radius: 10px; overflow: hidden; border: 1px solid rgba(127,127,127,.22); }
.agent-terminal-host { flex: 1; min-height: 0; padding: 8px 4px 8px 10px; }
.agent-terminal-host .xterm { height: 100%; }
.agent-terminal-host .xterm-viewport { background: transparent !important; }
.agent-terminal-mirror { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: pre; pointer-events: none; }
`

export default AgentTerminalView
