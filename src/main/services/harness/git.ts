import { promises as fs } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { simpleGit } from 'simple-git'
import {
  GIT_COMMIT_META_FORMAT,
  GIT_LOG_FORMAT,
  GIT_REF_FORMAT,
  buildWorkingTree,
  parseCommitMetaOutput,
  parseLogOutput,
  parseNumstatOutput,
  parsePorcelainStatus,
  parseRefsOutput,
  selectRepository,
  type GitCommitDetailResult,
  type GitCommitInfo,
  type GitReadResult,
  type GitRefInfo,
  type GitRepositoryInfo,
  type GitScopeInfo,
  type GitScopeRequest,
  type GitWorkingTree
} from '../../../shared/harness/git.ts'

/**
 * Read-only Git snapshot for the Start page.
 *
 * The workspace may contain several independent repositories (nested projects, submodules, ...),
 * and it may itself be a subdirectory of a larger repository. We discover both the containing
 * repository and repositories under the workspace, bound the scan, then run git only in the
 * selected repository. The caller (IPC layer) owns the workspace path boundary; `repoPath` is
 * matched against the discovered list, so an arbitrary path can never become a git working
 * directory here.
 */

const LOG_LIMIT = 40
const COMMIT_DETAIL_FILE_LIMIT = 100
const COMMAND_TIMEOUT_MS = 10_000
const REF_NAMESPACES = ['refs/heads', 'refs/remotes', 'refs/tags']

/** Repository discovery bounds: enough for nested projects, never a full disk walk. */
const REPO_SCAN_MAX_DEPTH = 4
const REPO_SCAN_MAX_DIRS = 1500
const REPO_SCAN_MAX_REPOS = 50
const REPO_SCAN_SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'out',
  'build',
  'coverage',
  'target',
  'vendor',
  'venv',
  '.venv',
  '.next',
  '.nuxt',
  '.output',
  '.cache',
  '.turbo',
  '.parcel-cache',
  '__pycache__',
  '.idea',
  '.vscode'
])

function errorDetail(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const candidate = error as { code?: unknown; cause?: { code?: unknown } }
  if (typeof candidate.code === 'string') return candidate.code
  if (typeof candidate.cause?.code === 'string') return candidate.cause.code
  return undefined
}

function isMissingGit(error: unknown): boolean {
  const code = errorCode(error)
  if (code === 'ENOENT') return true
  return /spawn\s+git\s+ENOENT|git.*not recognized|git: command not found/i.test(
    errorDetail(error)
  )
}

function pathKey(path: string): string {
  const normalized = resolve(path)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function normalizeRelativePath(path: string): string {
  return path.replace(/\\/g, '/') || '.'
}

/**
 * Discover repositories under the workspace plus the repository that contains it.
 *
 * A repository is any directory with a `.git` entry (directory, or file for submodules/worktrees).
 * The containing repository is found with `git rev-parse --show-toplevel` even when the workspace
 * itself is a subdirectory. Hidden directories and dependency/build trees are skipped; depth,
 * directory count and repository count are capped so a huge workspace cannot stall the panel.
 */
async function discoverRepositories(
  workspacePath: string,
  workspaceGit: ReturnType<typeof simpleGit>
): Promise<GitRepositoryInfo[]> {
  const found = new Map<string, GitRepositoryInfo>()
  const add = async (directory: string): Promise<void> => {
    // `git rev-parse` and the filesystem can return the long/short (8.3) form of the same Windows
    // path. Canonicalize before using a repository as a Map key/relative-path base.
    const absolute = await fs.realpath(directory).catch(() => resolve(directory))
    const key = pathKey(absolute)
    if (found.has(key)) return
    found.set(key, {
      path: absolute,
      name: basename(absolute),
      relativePath: normalizeRelativePath(relative(workspacePath, absolute))
    })
  }

  // The workspace may be a subdirectory of a repository; preserve the previous behavior of showing
  // that containing repository instead of treating the workspace as "not a repository".
  try {
    const topLevel = (await workspaceGit.revparse(['--show-toplevel'])).trim()
    if (topLevel) await add(topLevel)
  } catch (error) {
    if (isMissingGit(error)) throw error
    // Not inside a repository: the bounded scan below may still find nested ones.
  }

  const queue: Array<{ directory: string; depth: number }> = [
    { directory: workspacePath, depth: 0 }
  ]
  let visited = 0
  while (
    queue.length > 0 &&
    visited < REPO_SCAN_MAX_DIRS &&
    found.size < REPO_SCAN_MAX_REPOS
  ) {
    const next = queue.shift()
    if (!next) break
    visited += 1
    let entries
    try {
      entries = await fs.readdir(next.directory, { withFileTypes: true })
    } catch {
      continue
    }
    if (entries.some((entry) => entry.name === '.git')) await add(next.directory)
    if (next.depth >= REPO_SCAN_MAX_DEPTH) continue
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.')) continue
      if (REPO_SCAN_SKIP_DIRS.has(entry.name)) continue
      queue.push({ directory: join(next.directory, entry.name), depth: next.depth + 1 })
    }
  }

  const repositories = [...found.values()]
  repositories.sort((left, right) => {
    const leftParent = left.relativePath === '..' || left.relativePath.startsWith('../')
    const rightParent = right.relativePath === '..' || right.relativePath.startsWith('../')
    if (leftParent !== rightParent) return leftParent ? -1 : 1
    if (left.relativePath === '.') return -1
    if (right.relativePath === '.') return 1
    return left.relativePath.localeCompare(right.relativePath, undefined, {
      numeric: true,
      sensitivity: 'base'
    })
  })
  return repositories
}

