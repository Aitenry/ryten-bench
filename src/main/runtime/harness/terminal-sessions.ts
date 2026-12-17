/**
 * Persistent terminal session layer: really starts a long-lived shell (pwsh / cmd / POSIX
 * bash/zsh/sh) and splits output at the completion marker.
 *
 * Security boundary: **usable only in the `danger-full-access` tier** — this module performs no
 * isolation and matches the existing `execute` behavior at the full-permission tier; the tier
 * check lives in the tool layer (`terminal-tools.ts`), while this layer only manages processes.
 *
 * This module **does not import electron / i18n**: errors come back as stable codes that the tool
 * layer translates; that also lets the node integration tests bundled by esbuild drive it
 * directly (real shell, really started).
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import * as path from 'node:path'
import {
  MAX_COMMAND_CHARS,
  OutputRing,
  buildCommandLine,
  createSentinel,
  looksBinary,
  normalizeCommand,
  posixShellCandidates,
  selectTerminalShell,
  splitAtSentinel,
  stripAnsi,
  stripSentinelLines,
  truncateTail,
  type PosixShellSpec,
  type ShellSpec,
  type TerminalShell
} from './terminal-core'

/** Maximum terminal sessions per topic */
export const MAX_SESSIONS_PER_TOPIC = 3
/** How long a session may be idle before it is closed (ms) */
export const IDLE_TIMEOUT_MS = 10 * 60_000
/** Default wait time and cap for `terminal_send` (ms) */
export const DEFAULT_WAIT_MS = 15_000
export const MAX_WAIT_MS = 60_000
/** Cap on output returned to the model per read (characters) */
export const MAX_RESULT_CHARS = 50_000
/** Cap on waiting for the shell to become ready when opening a session */
const INIT_WAIT_MS = 8_000

/** Stable error codes (translated into UI language by the tool layer) */
export type TerminalErrorCode =
  | 'too-many-sessions'
  | 'no-shell'
  | 'invalid-cwd'
  | 'session-not-found'
  | 'session-busy'
  | 'session-exited'
  | 'empty-command'
  | 'command-too-long'
  | 'nul-command'
  | 'spawn-failed'

/** Observability status of a persistent terminal session */
export type TerminalSessionStatus = 'idle' | 'running' | 'exited'

export interface TerminalSessionView {
  sessionId: string
  topicId: number
  shell: TerminalShell
  cwd: string
  createdAt: number
  alive: boolean
  unreadChars: number
  /** running = a command is waiting for its completion marker; idle = shell ready; exited = process ended */
  status: TerminalSessionStatus
  /** Command currently waiting for completion (present only while status === 'running') */
  runningCommand?: string
  /** Timestamp when runningCommand was sent */
  runningSince?: number
  /** Most recent command sent to this session */
  lastCommand?: string
  /** The most recent command hit the wait timeout and may still be running in the shell */
  lastCommandTimedOut?: boolean
  lastActivityAt: number
}

export interface TerminalSendResult {
  /** This round's output with ANSI cleaned */
  output: string
  /** Wait timed out (the command may still be running; keep reading with terminal_read) */
  timedOut: boolean
  /** Output looks binary (the body has been omitted) */
  binary: boolean
  /** Still-unread output (characters) */
  unreadChars: number
}

/** Non-consuming transcript snapshot for the observability UI */
export type TerminalTranscriptResult =
  | {
      ok: true
      session: TerminalSessionView
      /** Raw transcript (ANSI kept, completion markers removed) for xterm rendering */
      text: string
      /** Plain transcript (ANSI stripped) for copy / detail views */
      plainText: string
      truncated: boolean
      droppedChars: number
      binary: boolean
    }
  | { ok: false; error: TerminalErrorCode }

/**
 * Session change notification for the user-facing observer (wired to renderer events by IPC).
 * `session` = opened/closed/status/unread change; `output` = transcript output arrived;
 * `command` = command started or finished.
 */
export interface TerminalSessionEvent {
  topicId: number
  sessionId: string
  kind: 'session' | 'output' | 'command'
}

export type TerminalSessionListener = (event: TerminalSessionEvent) => void

interface PendingCommand {
  sentinel: string
  buffer: string
  resolve: (result: TerminalSendResult) => void
  timer: NodeJS.Timeout
}

interface SessionRecord {
  id: string
  topicId: number
  shell: ShellSpec
  cwd: string
  child: ChildProcessWithoutNullStreams
  ring: OutputRing
  /** Separate bounded scrollback for the observer UI; model `terminal_read` never drains it */
  transcript: OutputRing
  pending: PendingCommand | null
  alive: boolean
  createdAt: number
  lastUsedAt: number
  lastActivityAt: number
  exitCode: number | null
  runningCommand: string | null
  runningSince: number | null
  lastCommand: string | null
  lastCommandTimedOut: boolean
}

