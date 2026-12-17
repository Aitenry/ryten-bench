/**
 * Persistent terminal tool surface (open/send/read/close/list).
 *
 * Security boundary:
 * - `terminal_open` / `terminal_send` are **only available in `danger-full-access` mode**
 *   (the terminal is not sandboxed);
 * - `terminal_read` / `terminal_close` / `terminal_list` are not mode-restricted — reading and
 *   cleanup must always work, otherwise a running terminal could not be closed after the user
 *   switches back to a restricted mode.
 *
 * The real process and session state lives in `terminal-sessions.ts` (no electron/i18n, so
 * integration tests can drive it directly).
 */
import { z } from 'zod'
import { tool, type StructuredToolInterface } from '../../ai/tools'
import { mainFormat } from '../../i18n'
import { getTerminalToolTexts, type TerminalToolTexts } from '../../i18n/tool-results-terminal'
import { isPermissionMode, type PermissionMode } from './permission'
import { permissionGate } from './permission-gate'
import { recordToolFacts } from './tool-result-facts'
import {
  DEFAULT_WAIT_MS,
  MAX_RESULT_CHARS,
  MAX_SESSIONS_PER_TOPIC,
  MAX_WAIT_MS,
  TERMINAL_MAX_COMMAND_CHARS,
  terminalSessions,
  type TerminalErrorCode
} from './terminal-sessions'

/** Tool runtime context: the topic and the permission mode actually in effect for this call */
function contextOf(config: unknown): { topicId: number; mode: PermissionMode } {
  const cfg = config as { configurable?: { topicId?: unknown; sandboxMode?: unknown } } | undefined
  const topicId = typeof cfg?.configurable?.topicId === 'number' ? cfg.configurable.topicId : 0
  const injected = cfg?.configurable?.sandboxMode
  const mode = isPermissionMode(injected) ? injected : permissionGate.modeFor(topicId)
  return { topicId, mode }
}

/** Tool call id injected by the runtime (used to register structured card facts) */
function callIdOf(config: unknown): string | undefined {
  const cfg = config as { configurable?: Record<string, unknown> } | undefined
  const id = cfg?.configurable?.toolCallId
  return typeof id === 'string' ? id : undefined
}

/** Localized permission mode name */
function modeLabel(texts: TerminalToolTexts, mode: PermissionMode): string {
  if (mode === 'read-only') return texts.modeReadOnly
  if (mode === 'workspace-write') return texts.modeWorkspace
  return texts.modeDanger
}

/** Error code → localized text */
function errorText(texts: TerminalToolTexts, error: TerminalErrorCode, detail?: string): string {
  switch (error) {
    case 'too-many-sessions':
      return mainFormat(texts.tooMany, { limit: MAX_SESSIONS_PER_TOPIC })
    case 'invalid-cwd':
      return mainFormat(texts.invalidCwd, { cwd: detail ?? '' })
    case 'no-shell':
      return texts.noShell
    case 'session-not-found':
      return mainFormat(texts.notFound, { id: detail ?? '' })
    case 'session-busy':
      return texts.busy
    case 'session-exited':
      return mainFormat(texts.exited, { code: detail ?? texts.none })
    case 'empty-command':
      return texts.emptyCommand
    case 'command-too-long':
      return mainFormat(texts.tooLongCommand, { max: TERMINAL_MAX_COMMAND_CHARS })
    case 'nul-command':
      return texts.nulCommand
    default:
      return mainFormat(texts.spawnFailed, { message: detail ?? texts.none })
  }
}