function resolveScope(
  refs: GitRefInfo[],
  request: GitScopeRequest | null | undefined,
  currentBranch: string | null,
  headShort: string | null
): { scope: GitScopeInfo; logRef: string } {
  const fallbackLabel = headShort ? `HEAD @ ${headShort}` : 'HEAD'
  if (!request || request.kind === 'head') {
    const current = refs.find((ref) => ref.current)
    return {
      scope: {
        kind: 'head',
        name: currentBranch,
        fullName: current?.fullName ?? null,
        label: currentBranch ?? fallbackLabel
      },
      logRef: 'HEAD'
    }
  }
  const match =
    request.name != null
      ? refs.find((ref) => ref.kind === request.kind && ref.name === request.name)
      : null
  if (!match) {
    const current = refs.find((ref) => ref.current)
    return {
      scope: {
        kind: 'head',
        name: currentBranch,
        fullName: current?.fullName ?? null,
        label: currentBranch ?? fallbackLabel
      },
      logRef: 'HEAD'
    }
  }
  return {
    scope: {
      kind: match.kind,
      name: match.name,
      fullName: match.fullName,
      label: match.name
    },
    logRef: match.fullName
  }
}

/**
 * Read staged / unstaged / untracked working-tree files plus their line stats.
 *
 * `git status` provides the grouping and status letters; the two numstat calls provide the
 * per-file additions/deletions. Renames are intentionally treated as add+delete for stats, which
 * keeps the parser simple and still shows the new path with its change count.
 */
async function readWorkingTree(
  git: ReturnType<typeof simpleGit>,
  root: string
): Promise<GitWorkingTree> {
  const [statusRaw, unstagedRaw, stagedRaw] = await Promise.all([
    git.raw([
      '-c',
      'core.quotePath=false',
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all'
    ]),
    git.raw([
      '-c',
      'core.quotePath=false',
      'diff',
      '--numstat',
      '--no-renames',
      '--no-color'
    ]),
    git.raw([
      '-c',
      'core.quotePath=false',
      'diff',
      '--cached',
      '--numstat',
      '--no-renames',
      '--no-color'
    ])
  ])
  const workingTree = buildWorkingTree(
    parsePorcelainStatus(statusRaw),
    parseNumstatOutput(stagedRaw),
    parseNumstatOutput(unstagedRaw)
  )
  // Untracked files have no diff; count their lines directly so the changes pane can show a
  // meaningful "+N". Bounded so a stray huge file cannot stall the panel.
  for (const file of workingTree.untracked.slice(0, 100)) {
    try {
      const absolute = join(root, file.path)
      const stat = await fs.stat(absolute)
      if (!stat.isFile() || stat.size > 512 * 1024) continue
      const buffer = await fs.readFile(absolute)
      if (buffer.subarray(0, 8192).includes(0)) continue
      const text = buffer.toString('utf8')
      if (!text) continue
      file.additions = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
    } catch {
      // Permission/race: keep the file listed without a line count.
    }
  }
  workingTree.additions = [...workingTree.staged, ...workingTree.unstaged, ...workingTree.untracked]
    .reduce((total, file) => total + file.additions, 0)
  return workingTree
}