/** Session open result (error code and detail kept separate so the tool layer can localize) */
export type TerminalOpenResult =
  | {
      ok: true
      session: TerminalSessionView
      initOutput: string
      /** Set when the requested shell was unavailable and the platform default was used */
      fallbackFrom?: TerminalShell
    }
  | { ok: false; error: TerminalErrorCode; detail?: string }

/** Cached result of runtime shell discovery */
interface ShellProbeState {
  pwshAvailable: boolean
  posixShell: PosixShellSpec | null
}

/**
 * Process-level terminal session manager.
 *
 * Sessions belong to a topic (topicId), at most {@link MAX_SESSIONS_PER_TOPIC}; a background
 * timer reclaims them after {@link IDLE_TIMEOUT_MS} of idleness; the system wiring layer calls
 * `closeAll` when the application exits.
 */
export class TerminalSessionManager {
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly listeners = new Set<TerminalSessionListener>()
  private idleTimer: NodeJS.Timeout | null = null
  private shellProbe: ShellProbeState | null = null

  /** Subscribe to session changes (observability UI); returns an unsubscribe function */
  subscribe(listener: TerminalSessionListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(event: TerminalSessionEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // Observer failures must never break the model's terminal I/O
      }
    }
  }

  /**
   * Whether pwsh (PowerShell 7+, `pwsh.exe`) is available (probe result cached).
   * Windows PowerShell 5.1 (`powershell.exe`) is not pwsh; when it is the only PowerShell present
   * the shell selection falls back to cmd.
   */
  hasPwsh(): boolean {
    return this.probeShells().pwshAvailable
  }

  /** Probe `pwsh.exe` once on Windows; skipped elsewhere because it is Windows-only */
  private probePwsh(): boolean {
    try {
      const probe = spawnSync('pwsh.exe', ['-NoLogo', '-NoProfile', '-Command', 'exit 0'], {
        timeout: 3_000,
        windowsHide: true,
        stdio: 'ignore'
      })
      return probe.status === 0
    } catch {
      return false
    }
  }

  /**
   * Probe POSIX shell candidates in preference order and return the first one that actually runs.
   * Honors `$SHELL` when it is a supported POSIX shell, then falls back to the platform default
   * (zsh on macOS, bash elsewhere) and finally sh (Alpine/BusyBox).
   */
  private probePosixShell(): PosixShellSpec | null {
    for (const candidate of posixShellCandidates(process.platform, process.env.SHELL)) {
      try {
        const probe = spawnSync(candidate.command, ['-c', 'exit 0'], {
          timeout: 3_000,
          windowsHide: true,
          stdio: 'ignore'
        })
        if (probe.status === 0) return candidate
      } catch {
        // Missing / non-executable candidate: try the next one
      }
    }
    return null
  }

  /** Cached shell discovery for the current platform */
  private probeShells(): ShellProbeState {
    if (this.shellProbe) return this.shellProbe
    this.shellProbe =
      process.platform === 'win32'
        ? { pwshAvailable: this.probePwsh(), posixShell: null }
        : { pwshAvailable: false, posixShell: this.probePosixShell() }
    return this.shellProbe
  }

  /** Open a session (used by tools and tests) */
  async open(options: {
    topicId: number
    workspaceRoot: string
    cwd?: string
    shell?: TerminalShell
    /** Test only: skip the init wait (not skipped by default) */
    initTimeoutMs?: number
  }): Promise<TerminalOpenResult> {
    const forTopic = [...this.sessions.values()].filter((item) => item.topicId === options.topicId)
    if (forTopic.length >= MAX_SESSIONS_PER_TOPIC) {
      return { ok: false, error: 'too-many-sessions' }
    }

    const requested: TerminalShell | undefined = options.shell
    const probe = this.probeShells()
    const selection = selectTerminalShell(
      process.platform,
      requested,
      probe.pwshAvailable,
      {
        posixShell: probe.posixShell,
        cmdCommand: process.env.ComSpec || 'cmd.exe'
      }
    )
    if (!selection) return { ok: false, error: 'no-shell' }
    const shell: ShellSpec = selection.shell

    const cwd = path.resolve(options.workspaceRoot, options.cwd ?? '.')
    try {
      if (!statSync(cwd).isDirectory()) return { ok: false, error: 'invalid-cwd', detail: cwd }
    } catch {
      return { ok: false, error: 'invalid-cwd', detail: cwd }
    }

    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(shell.command, shell.args, {
        cwd,
        env: { ...process.env, TERM: 'dumb', NO_COLOR: '1' },
        windowsHide: true,
        // POSIX: own process group so terminate() can kill the whole tree via kill(-pid)
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (err) {
      return {
        ok: false,
        error: 'spawn-failed',
        detail: err instanceof Error ? err.message : String(err)
      }
    }

    const session: SessionRecord = {
      id: `term-${randomUUID().slice(0, 8)}`,
      topicId: options.topicId,
      shell,
      cwd,
      child,
      ring: new OutputRing(),
      transcript: new OutputRing(),
      pending: null,
      alive: true,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      lastActivityAt: Date.now(),
      exitCode: null,
      runningCommand: null,
      runningSince: null,
      lastCommand: null,
      lastCommandTimedOut: false
    }

    child.stdout.on('data', (chunk: Buffer) => this.onData(session, chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => this.onData(session, chunk.toString('utf8')))
    child.stdin.on('error', () => {
      // Writing after the process has exited raises EPIPE: let the exit handler deal with it, do
      // not throw here
    })
    child.on('exit', (code) => {
      session.alive = false
      session.exitCode = code
      const tracked = this.sessions.get(session.id) === session
      if (session.runningCommand !== null) {
        session.runningCommand = null
        session.runningSince = null
      }
      if (session.pending) {
        const pending = session.pending
        session.pending = null
        clearTimeout(pending.timer)
        pending.resolve({
          output: stripAnsi(pending.buffer),
          timedOut: false,
          binary: false,
          unreadChars: session.ring.unreadChars
        })
      }
      if (tracked) this.emit({ topicId: session.topicId, sessionId: session.id, kind: 'session' })
    })

    // Register before init so the observer transcript captures shell initialization output.
    this.sessions.set(session.id, session)
    // Inject the init commands (suppress the prompt) and wait for them to finish, so output is
    // clean once open returns
    const init = await this.runInit(session, options.initTimeoutMs ?? INIT_WAIT_MS)
    if (!init.ok) {
      this.sessions.delete(session.id)
      this.terminate(session)
      return { ok: false, error: 'spawn-failed', detail: init.output }
    }

    this.ensureIdleTimer()
    this.emit({ topicId: session.topicId, sessionId: session.id, kind: 'session' })
    return {
      ok: true,
      session: this.viewOf(session),
      initOutput: init.output,
      ...(selection.fallbackFrom ? { fallbackFrom: selection.fallbackFrom } : {})
    }
  }

  /** Send a command and wait for the completion marker (or timeout) */
  async send(
    sessionId: string,
    rawCommand: string,
    waitMs: number = DEFAULT_WAIT_MS
  ): Promise<{ ok: true; result: TerminalSendResult } | { ok: false; error: TerminalErrorCode }> {
    const session = this.sessions.get(sessionId)
    if (!session) return { ok: false, error: 'session-not-found' }
    if (!session.alive) return { ok: false, error: 'session-exited' }
    const normalized = normalizeCommand(rawCommand)
    if (!normalized.ok) {
      return {
        ok: false,
        error:
          normalized.reason === 'empty'
            ? 'empty-command'
            : normalized.reason === 'too-long'
              ? 'command-too-long'
              : 'nul-command'
      }
    }
    if (session.pending) return { ok: false, error: 'session-busy' }

    const timeout = Math.max(200, Math.min(MAX_WAIT_MS, Math.floor(waitMs)))
    const sentinel = createSentinel(randomUUID())
    const startedAt = Date.now()
    // Append a prompt line to the observer transcript so commands stay readable even though
    // piped shells do not echo input (the model-facing ring stays raw output only)
    const promptPrefix = session.transcript.unreadChars > 0 ? '\r\n' : ''
    session.transcript.push(
      `${promptPrefix}\u001b[36m$ ${normalized.command.replace(/\r?\n/g, '\n$ ')}\u001b[0m\r\n`
    )
    session.lastCommand = normalized.command
    session.lastCommandTimedOut = false
    session.runningCommand = normalized.command
    session.runningSince = startedAt
    session.lastActivityAt = startedAt
    const result = new Promise<TerminalSendResult>((resolve) => {
      session.pending = {
        sentinel,
        buffer: '',
        resolve,
        timer: setTimeout(() => {
          const pending = session.pending
          if (!pending) return
          session.pending = null
          session.runningCommand = null
          session.runningSince = null
          session.lastCommandTimedOut = true
          session.lastActivityAt = Date.now()
          this.emit({ topicId: session.topicId, sessionId: session.id, kind: 'command' })
          pending.resolve({
            output: this.cleanOutput(pending.buffer),
            timedOut: true,
            binary: false,
            unreadChars: session.ring.unreadChars
          })
        }, timeout)
      }
    })
    session.lastUsedAt = Date.now()
    this.emit({ topicId: session.topicId, sessionId: session.id, kind: 'command' })
    try {
      session.child.stdin.write(buildCommandLine(normalized.command, sentinel, session.shell))
    } catch {
      // TS control flow does not know about the synchronous assignment inside the Promise
      // executor, so annotate the type explicitly
      const pending = session.pending as PendingCommand | null
      session.pending = null
      session.runningCommand = null
      session.runningSince = null
      this.emit({ topicId: session.topicId, sessionId: session.id, kind: 'command' })
      if (pending) {
        clearTimeout(pending.timer)
        pending.resolve({ output: '', timedOut: false, binary: false, unreadChars: 0 })
      }
      return { ok: false, error: 'session-exited' }
    }
    return { ok: true, result: await result }
  }

  /** Read the session's incremental output since the last read */
  read(
    sessionId: string,
    maxChars: number = MAX_RESULT_CHARS
  ):
    | { ok: true; text: string; truncated: boolean; droppedChars: number; binary: boolean }
    | { ok: false; error: TerminalErrorCode } {
    const session = this.sessions.get(sessionId)
    if (!session) return { ok: false, error: 'session-not-found' }
    const drained = session.ring.drain(maxChars)
    const text = stripSentinelLines(stripAnsi(drained.text))
    this.emit({ topicId: session.topicId, sessionId: session.id, kind: 'session' })
    return {
      ok: true,
      text,
      truncated: drained.truncated,
      droppedChars: drained.dropped,
      binary: looksBinary(text)
    }
  }

  /** Non-consuming snapshot of the observer transcript (full scrollback, not the unread ring) */
  transcript(
    sessionId: string,
    maxChars: number = MAX_RESULT_CHARS
  ): TerminalTranscriptResult {
    const session = this.sessions.get(sessionId)
    if (!session) return { ok: false, error: 'session-not-found' }
    const limit = Math.max(1, Math.floor(maxChars))
    const snap = session.transcript.snapshot(limit)
    const text = stripSentinelLines(snap.text)
    const plainText = stripAnsi(text)
    return {
      ok: true,
      session: this.viewOf(session),
      text,
      plainText,
      truncated: snap.truncated,
      droppedChars: snap.dropped,
      binary: looksBinary(plainText)
    }
  }

  /** Close a session (terminate the whole tree; idempotent) */
  close(sessionId: string): { ok: true; found: boolean; exitCode: number | null } {
    const session = this.sessions.get(sessionId)
    if (!session) return { ok: true, found: false, exitCode: null }
    this.terminate(session)
    this.sessions.delete(sessionId)
    this.emit({ topicId: session.topicId, sessionId: session.id, kind: 'session' })
    return { ok: true, found: true, exitCode: session.exitCode }
  }

  /** List the sessions of a topic */
  list(topicId: number): TerminalSessionView[] {
    return [...this.sessions.values()]
      .filter((session) => session.topicId === topicId)
      .map((session) => this.viewOf(session))
  }

  /** Close all sessions of a topic (used when a topic is deleted/switched) */
  closeTopic(topicId: number): void {
    for (const session of [...this.sessions.values()]) {
      if (session.topicId === topicId) this.close(session.id)
    }
  }

  /** Close all sessions (used on application exit) */
  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id)
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
  }

  /** Current number of active sessions (for tests/diagnostics) */
  get activeCount(): number {
    return this.sessions.size
  }

  /** Session view */
  viewOf(session: SessionRecord): TerminalSessionView {
    const status: TerminalSessionStatus = !session.alive
      ? 'exited'
      : session.runningCommand !== null
        ? 'running'
        : 'idle'
    return {
      sessionId: session.id,
      topicId: session.topicId,
      shell: session.shell.kind,
      cwd: session.cwd,
      createdAt: session.createdAt,
      alive: session.alive,
      unreadChars: session.ring.unreadChars,
      status,
      ...(session.runningCommand !== null ? { runningCommand: session.runningCommand } : {}),
      ...(session.runningSince !== null ? { runningSince: session.runningSince } : {}),
      ...(session.lastCommand !== null ? { lastCommand: session.lastCommand } : {}),
      ...(session.lastCommandTimedOut ? { lastCommandTimedOut: true } : {}),
      lastActivityAt: session.lastActivityAt
    }
  }

  /** Output arrived: add it to the ring buffer + try to split out the completion marker if a command is waiting */
  private onData(session: SessionRecord, text: string): void {
    session.lastUsedAt = Date.now()
    session.lastActivityAt = session.lastUsedAt
    session.ring.push(text)
    const tracked = this.sessions.get(session.id) === session
    if (tracked) {
      session.transcript.push(text)
      this.emit({ topicId: session.topicId, sessionId: session.id, kind: 'output' })
    }
    const pending = session.pending
    if (!pending) return
    pending.buffer += text
    const split = splitAtSentinel(pending.buffer, pending.sentinel)
    if (!split) return
    session.pending = null
    session.runningCommand = null
    session.runningSince = null
    session.lastCommandTimedOut = false
    session.lastActivityAt = Date.now()
    clearTimeout(pending.timer)
    if (tracked) this.emit({ topicId: session.topicId, sessionId: session.id, kind: 'command' })
    pending.resolve({
      output: this.cleanOutput(split.output),
      timedOut: false,
      binary: looksBinary(split.output),
      unreadChars: session.ring.unreadChars
    })
  }

  /** Clean ANSI, truncate the tail, fall back for empty output */
  private cleanOutput(text: string): string {
    const cleaned = stripAnsi(stripSentinelLines(text))
      .replace(/^\r?\n/, '')
      .replace(/\r/g, '')
    return truncateTail(cleaned, MAX_RESULT_CHARS).text
  }

  /** Run the init commands and wait for the completion marker */
  private runInit(
    session: SessionRecord,
    timeoutMs: number
  ): Promise<{ ok: true; output: string } | { ok: false; output: string }> {
    const sentinel = createSentinel(randomUUID())
    // When stdin is a pipe, cmd prints its prompt only once **before the first command** (no
    // newline); an empty echo must flush that line first, otherwise the first command's
    // completion marker gets appended to the prompt.
    const flushLine =
      session.shell.kind === 'cmd'
        ? 'echo.'
        : session.shell.kind === 'pwsh'
          ? "Write-Output ''"
          : 'echo'
    const payload =
      session.shell.initCommands.map((command) => `${command}${session.shell.newline}`).join('') +
      `${flushLine}${session.shell.newline}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        session.pending = null
        resolve({ ok: false, output: 'shell init timeout' })
      }, timeoutMs)
      session.pending = {
        sentinel,
        buffer: '',
        timer,
        resolve: (result) => {
          clearTimeout(timer)
          resolve({ ok: true, output: result.output })
        }
      }
      try {
        session.child.stdin.write(`${payload}echo ${sentinel}${session.shell.newline}`)
      } catch (err) {
        clearTimeout(timer)
        session.pending = null
        resolve({ ok: false, output: err instanceof Error ? err.message : String(err) })
      }
    })
  }

  /** Terminate the whole tree */
  private terminate(session: SessionRecord): void {
    session.alive = false
    session.runningCommand = null
    session.runningSince = null
    if (session.pending) {
      const pending = session.pending
      session.pending = null
      clearTimeout(pending.timer)
      pending.resolve({
        output: this.cleanOutput(pending.buffer),
        timedOut: false,
        binary: false,
        unreadChars: session.ring.unreadChars
      })
    }
    if (process.platform === 'win32' && typeof session.child.pid === 'number') {
      try {
        spawn('taskkill', ['/pid', String(session.child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        })
      } catch {
        // Ignore: the process may have already exited
      }
      return
    }
    const pid = session.child.pid
    if (process.platform !== 'win32' && typeof pid === 'number') {
      try {
        // The shell is a detached process-group leader on POSIX: negative pid targets its tree
        process.kill(-pid, 'SIGKILL')
        return
      } catch {
        // Process group already gone or not a group leader: fall back to the direct child
      }
    }
    try {
      session.child.kill('SIGKILL')
    } catch {
      // Same as above
    }
  }

  /** Idle-reclaim timer (60s granularity) */
  private ensureIdleTimer(): void {
    if (this.idleTimer) return
    this.idleTimer = setInterval(() => {
      const deadline = Date.now() - IDLE_TIMEOUT_MS
      for (const session of [...this.sessions.values()]) {
        if (session.lastUsedAt < deadline) this.close(session.id)
      }
      if (this.sessions.size === 0 && this.idleTimer) {
        clearInterval(this.idleTimer)
        this.idleTimer = null
      }
    }, 60_000)
    this.idleTimer.unref?.()
  }
}

/** Process-level singleton (shared by the tool layer and system exit cleanup) */
export const terminalSessions = new TerminalSessionManager()

/** Command length cap (referenced by the tool schema validation message) */
export const TERMINAL_MAX_COMMAND_CHARS = MAX_COMMAND_CHARS
