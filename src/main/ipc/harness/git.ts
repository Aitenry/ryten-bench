import { isAbsolute, resolve, sep } from 'node:path'
import logger from 'electron-log'
import type { IpcHandlerMap } from '../register'
import { settingsStore } from '../../context'
import { isReallyInsideRoot } from '../../workspace/selected-roots'
import { readGitCommitDetail, readGitSnapshot } from '../../services/harness/git'
import type {
  GitCommitDetailResult,
  GitReadResult,
  GitScopeRequest
} from '../../../shared/harness/git'

/**
 * Read-only Git IPC for the Start page.
 *
 * The renderer never supplies a command, only the workspace path it is already showing. The path
 * is checked against the configured harness workspace (same boundary as the file explorer) and
 * the service only runs fixed `for-each-ref` / `status` / `log` commands through simple-git, which
 * spawns git without a shell.
 */

function insideConfiguredWorkspace(input: unknown): string | null {
  if (typeof input !== 'string' || !isAbsolute(input)) return null
  const settings = settingsStore.get('harness') as { workspacePath?: string } | undefined
  const configured = settings?.workspacePath
  if (!configured) return null
  const root = resolve(configured)
  const target = resolve(input)
  if (target !== root && !target.startsWith(root + sep)) return null
  return isReallyInsideRoot(target, root) ? target : null
}

function parseScope(value: unknown): GitScopeRequest | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as { kind?: unknown; name?: unknown }
  if (candidate.kind === 'head') return { kind: 'head' }
  if (
    (candidate.kind === 'branch' ||
      candidate.kind === 'remote' ||
      candidate.kind === 'tag') &&
    typeof candidate.name === 'string' &&
    candidate.name.length > 0 &&
    candidate.name.length <= 512
  ) {
    return { kind: candidate.kind, name: candidate.name }
  }
  return null
}

function parseRepoPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return null
  return value
}

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function gitIpcHandlers(): IpcHandlerMap {
  return {
    'harness:git-read': async (
      workspacePath: unknown,
      scope: unknown,
      repoPath: unknown
    ): Promise<GitReadResult> => {
      const safePath = insideConfiguredWorkspace(workspacePath)
      if (!safePath) return { ok: false, code: 'no-workspace' }
      try {
        const result = await readGitSnapshot(
          safePath,
          parseScope(scope),
          parseRepoPath(repoPath)
        )
        if (!result.ok) {
          logger.warn(`[git] Read failed (${result.code}): ${result.detail ?? 'no detail'}`)
        }
        return result
      } catch (error) {
        logger.error('[git] Unexpected read failure:', error)
        return { ok: false, code: 'error', detail: detailOf(error) }
      }
    },
    'harness:git-commit-detail': async (
      workspacePath: unknown,
      repoPath: unknown,
      hash: unknown
    ): Promise<GitCommitDetailResult> => {
      const safePath = insideConfiguredWorkspace(workspacePath)
      if (!safePath) return { ok: false, code: 'no-workspace' }
      try {
        const result = await readGitCommitDetail(
          safePath,
          parseRepoPath(repoPath),
          typeof hash === 'string' ? hash : ''
        )
        if (!result.ok) {
          logger.warn(`[git] Commit detail failed (${result.code}): ${result.detail ?? 'no detail'}`)
        }
        return result
      } catch (error) {
        logger.error('[git] Unexpected commit detail failure:', error)
        return { ok: false, code: 'error', detail: detailOf(error) }
      }
    }
  }
}