/**
 * Read refs, sync state, working-tree changes and the topological history for one scope.
 *
 * The history is a full DAG (not first-parent) so merge/crossing lanes can be rendered; the
 * renderer caps the graph at a few lanes. The working tree is read in the same request so all
 * three panes refresh together.
 */
export async function readGitSnapshot(
  workspacePath: string,
  request?: GitScopeRequest | null,
  repoPath?: string | null
): Promise<GitReadResult> {
  if (!workspacePath || typeof workspacePath !== 'string') {
    return { ok: false, code: 'no-workspace' }
  }
  const baseDir = resolve(workspacePath)
  try {
    const stat = await fs.stat(baseDir)
    if (!stat.isDirectory()) return { ok: false, code: 'no-workspace' }
  } catch {
    return { ok: false, code: 'no-workspace' }
  }
  // Canonical root: discovery mixes `git rev-parse` output with filesystem paths, and on Windows
  // those may be long vs 8.3 forms of the same directory. Everything below uses the long form.
  const canonicalBase = await fs.realpath(baseDir).catch(() => baseDir)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), COMMAND_TIMEOUT_MS)
  const gitOptions = {
    baseDir: canonicalBase,
    maxConcurrentProcesses: 1,
    trimmed: false,
    abort: controller.signal
  }
  const workspaceGit = simpleGit(gitOptions)

  try {
    const repositories = await discoverRepositories(canonicalBase, workspaceGit)
    if (repositories.length === 0) return { ok: false, code: 'not-a-repo' }
    // The renderer sends a path from a previous snapshot (already canonical), but tests/older
    // callers may use the 8.3 form; canonicalize before matching the discovered list.
    const requestedRepo =
      typeof repoPath === 'string'
        ? await fs.realpath(resolve(repoPath)).catch(() => resolve(repoPath))
        : null
    const repository = selectRepository(repositories, requestedRepo)
    if (!repository) return { ok: false, code: 'not-a-repo' }

    const git = simpleGit({ ...gitOptions, baseDir: repository.path })

    let status
    try {
      status = await git.status()
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, code: 'timeout', detail: errorDetail(error) }
      }
      if (isMissingGit(error)) {
        return { ok: false, code: 'git-missing', detail: errorDetail(error) }
      }
      return { ok: false, code: 'not-a-repo', detail: errorDetail(error) }
    }

    let root = repository.path
    try {
      root = resolve((await git.revparse(['--show-toplevel'])).trim())
    } catch {
      // A bare repository has no work tree; keep the discovered directory as the display root.
    }

    let workingTree: GitWorkingTree
    try {
      workingTree = await readWorkingTree(git, root)
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, code: 'timeout', detail: errorDetail(error) }
      }
      if (isMissingGit(error)) {
        return { ok: false, code: 'git-missing', detail: errorDetail(error) }
      }
      return { ok: false, code: 'error', detail: errorDetail(error) }
    }

    let headShort: string | null = null
    let empty = false
    try {
      headShort = (await git.raw(['rev-parse', '--short', 'HEAD'])).trim() || null
    } catch {
      empty = true
    }

    let refs: GitRefInfo[] = []
    try {
      const rawRefs = await git.raw([
        'for-each-ref',
        `--format=${GIT_REF_FORMAT}`,
        ...REF_NAMESPACES
      ])
      refs = parseRefsOutput(rawRefs)
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, code: 'timeout', detail: errorDetail(error) }
      }
      if (isMissingGit(error)) {
        return { ok: false, code: 'git-missing', detail: errorDetail(error) }
      }
      return { ok: false, code: 'error', detail: errorDetail(error) }
    }

    const currentBranch =
      status.detached || status.current === 'HEAD' ? null : status.current || null
    const resolved = resolveScope(refs, request, currentBranch, headShort)

    let commits: GitCommitInfo[] = []
    if (!empty) {
      try {
        const rawLog = await git.raw([
          'log',
          '--topo-order',
          `-n${LOG_LIMIT}`,
          '--decorate=short',
          '--date=iso-strict',
          `--pretty=format:${GIT_LOG_FORMAT}`,
          resolved.logRef,
          '--'
        ])
        commits = parseLogOutput(rawLog)
      } catch (error) {
        if (controller.signal.aborted) {
          return { ok: false, code: 'timeout', detail: errorDetail(error) }
        }
        // A tag pointing at a tree/blob, or a ref that disappeared between calls: show an empty
        // history rather than failing the whole panel.
        commits = []
      }
    }

    const upstream = status.tracking ?? null
    let unpushed: string[] = []
    if (!empty && resolved.scope.kind === 'head' && upstream) {
      try {
        const rawUnpushed = await git.raw([
          'rev-list',
          '--max-count=200',
          `${upstream}..HEAD`
        ])
        unpushed = rawUnpushed
          .split('\n')
          .map((line) => line.trim())
          .filter((hash) => /^[0-9a-f]{7,64}$/i.test(hash))
      } catch {
        // Upstream deleted between status and rev-list: keep the history but no unpushed group.
        unpushed = []
      }
    }

    return {
      ok: true,
      snapshot: {
        root,
        currentBranch,
        detached: Boolean(status.detached),
        headShort,
        ahead: Number.isFinite(status.ahead) ? status.ahead : 0,
        behind: Number.isFinite(status.behind) ? status.behind : 0,
        upstream,
        unpushed,
        workingTree,
        refs,
        commits,
        scope: resolved.scope,
        repository,
        repositories,
        empty,
        generatedAt: Date.now()
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, code: 'timeout', detail: errorDetail(error) }
    }
    if (isMissingGit(error)) {
      return { ok: false, code: 'git-missing', detail: errorDetail(error) }
    }
    return { ok: false, code: 'error', detail: errorDetail(error) }
  } finally {
    clearTimeout(timer)
  }
}

