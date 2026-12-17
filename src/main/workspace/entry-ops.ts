/**
 * Filesystem operations behind the workspace explorer's context menu and toolbar.
 *
 * Why this module exists instead of inline IPC code:
 * - every operation must re-check path containment at the realpath level so a symlink inside the
 *   workspace cannot be used to create, rename or delete files outside the root;
 * - collision handling differs between platforms (`fs.rename` overwrites files on POSIX and some
 *   Windows configurations), so existence is checked explicitly;
 * - the functions take explicit paths and return typed results, which keeps them testable with a
 *   temp directory and no Electron runtime.
 *
 * The IPC layer remains responsible for resolving the active workspace root, logging and
 * broadcasting side effects (change-history rebasing, watcher dedupe).
 */
import * as fs from 'fs'
import * as path from 'path'
import {
  validateWorkspaceEntryName,
  type WorkspaceEntryErrorCode,
  type WorkspaceEntryKind,
  type WorkspaceEntryOpResult
} from '../../shared/harness/workspace-entry'
import { isPathInsideRoot } from './selected-roots'

function failure(
  code: WorkspaceEntryErrorCode,
  extra: { message?: string } = {}
): WorkspaceEntryOpResult {
  return { ok: false, code, ...extra }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function samePath(a: string, b: string): boolean {
  const key = (value: string): string => {
    const resolved = path.resolve(value).replace(/[\\/]+$/, '') || path.sep
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  return key(a) === key(b)
}

async function resolveExistingDirectory(
  directory: string
): Promise<{ ok: true; path: string } | { ok: false; result: WorkspaceEntryOpResult }> {
  try {
    const stat = await fs.promises.stat(directory)
    if (!stat.isDirectory()) return { ok: false, result: failure('not-allowed') }
    return { ok: true, path: await fs.promises.realpath(directory) }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { ok: false, result: failure('not-found') }
    return { ok: false, result: failure('failed', { message: errorMessage(error) }) }
  }
}

async function pathExists(candidate: string): Promise<boolean | null> {
  try {
    await fs.promises.lstat(candidate)
    return true
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false
    return null
  }
}

/**
 * Whether `candidate` names the same directory entry as `source` (not a different entry that
 * merely collides by name). Needed for case-only renames on case-insensitive filesystems.
 */
async function sameExistingEntry(
  source: string,
  candidate: string,
  sourceStat: fs.Stats
): Promise<boolean> {
  try {
    const candidateStat = await fs.promises.lstat(candidate)
    if (
      sourceStat.ino !== 0 &&
      candidateStat.ino !== 0 &&
      sourceStat.dev === candidateStat.dev &&
      sourceStat.ino === candidateStat.ino
    ) {
      return true
    }
    const [sourceReal, candidateReal] = await Promise.all([
      fs.promises.realpath(source),
      fs.promises.realpath(candidate)
    ])
    return process.platform === 'win32' || process.platform === 'darwin'
      ? sourceReal.toLowerCase() === candidateReal.toLowerCase()
      : sourceReal === candidateReal
  } catch {
    return false
  }
}

export interface CreateWorkspaceEntryInput {
  workspaceRoot: string
  parentPath: string
  name: string
  kind: WorkspaceEntryKind
}

/** Create an empty file or directory directly inside `parentPath`. */
export async function createWorkspaceEntry(
  input: CreateWorkspaceEntryInput
): Promise<WorkspaceEntryOpResult> {
  if (input.kind !== 'file' && input.kind !== 'directory') return failure('not-allowed')
  const root = path.resolve(input.workspaceRoot)
  const parent = path.resolve(input.parentPath)
  if (!isPathInsideRoot(parent, root)) return failure('outside-workspace')

  const checked = validateWorkspaceEntryName(input.name, process.platform)
  if (!checked.ok) return { ok: false, code: 'invalid-name', reason: checked.reason }

  let realRoot: string
  try {
    realRoot = await fs.promises.realpath(root)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return failure('not-found')
    return failure('failed', { message: errorMessage(error) })
  }
  const resolvedParent = await resolveExistingDirectory(parent)
  if (!resolvedParent.ok) return resolvedParent.result
  if (!isPathInsideRoot(resolvedParent.path, realRoot)) return failure('outside-workspace')

  const target = path.join(parent, checked.name)
  if (!isPathInsideRoot(target, root)) return failure('outside-workspace')
  const exists = await pathExists(target)
  if (exists === true) return failure('exists')
  if (exists === null) return failure('failed', { message: 'Could not inspect the target path' })

  try {
    if (input.kind === 'directory') {
      await fs.promises.mkdir(target)
    } else {
      // `wx` keeps a concurrent create from being silently overwritten.
      await fs.promises.writeFile(target, '', { encoding: 'utf-8', flag: 'wx' })
    }
    return { ok: true, path: target, isDirectory: input.kind === 'directory' }
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EEXIST') return failure('exists')
    if (code === 'ENOENT') return failure('not-found')
    return failure('failed', { message: errorMessage(error) })
  }
}

export interface RenameWorkspaceEntryInput {
  workspaceRoot: string
  targetPath: string
  newName: string
}

/** Rename an entry in place (same parent directory); never allowed on the workspace root. */
export async function renameWorkspaceEntry(
  input: RenameWorkspaceEntryInput
): Promise<WorkspaceEntryOpResult> {
  const root = path.resolve(input.workspaceRoot)
  const source = path.resolve(input.targetPath)
  if (!isPathInsideRoot(source, root)) return failure('outside-workspace')
  if (samePath(source, root)) return failure('not-allowed')

  const checked = validateWorkspaceEntryName(input.newName, process.platform)
  if (!checked.ok) return { ok: false, code: 'invalid-name', reason: checked.reason }

  let sourceStat: fs.Stats
  try {
    sourceStat = await fs.promises.lstat(source)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return failure('not-found')
    return failure('failed', { message: errorMessage(error) })
  }

  const parent = path.dirname(source)
  if (!isPathInsideRoot(parent, root)) return failure('outside-workspace')

  let realRoot: string
  let realParent: string
  try {
    realRoot = await fs.promises.realpath(root)
    realParent = await fs.promises.realpath(parent)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return failure('not-found')
    return failure('failed', { message: errorMessage(error) })
  }
  // A symlinked parent directory may point outside the workspace even though the source string
  // looks contained.
  if (!isPathInsideRoot(realParent, realRoot)) return failure('outside-workspace')

  const target = path.join(parent, checked.name)
  if (!isPathInsideRoot(target, root)) return failure('outside-workspace')
  const isDirectory = sourceStat.isDirectory()

  if (checked.name === path.basename(source)) {
    return { ok: true, path: source, oldPath: source, isDirectory }
  }

  const targetExists = await pathExists(target)
  if (targetExists === null) {
    return failure('failed', { message: 'Could not inspect the target path' })
  }
  if (targetExists && !(await sameExistingEntry(source, target, sourceStat))) {
    return failure('exists')
  }

  try {
    await fs.promises.rename(source, target)
    return { ok: true, path: target, oldPath: source, isDirectory }
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EEXIST' || code === 'ENOTEMPTY') return failure('exists')
    if (code === 'ENOENT') return failure('not-found')
    return failure('failed', { message: errorMessage(error) })
  }
}

export interface DeleteWorkspaceEntryInput {
  workspaceRoot: string
  targetPath: string
}

/** Permanently delete a file, symlink, or directory tree; the workspace root is protected. */
export async function deleteWorkspaceEntry(
  input: DeleteWorkspaceEntryInput
): Promise<WorkspaceEntryOpResult> {
  const root = path.resolve(input.workspaceRoot)
  const source = path.resolve(input.targetPath)
  if (!isPathInsideRoot(source, root)) return failure('outside-workspace')
  if (samePath(source, root)) return failure('not-allowed')

  let sourceStat: fs.Stats
  try {
    // lstat intentionally does not follow symlinks: a symlink inside the workspace is deleted
    // itself without touching the target it points at.
    sourceStat = await fs.promises.lstat(source)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return failure('not-found')
    return failure('failed', { message: errorMessage(error) })
  }

  const parent = path.dirname(source)
  if (!isPathInsideRoot(parent, root)) return failure('outside-workspace')
  try {
    const [realRoot, realParent] = await Promise.all([
      fs.promises.realpath(root),
      fs.promises.realpath(parent)
    ])
    if (!isPathInsideRoot(realParent, realRoot)) return failure('outside-workspace')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return failure('not-found')
    return failure('failed', { message: errorMessage(error) })
  }

  try {
    await fs.promises.rm(source, { recursive: true, force: false })
    return { ok: true, path: source, isDirectory: sourceStat.isDirectory() }
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') return failure('not-found')
    return failure('failed', { message: errorMessage(error) })
  }
}
