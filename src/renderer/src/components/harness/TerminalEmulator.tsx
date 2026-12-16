import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { harnessApi } from '../../api/harness'
import { i18n } from '@renderer/i18n'
import { buildTerminalOptions, terminalTheme } from '../../utils/harness/terminalTheme'

/**
 * Terminal component: open-source xterm.js (MIT) + main-process node-pty (a real PTY).
 *
 * Unlike the earlier "line-mode bridge": xterm's onData is written to the PTY verbatim (arrow
 * keys, Ctrl+C, paste, and Tab completion are all handled by the shell), and raw PTY output is
 * written straight back to xterm (colors/prompt/progress bars/full-screen programs all work).
 * Switching tabs or reopening the panel first fetches the main process's replay buffer, then
 * continues the live stream.
 *
 * Accessibility/E2E: xterm renders to canvas, so the DOM holds no text, hence a 1px hidden text
 * mirror `[data-terminal-text]` whose content comes from the same buffer.
 */

export interface TerminalEmulatorHandle {
  focus: () => void
}

interface TerminalEmulatorProps {
  sessionId: string
  isDarkMode: boolean
  /** Process exited (parent refreshes tab state) */
  onExited?: (exitCode: number | null) => void
}

const TerminalEmulator = forwardRef<TerminalEmulatorHandle, TerminalEmulatorProps>(
  ({ sessionId, isDarkMode, onExited }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null)
    const mirrorRef = useRef<HTMLDivElement>(null)
    const terminalRef = useRef<Terminal | null>(null)
    const fitRef = useRef<FitAddon | null>(null)
    const mirrorTextRef = useRef('')
    const readyRef = useRef(false)
    const queuedRef = useRef<string[]>([])
    const onExitedRef = useRef(onExited)
    onExitedRef.current = onExited

    useImperativeHandle(ref, () => ({
      focus: (): void => terminalRef.current?.focus()
    }))

    useEffect(() => {
      const container = containerRef.current
      if (!container) return
      const terminal = new Terminal(buildTerminalOptions(isDarkMode))
      const fit = new FitAddon()
      terminal.loadAddon(fit)
      terminal.open(container)
      terminalRef.current = terminal
      fitRef.current = fit
      readyRef.current = false
      queuedRef.current = []
      mirrorTextRef.current = ''

      const appendMirror = (data: string): void => {
        mirrorTextRef.current += data
        if (mirrorTextRef.current.length > 200_000) {
          mirrorTextRef.current = mirrorTextRef.current.slice(-200_000)
        }
        if (mirrorRef.current) mirrorRef.current.textContent = mirrorTextRef.current
      }
      const write = (data: string): void => {
        if (!data) return
        terminal.write(data)
        appendMirror(data)
      }

      // xterm input → write straight to the PTY
      const dataDisposable = terminal.onData((data) => {
        void harnessApi.ptyTerminal.write(sessionId, data)
      })
      // Window size → PTY resize (triggered automatically after fit)
      const resizeDisposable = terminal.onResize(({ cols, rows }) => {
        void harnessApi.ptyTerminal.resize(sessionId, cols, rows)
      })

      // Live output (queued first, released after the replay buffer is written, to avoid reordering)
      const unsubscribeData = harnessApi.ptyTerminal.onData((payload) => {
        if (payload.sessionId !== sessionId) return
        if (!readyRef.current) {
          queuedRef.current.push(payload.data)
          return
        }
        write(payload.data)
      })
      const unsubscribeExit = harnessApi.ptyTerminal.onExit((payload) => {
        if (payload.sessionId !== sessionId) return
        const code = payload.exitCode
        // Read the translation at exit time (not mount time) so the banner follows the current UI
        // language; the earlier hardcoded Chinese leaked into the English UI.
        write(
          code == null
            ? `\r\n\x1b[33m[${i18n.t('harness.terminalPanel.closed')}]\x1b[0m\r\n`
            : `\r\n\x1b[33m[${i18n.t('harness.terminalPanel.exited', { code })}]\x1b[0m\r\n`
        )
        onExitedRef.current?.(code)
      })

      // Replay the history buffer first, then release the live stream
      void harnessApi.ptyTerminal
        .buffer(sessionId)
        .then((result) => {
          if (terminalRef.current !== terminal) return
          if (result.ok && result.data) write(result.data)
          readyRef.current = true
          const queued = queuedRef.current
          queuedRef.current = []
          for (const chunk of queued) write(chunk)
        })
        .catch(() => {
          readyRef.current = true
          const queued = queuedRef.current
          queuedRef.current = []
          for (const chunk of queued) write(chunk)
        })

      const doFit = (): void => {
        try {
          fit.fit()
        } catch {
          // Container temporarily invisible (tab switch / collapsed): ignore and recompute when visible
        }
      }
      doFit()
      const resizeObserver = new ResizeObserver(doFit)
      resizeObserver.observe(container)
      window.setTimeout(() => {
        doFit()
        terminal.focus()
      }, 30)

      return () => {
        unsubscribeData()
        unsubscribeExit()
        resizeObserver.disconnect()
        dataDisposable.dispose()
        resizeDisposable.dispose()
        terminal.dispose()
        terminalRef.current = null
        fitRef.current = null
      }
      // Theme changes only update options; see the next effect
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionId])

    useEffect(() => {
      if (terminalRef.current) terminalRef.current.options.theme = terminalTheme(isDarkMode)
    }, [isDarkMode])

    return (
      <div className="terminal-emulator" data-terminal-emulator="1">
        <div ref={containerRef} className="terminal-emulator-host" />
        <div
          ref={mirrorRef}
          className="terminal-emulator-mirror"
          data-terminal-text="1"
          aria-hidden="true"
        />
        <style>{terminalEmulatorStyles}</style>
      </div>
    )
  }
)

const terminalEmulatorStyles = `
.terminal-emulator { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; margin: 10px; border-radius: 10px; overflow: hidden; border: 1px solid rgba(127,127,127,.22); }
.terminal-emulator-host { flex: 1; min-height: 0; padding: 8px 4px 8px 10px; }
.terminal-emulator-host .xterm { height: 100%; }
.terminal-emulator-host .xterm-viewport { background: transparent !important; }
.terminal-emulator-mirror { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: pre; pointer-events: none; }
`

TerminalEmulator.displayName = 'TerminalEmulator'

export default TerminalEmulator
