/**
 * PATH resolution for child processes launched from the Electron GUI.
 *
 * On macOS (Finder/Dock) and Linux desktop launchers, the process PATH is often minimal
 * (`/usr/bin:/bin:/usr/sbin:/sbin`), so tools installed through Homebrew, nvm or ~/.local/bin are
 * invisible to MCP stdio servers, sandboxed commands and "open in app" detection. Resolve the login
 * shell PATH once (bounded) and merge it with the current PATH and common user bin directories.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, posix } from 'node:path'

const LOGIN_PATH_MARKER = '__RYTEN_LOGIN_PATH__'

/** Merge PATH-like strings preserving order and dropping empty/duplicate entries */
export function mergePathEntries(entries: readonly string[], separator = delimiter): string {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const entry of entries) {
    for (const part of entry.split(separator)) {
      const trimmed = part.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      merged.push(trimmed)
    }
  }
  return merged.join(separator)
}

/** Common user-level bin directories for POSIX desktop launches */
export function fallbackPathEntries(platform: string, home: string = homedir()): string[] {
  if (platform === 'win32') return []
  if (platform === 'darwin') {
    return [
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      '/usr/local/sbin',
      posix.join(home, '.local', 'bin')
    ]
  }
  return [posix.join(home, '.local', 'bin'), posix.join(home, 'bin')]
}

function isPosixLoginShell(shell: string): boolean {
  const base = shell.trim().split(/[\\/]/).pop()?.toLowerCase() ?? ''
  return /^(bash|zsh|sh|dash|ksh|mksh|ash)$/.test(base)
}

/** Ask the login shell for its PATH once; null when unavailable/timed out */
function probeLoginShellPath(
  platform: string,
  shell: string | undefined,
  env: NodeJS.ProcessEnv
): string | null {
  const configured = typeof shell === 'string' ? shell.trim() : ''
  const executable =
    configured && existsSync(configured) && isPosixLoginShell(configured)
      ? configured
      : platform === 'darwin'
        ? '/bin/zsh'
        : '/bin/sh'
  if (!existsSync(executable)) return null
  try {
    const result = spawnSync(
      executable,
      ['-ilc', `printf '${LOGIN_PATH_MARKER}%s' "$PATH"`],
      { timeout: 2_500, encoding: 'utf8', windowsHide: true, env }
    )
    if (result.status !== 0 || typeof result.stdout !== 'string') return null
    const index = result.stdout.lastIndexOf(LOGIN_PATH_MARKER)
    if (index < 0) return null
    const line = result.stdout.slice(index + LOGIN_PATH_MARKER.length).split(/[\r\n]/)[0] ?? ''
    return line.trim() || null
  } catch {
    return null
  }
}

let cachedResolvedPath: string | null = null

/** PATH for child processes; injectable options keep tests free of real shell probes */
export function resolveProcessPath(
  options: { platform?: string; env?: NodeJS.ProcessEnv } = {}
): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const current = env.PATH ?? env.Path ?? ''
  if (platform === 'win32') return current
  if (options.env === undefined && cachedResolvedPath !== null) return cachedResolvedPath
  const probed = probeLoginShellPath(platform, env.SHELL, env)
  const fallback = fallbackPathEntries(platform, env.HOME || homedir()).filter((entry) =>
    existsSync(entry)
  )
  const resolved = mergePathEntries([probed ?? '', current, ...fallback])
  if (options.env === undefined) cachedResolvedPath = resolved
  return resolved
}

/** Test hook: clear the cached resolved PATH */
export function resetResolvedProcessPathForTests(): void {
  cachedResolvedPath = null
}