/** Build the persistent terminal tool set (not mounted when there is no workspace) */
export function buildTerminalTools(options: { workspacePath?: string }): StructuredToolInterface[] {
  const workspacePath = options.workspacePath
  if (!workspacePath) return []

  const terminalOpen = tool(
    async ({ cwd, shell }, config) => {
      const texts = getTerminalToolTexts()
      const { topicId, mode } = contextOf(config)
      const callId = callIdOf(config)
      if (mode !== 'danger-full-access') {
        const denied = mainFormat(texts.denied, { mode: modeLabel(texts, mode) })
        recordToolFacts(callId, { terminal: { operation: 'open' }, error: denied })
        return denied
      }
      const result = await terminalSessions.open({
        topicId,
        workspaceRoot: workspacePath,
        cwd,
        shell
      })
      if (!result.ok) {
        const message = errorText(texts, result.error, result.detail)
        recordToolFacts(callId, { terminal: { operation: 'open' }, error: message })
        return message
      }
      recordToolFacts(callId, {
        terminal: {
          operation: 'open',
          sessionId: result.session.sessionId,
          shell: result.session.shell,
          cwd: result.session.cwd,
          alive: true
        }
      })
      const opened = mainFormat(texts.opened, {
        id: result.session.sessionId,
        shell: result.session.shell,
        cwd: result.session.cwd
      })
      if (!result.fallbackFrom) return opened
      return [
        opened,
        mainFormat(texts.shellFallback, {
          requested: result.fallbackFrom,
          shell: result.session.shell
        })
      ].join('\n')
    },
    {
      name: 'terminal_open',
      description:
        'Open a persistent shell whose state survives between calls (cd, env vars, venv). The shell is detected automatically for the host system: on Windows PowerShell 7+ (pwsh.exe) if installed, otherwise cmd.exe; on macOS/Linux the user shell ($SHELL) when it is a POSIX shell, otherwise zsh on macOS or bash/sh elsewhere. Omit shell unless a specific shell is required; an unavailable preference falls back to the detected default and reports the shell actually used. danger-full-access only (the shell is unsandboxed). Max 3 sessions per conversation; 10-minute idle timeout.',
      schema: z.object({
        cwd: z
          .string()
          .optional()
          .describe(
            'Working directory, absolute or relative to the workspace root (default: workspace root)'
          ),
        shell: z
          .enum(['pwsh', 'cmd', 'sh'])
          .optional()
          .describe(
            'Optional shell preference: pwsh = PowerShell 7+ (pwsh.exe, not Windows PowerShell 5.1), cmd = Windows cmd.exe, sh = POSIX shell (bash/zsh/sh auto-detected). Omit to auto-select; if unavailable, the platform default is used instead.'
          )
      })
    }
  )

  const terminalSend = tool(
    async ({ session_id, command, wait_ms }, config) => {
      const texts = getTerminalToolTexts()
      const { topicId, mode } = contextOf(config)
      const callId = callIdOf(config)
      void topicId
      if (mode !== 'danger-full-access') {
        const denied = mainFormat(texts.denied, { mode: modeLabel(texts, mode) })
        recordToolFacts(callId, {
          terminal: { operation: 'send', sessionId: session_id, command },
          error: denied
        })
        return denied
      }
      const sent = await terminalSessions.send(session_id, command, wait_ms ?? DEFAULT_WAIT_MS)
      if (!sent.ok) {
        const message = errorText(texts, sent.error)
        recordToolFacts(callId, {
          terminal: { operation: 'send', sessionId: session_id, command },
          error: message
        })
        return message
      }
      const { result } = sent
      recordToolFacts(callId, {
        terminal: {
          operation: 'send',
          sessionId: session_id,
          command,
          timedOut: result.timedOut,
          binary: result.binary,
          unreadChars: result.unreadChars
        }
      })
      const header = mainFormat(texts.sendHeader, { id: session_id })
      const notes: string[] = []
      if (result.timedOut)
        notes.push(mainFormat(texts.timedOut, { wait: wait_ms ?? DEFAULT_WAIT_MS }))
      let body: string
      if (result.binary) {
        body = mainFormat(texts.binaryNote, { chars: result.output.length })
      } else {
        body = result.output.trim() === '' ? texts.outputEmpty : result.output
      }
      if (!result.timedOut && result.unreadChars > 0) {
        notes.push(mainFormat(texts.unreadNote, { chars: result.unreadChars }))
      }
      return [header, ...notes, body].join('\n\n')
    },
    {
      name: 'terminal_send',
      description:
        "Send one command to an open session and wait up to wait_ms for completion (a completion marker is appended). Returns this command's output; on timeout it may still run — use terminal_read instead of resending. danger-full-access only.",
      schema: z.object({
        session_id: z.string().min(1).describe('Session id returned by terminal_open'),
        command: z
          .string()
          .min(1)
          .describe('Command line(s) to run in the session shell; multi-line is allowed'),
        wait_ms: z
          .number()
          .int()
          .min(200)
          .max(MAX_WAIT_MS)
          .optional()
          .describe(
            `How long to wait for completion (default ${DEFAULT_WAIT_MS}ms, max ${MAX_WAIT_MS}ms)`
          )
      })
    }
  )

  const terminalRead = tool(
    async ({ session_id, max_chars }, config) => {
      const texts = getTerminalToolTexts()
      const callId = callIdOf(config)
      const read = terminalSessions.read(session_id, max_chars ?? MAX_RESULT_CHARS)
      if (!read.ok) {
        const message = errorText(texts, read.error, session_id)
        recordToolFacts(callId, {
          terminal: { operation: 'read', sessionId: session_id },
          error: message
        })
        return message
      }
      recordToolFacts(callId, {
        terminal: { operation: 'read', sessionId: session_id, binary: read.binary },
        truncated: read.truncated
      })
      const header = mainFormat(texts.readHeader, { id: session_id })
      const notes: string[] = []
      if (read.truncated) notes.push(texts.readTruncated)
      if (read.droppedChars > 0)
        notes.push(mainFormat(texts.readDropped, { chars: read.droppedChars }))
      const body = read.binary
        ? mainFormat(texts.binaryNote, { chars: read.text.length })
        : read.text.trim() === ''
          ? texts.readEmpty
          : read.text
      return [header, ...notes, body].join('\n\n')
    },
    {
      name: 'terminal_read',
      description:
        'Read output since the last read (incremental; bounded ring buffer). Use after terminal_send times out or to follow a long-running command.',
      schema: z.object({
        session_id: z.string().min(1).describe('Session id returned by terminal_open'),
        max_chars: z
          .number()
          .int()
          .min(1)
          .max(MAX_RESULT_CHARS)
          .optional()
          .describe(`Maximum characters to read (default ${MAX_RESULT_CHARS})`)
      })
    }
  )

  const terminalClose = tool(
    async ({ session_id }, config) => {
      const texts = getTerminalToolTexts()
      const callId = callIdOf(config)
      const closed = terminalSessions.close(session_id)
      recordToolFacts(callId, {
        terminal: { operation: 'close', sessionId: session_id, alive: false }
      })
      return mainFormat(closed.found ? texts.closed : texts.closeNotFound, { id: session_id })
    },
    {
      name: 'terminal_close',
      description:
        'Close a session and terminate its process tree (idempotent). Always allowed, in every mode, so a running terminal can always be cleaned up.',
      schema: z.object({
        session_id: z.string().min(1).describe('Session id returned by terminal_open')
      })
    }
  )

  const terminalList = tool(
    async (_args, config) => {
      const texts = getTerminalToolTexts()
      const { topicId } = contextOf(config)
      const callId = callIdOf(config)
      const sessions = terminalSessions.list(topicId)
      recordToolFacts(callId, {
        terminal: { operation: 'list', sessionCount: sessions.length }
      })
      if (sessions.length === 0) return texts.listEmpty
      const header = mainFormat(texts.listHeader, { count: sessions.length })
      const items = sessions.map((session) =>
        mainFormat(texts.listItem, {
          id: session.sessionId,
          shell: session.shell,
          cwd: session.cwd,
          state: session.alive ? texts.stateAlive : texts.stateDead,
          unread: session.unreadChars
        })
      )
      return [header, ...items].join('\n')
    },
    {
      name: 'terminal_list',
      description: "List this conversation's terminal sessions: shell, cwd, liveness, unread size.",
      schema: z.object({})
    }
  )

  return [terminalOpen, terminalSend, terminalRead, terminalClose, terminalList]
}