function isNotFoundError(error: unknown): boolean {
  return /bad object|unknown revision|not a valid object|does not exist|bad revision/i.test(
    errorDetail(error)
  )
}

/**
 * Resolve the repository a hover-detail request refers to without a full discovery scan.
 *
 * The renderer sends a path from the current snapshot. Accept it only when it is inside the
 * workspace or is the repository containing the workspace, and when it really has a `.git` entry;
 * this keeps arbitrary paths from becoming a git working directory while making per-hover
 * requests cheap.
 */
async function resolveDetailRepository(
  workspacePath: string,
  repoPath: string | null,
  controller: AbortController
): Promise<
  | { ok: true; path: string }
  | { ok: false; code: 'no-workspace' | 'not-a-repo' | 'git-missing' | 'timeout' }
> {
  const base = resolve(workspacePath)
  let baseCanonical: string
  try {
    const stat = await fs.stat(base)
    if (!stat.isDirectory()) return { ok: false, code: 'no-workspace' }
    baseCanonical = await fs.realpath(base).catch(() => base)
  } catch {
    return { ok: false, code: 'no-workspace' }
  }

  const requested = repoPath && repoPath.trim() ? repoPath : baseCanonical
  const candidate = await fs.realpath(resolve(requested)).catch(() => null)
  if (!candidate) return { ok: false, code: 'not-a-repo' }

  const relativePath = relative(baseCanonical, candidate)
  const insideWorkspace =
    relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath))
  if (!insideWorkspace) {
    const workspaceGit = simpleGit({
      baseDir: baseCanonical,
      maxConcurrentProcesses: 1,
      trimmed: false,
      abort: controller.signal
    })
    try {
      const topLevel = (await workspaceGit.revparse(['--show-toplevel'])).trim()
      if (!topLevel || pathKey(topLevel) !== pathKey(candidate)) {
        return { ok: false, code: 'not-a-repo' }
      }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, code: 'timeout' }
      if (isMissingGit(error)) return { ok: false, code: 'git-missing' }
      return { ok: false, code: 'not-a-repo' }
    }
  }

  const gitEntry = await fs.lstat(join(candidate, '.git')).catch(() => null)
  if (!gitEntry) return { ok: false, code: 'not-a-repo' }
  return { ok: true, path: candidate }
}

/**
 * Read the hover-card details for one commit: metadata/body plus the changed-file list.
 *
 * Details are fetched on demand (not for all 40 rows) so opening the panel stays cheap. The hash
 * is hex-validated and passed as an argument; no renderer-controlled command text is executed.
 */
export async function readGitCommitDetail(
  workspacePath: string,
  repoPath: string | null,
  hash: string
): Promise<GitCommitDetailResult> {
  if (!workspacePath || typeof workspacePath !== 'string') {
    return { ok: false, code: 'no-workspace' }
  }
  if (typeof hash !== 'string' || !/^[0-9a-f]{4,64}$/i.test(hash)) {
    return { ok: false, code: 'not-found' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), COMMAND_TIMEOUT_MS)
  try {
    const repository = await resolveDetailRepository(workspacePath, repoPath, controller)
    if (!repository.ok) return { ok: false, code: repository.code }

    const git = simpleGit({
      baseDir: repository.path,
      maxConcurrentProcesses: 1,
      trimmed: false,
      abort: controller.signal
    })

    let metaRaw: string
    try {
      metaRaw = await git.raw([
        '-c',
        'core.quotePath=false',
        'show',
        '-s',
        `--format=${GIT_COMMIT_META_FORMAT}`,
        hash
      ])
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, code: 'timeout', detail: errorDetail(error) }
      }
      if (isMissingGit(error)) {
        return { ok: false, code: 'git-missing', detail: errorDetail(error) }
      }
      if (isNotFoundError(error)) return { ok: false, code: 'not-found' }
      return { ok: false, code: 'error', detail: errorDetail(error) }
    }
    const meta = parseCommitMetaOutput(metaRaw)
    if (!meta) return { ok: false, code: 'error' }

    let rawFiles = ''
    const fileArgs = [
      '-c',
      'core.quotePath=false',
      'show',
      '--numstat',
      '--format=',
      '--no-renames',
      '--no-color',
      hash
    ]
    try {
      rawFiles = await git.raw([
        '-c',
        'core.quotePath=false',
        'show',
        '--diff-merges=first-parent',
        '--numstat',
        '--format=',
        '--no-renames',
        '--no-color',
        hash
      ])
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, code: 'timeout', detail: errorDetail(error) }
      }
      if (isMissingGit(error)) {
        return { ok: false, code: 'git-missing', detail: errorDetail(error) }
      }
      if (!/unknown option|unrecognized option|unexpected argument/i.test(errorDetail(error))) {
        return { ok: false, code: 'error', detail: errorDetail(error) }
      }
      // Older git without --diff-merges: metadata is still useful even if a merge hides its diff.
      try {
        rawFiles = await git.raw(fileArgs)
      } catch (fallbackError) {
        if (controller.signal.aborted) {
          return { ok: false, code: 'timeout', detail: errorDetail(fallbackError) }
        }
        return { ok: false, code: 'error', detail: errorDetail(fallbackError) }
      }
    }

    const files = parseNumstatOutput(rawFiles)
    return {
      ok: true,
      detail: {
        ...meta,
        files: files.slice(0, COMMIT_DETAIL_FILE_LIMIT),
        filesTruncated: files.length > COMMIT_DETAIL_FILE_LIMIT
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, code: 'timeout', detail: errorDetail(error) }
    }
    if (isMissingGit(error)) {
      return { ok: false, code: 'git-missing', detail: errorDetail(error) }
    }
    return { ok: false, code: 'error', detail: errorDetail(error) }
  } finally {
    clearTimeout(timer)
  }
}
