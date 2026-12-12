/**
 * Shared Git data contract + pure parsers for the Start page Git view.
 *
 * The main process runs git and returns this shape; the renderer only builds the display tree
 * from it. Keeping the parsers and tree builder here (no Electron / simple-git imports) means the
 * whole model can be regression-tested under plain Node.
 */

export type GitRefKind = 'branch' | 'remote' | 'tag'

export interface GitRefInfo {
  /** Full ref name, e.g. `refs/heads/feature/x` */
  fullName: string
  /** Short name shown by git, e.g. `feature/x` or `origin/main` */
  name: string
  kind: GitRefKind
  /** Commit (or annotated tag object) the ref points at */
  target: string
  current: boolean
  ahead: number
  behind: number
  upstream: string | null
}

export interface GitCommitInfo {
  hash: string
  shortHash: string
  parents: string[]
  author: string
  email: string
  /** Strict ISO-8601 date (`%aI`) */
  date: string
  subject: string
  /** Decorations from `%D`, cleaned (`HEAD -> main` becomes `main`, `tag: v1` becomes `v1`) */
  refs: string[]
}

export type GitWorkingFileStatus =
  'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'conflicted' | 'untracked' | 'unknown'

export interface GitWorkingFile {
  path: string
  status: GitWorkingFileStatus
  additions: number
  deletions: number
}

export interface GitWorkingTree {
  staged: GitWorkingFile[]
  unstaged: GitWorkingFile[]
  untracked: GitWorkingFile[]
  additions: number
  deletions: number
  clean: boolean
}

export interface GitStatusEntry {
  path: string
  index: string
  worktree: string
  originalPath: string | null
}

/** One column/curve decision for a commit row in the multi-lane history graph. */
export interface GitGraphRow {
  lane: number
  /** Lanes that pass through this row without a commit node. */
  throughLanes: number[]
  /** Other lanes carrying the same commit, curving into the node (a branch point). */
  incomingLanes: number[]
  /** Parent connections: a vertical lane or a curve to a second-parent lane. */
  edges: Array<{ toLane: number; parentHash: string }>
  /** Number of lanes used by/after this row (at most the renderer's cap). */
  laneCount: number
  merge: boolean
  /**
   * Extra parents of an octopus merge that could not be drawn because the renderer lane cap was
   * already reached (silently overwriting an occupied lane used to collapse their edges).
   */
  overflowParents?: number
}

/** One Git repository discovered under (or containing) the workspace. */
export interface GitRepositoryInfo {
  /** Absolute repository root (may be an ancestor of the workspace for a subdirectory workspace) */
  path: string
  /** Folder name (basename) */
  name: string
  /** Path relative to the workspace; `.` for the workspace root, `..` for a containing repo */
  relativePath: string
}

export interface GitCommitFileInfo {
  path: string
  additions: number
  deletions: number
}

export interface GitCommitDetail {
  hash: string
  shortHash: string
  author: string
  email: string
  date: string
  subject: string
  /** Commit message body without the subject line (`%b`), internal newlines preserved */
  body: string
  parents: string[]
  files: GitCommitFileInfo[]
  /** True when a huge commit was cut at the file display cap */
  filesTruncated: boolean
}

export type GitCommitDetailErrorCode =
  'no-workspace' | 'not-a-repo' | 'git-missing' | 'not-found' | 'timeout' | 'error'

export type GitCommitDetailResult =
  | { ok: true; detail: GitCommitDetail }
  | { ok: false; code: GitCommitDetailErrorCode; detail?: string }

export interface GitCommitFileTreeNode {
  name: string
  path: string
  isDirectory: boolean
  fileCount: number
  additions: number
  deletions: number
  children: GitCommitFileTreeNode[]
  file: GitCommitFileInfo | null
}

export type GitScopeKind = 'head' | GitRefKind

export interface GitScopeRequest {
  kind: GitScopeKind
  /** Required for branch / remote / tag; ignored for head */
  name?: string
}

export interface GitScopeInfo {
  kind: GitScopeKind
  name: string | null
  fullName: string | null
  /** Display label: current branch, ref name, or `HEAD` */
  label: string
}

export interface GitRepoSnapshot {
  root: string
  currentBranch: string | null
  detached: boolean
  headShort: string | null
  ahead: number
  behind: number
  /** Upstream ref of the current branch (`origin/main`), or null when untracked. */
  upstream: string | null
  /** Commits reachable from the scope but not from the upstream (visible subset). */
  unpushed: string[]
  /** Staged / unstaged / untracked working-tree state. */
  workingTree: GitWorkingTree
  refs: GitRefInfo[]
  commits: GitCommitInfo[]
  scope: GitScopeInfo
  /** Selected repository */
  repository: GitRepositoryInfo
  /** Every repository found under/containing the workspace, in selector order */
  repositories: GitRepositoryInfo[]
  /** True for an unborn repository (git init, no commits yet) */
  empty: boolean
  generatedAt: number
}

export type GitReadErrorCode = 'no-workspace' | 'not-a-repo' | 'git-missing' | 'timeout' | 'error'

export type GitReadResult =
  { ok: true; snapshot: GitRepoSnapshot } | { ok: false; code: GitReadErrorCode; detail?: string }

export type GitTreeNodeKind = 'group' | 'folder' | 'branch' | 'remote' | 'tag'

export interface GitTreeNode {
  id: string
  label: string
  kind: GitTreeNodeKind
  depth: number
  ref: GitRefInfo | null
  children: GitTreeNode[]
}

export interface GitTreeRow {
  node: GitTreeNode
  depth: number
  expanded: boolean
  hasChildren: boolean
}

const GROUP_LOCAL = 'group:local'
const GROUP_REMOTE = 'group:remote'
const GROUP_TAGS = 'group:tags'

/** Parse `%(upstream:track,nobracket)` values such as `ahead 2, behind 1`, `ahead 2`, `gone`. */
export function parseUpstreamTrack(value: string | null | undefined): {
  ahead: number
  behind: number
} {
  if (!value) return { ahead: 0, behind: 0 }
  const ahead = /ahead\s+(\d+)/i.exec(value)
  const behind = /behind\s+(\d+)/i.exec(value)
  return {
    ahead: ahead ? Number(ahead[1]) : 0,
    behind: behind ? Number(behind[1]) : 0
  }
}

/**
 * Parse `git for-each-ref` output produced with the NUL-separated format in the main service.
 * Each record has seven fields: full name, short name, target, HEAD marker, upstream, track,
 * symref. Symrefs (notably `refs/remotes/origin/HEAD`) and malformed lines are skipped.
 */
export function parseRefsOutput(raw: string): GitRefInfo[] {
  const refs: GitRefInfo[] = []
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    if (!line) continue
    const fields = line.split('\u0000')
    if (fields.length < 7) continue
    const [fullName, shortName, target, head, upstream, track, symref] = fields
    if (!fullName || !target || symref) continue
    let kind: GitRefKind
    if (fullName.startsWith('refs/heads/')) kind = 'branch'
    else if (fullName.startsWith('refs/remotes/')) kind = 'remote'
    else if (fullName.startsWith('refs/tags/')) kind = 'tag'
    else continue
    const { ahead, behind } = parseUpstreamTrack(track)
    refs.push({
      fullName,
      name: shortName || fullName,
      kind,
      target,
      current: head.trim() === '*',
      ahead,
      behind,
      upstream: upstream || null
    })
  }
  return refs
}

/** Parse `git log` output produced with the NUL-separated format in the main service. */
export function parseLogOutput(raw: string): GitCommitInfo[] {
  const commits: GitCommitInfo[] = []
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    if (!line) continue
    const fields = line.split('\u0000')
    if (fields.length < 8) continue
    const [hash, shortHash, parents, author, email, date, subject, decorations] = fields
    if (!hash) continue
    commits.push({
      hash,
      shortHash: shortHash || hash.slice(0, 7),
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      author,
      email,
      date,
      subject: subject || '',
      refs: parseDecorations(decorations)
    })
  }
  return commits
}

/** Clean a `%D` decoration list: drop the `HEAD -> ` and `tag: ` prefixes, keep names. */
export function parseDecorations(value: string | null | undefined): string[] {
  if (!value) return []
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      if (entry.startsWith('HEAD -> ')) return entry.slice('HEAD -> '.length)
      if (entry.startsWith('tag: ')) return entry.slice('tag: '.length)
      return entry
    })
}

/** `git show -s` format used by the commit hover card (NUL-separated). */
export const GIT_COMMIT_META_FORMAT = ['%H', '%h', '%an', '%ae', '%aI', '%P', '%s', '%b'].join(
  '%x00'
)

/** Parse the metadata half of a commit detail request. */
export function parseCommitMetaOutput(
  raw: string
): Omit<GitCommitDetail, 'files' | 'filesTruncated'> | null {
  const fields = raw.replace(/\r\n/g, '\n').split('\u0000')
  if (fields.length < 8) return null
  const [hash, shortHash, author, email, date, parents, subject, body] = fields
  if (!hash) return null
  return {
    hash,
    shortHash: shortHash || hash.slice(0, 7),
    author,
    email,
    date,
    subject,
    body: body.replace(/\s+$/, ''),
    parents: parents ? parents.split(' ').filter(Boolean) : []
  }
}

function unquoteGitPath(path: string): string {
  if (!(path.startsWith('"') && path.endsWith('"')) || path.length < 2) return path
  return path
    .slice(1, -1)
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .replace(/\\t/g, '\t')
    .replace(/\\n/g, '\n')
}

/** Parse `git show --numstat` output (plain paths; renames are disabled in the service). */
export function parseNumstatOutput(raw: string): GitCommitFileInfo[] {
  const files: GitCommitFileInfo[] = []
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    if (!line) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const path = unquoteGitPath(parts.slice(2).join('\t'))
    if (!path) continue
    files.push({
      path,
      additions: parts[0] === '-' ? 0 : Number(parts[0]) || 0,
      deletions: parts[1] === '-' ? 0 : Number(parts[1]) || 0
    })
  }
  return files
}

/**
 * Build the file tree used by the commit hover card. Chains of single-child directories are
 * compressed (`src/renderer/src`) so a short file list stays readable, matching the reference.
 */
export function buildCommitFileTree(files: GitCommitFileInfo[]): GitCommitFileTreeNode[] {
  const roots: GitCommitFileTreeNode[] = []
  const directories = new Map<string, GitCommitFileTreeNode>()

  for (const file of files) {
    const segments = file.path.replace(/\\/g, '/').split('/').filter(Boolean)
    if (segments.length === 0) continue
    let children = roots
    let prefix = ''
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index] ?? ''
      prefix = prefix ? `${prefix}/${segment}` : segment
      let directory = directories.get(prefix)
      if (!directory) {
        directory = {
          name: segment,
          path: prefix,
          isDirectory: true,
          fileCount: 0,
          additions: 0,
          deletions: 0,
          children: [],
          file: null
        }
        directories.set(prefix, directory)
        children.push(directory)
      }
      directory.fileCount += 1
      directory.additions += file.additions
      directory.deletions += file.deletions
      children = directory.children
    }
    const name = segments[segments.length - 1] ?? file.path
    children.push({
      name,
      path: file.path,
      isDirectory: false,
      fileCount: 1,
      additions: file.additions,
      deletions: file.deletions,
      children: [],
      file
    })
  }

  const compress = (node: GitCommitFileTreeNode): GitCommitFileTreeNode => {
    node.children = node.children.map(compress)
    while (node.isDirectory && node.children.length === 1 && node.children[0].isDirectory) {
      const child = node.children[0]
      node.name = `${node.name}/${child.name}`
      node.path = child.path
      node.fileCount = child.fileCount
      node.additions = child.additions
      node.deletions = child.deletions
      node.children = child.children
    }
    node.children.sort((left, right) => {
      if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
      return left.name.localeCompare(right.name, undefined, { numeric: true })
    })
    return node
  }

  return roots.map(compress).sort((left, right) => {
    if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1
    return left.name.localeCompare(right.name, undefined, { numeric: true })
  })
}

function compareRefs(left: GitRefInfo, right: GitRefInfo): number {
  if (left.current !== right.current) return left.current ? -1 : 1
  return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
}

function sortTree(node: GitTreeNode): void {
  node.children.sort((left, right) => {
    const leftCurrent = left.ref?.current ?? false
    const rightCurrent = right.ref?.current ?? false
    if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1
    return left.label.localeCompare(right.label, undefined, {
      numeric: true,
      sensitivity: 'base'
    })
  })
  for (const child of node.children) sortTree(child)
}

function buildGroup(
  groupId: string,
  label: string,
  refs: GitRefInfo[],
  pathOf: (ref: GitRefInfo) => string[],
  leafKind: GitTreeNodeKind
): GitTreeNode {
  const group: GitTreeNode = {
    id: groupId,
    label,
    kind: 'group',
    depth: 0,
    ref: null,
    children: []
  }
  for (const ref of refs) {
    const segments = pathOf(ref)
    let node = group
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index] ?? ''
      let folder = node.children.find((child) => child.kind === 'folder' && child.label === segment)
      if (!folder) {
        folder = {
          id: `${node.id}/folder:${segment}`,
          label: segment,
          kind: 'folder',
          depth: node.depth + 1,
          ref: null,
          children: []
        }
        node.children.push(folder)
      }
      node = folder
    }
    node.children.push({
      id: `${node.id}/ref:${ref.fullName}`,
      label: segments[segments.length - 1] ?? ref.name,
      kind: leafKind,
      depth: node.depth + 1,
      ref,
      children: []
    })
  }
  sortTree(group)
  return group
}

/**
 * Build the Local / Remote / Tags tree shown on the left. Local and remote namespaces share the
 * same folder mechanism, so `feature/ycj/x` and `origin/company/gzoch` both become folders.
 */
export function buildRefTree(refs: GitRefInfo[]): GitTreeNode[] {
  const local = refs.filter((ref) => ref.kind === 'branch').sort(compareRefs)
  const remote = refs.filter((ref) => ref.kind === 'remote').sort(compareRefs)
  const tags = refs.filter((ref) => ref.kind === 'tag').sort(compareRefs)
  const groups: GitTreeNode[] = []
  if (local.length > 0) {
    groups.push(buildGroup(GROUP_LOCAL, 'Local', local, (ref) => ref.name.split('/'), 'branch'))
  }
  if (remote.length > 0) {
    groups.push(buildGroup(GROUP_REMOTE, 'Remote', remote, (ref) => ref.name.split('/'), 'remote'))
  }
  if (tags.length > 0) {
    groups.push(buildGroup(GROUP_TAGS, 'Tags', tags, (ref) => ref.name.split('/'), 'tag'))
  }
  return groups
}

/** Prune the tree to refs matching the query; ancestors of a hit stay so the path is visible. */
export function filterRefTree(nodes: GitTreeNode[], query: string): GitTreeNode[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return nodes
  const visit = (node: GitTreeNode): GitTreeNode | null => {
    const ownMatch =
      node.label.toLowerCase().includes(needle) ||
      (node.ref?.name.toLowerCase().includes(needle) ?? false) ||
      (node.ref?.fullName.toLowerCase().includes(needle) ?? false)
    if (node.kind !== 'folder' && node.kind !== 'group') {
      return ownMatch ? node : null
    }
    if (ownMatch) return node
    const children = node.children
      .map((child) => visit(child))
      .filter((child): child is GitTreeNode => child !== null)
    return children.length > 0 ? { ...node, children } : null
  }
  return nodes.map((node) => visit(node)).filter((node): node is GitTreeNode => node !== null)
}

/** Ids of every group/folder on the path to a node matching `predicate`. */
export function collectAncestorIds(
  nodes: GitTreeNode[],
  predicate: (node: GitTreeNode) => boolean
): Set<string> {
  const result = new Set<string>()
  const visit = (node: GitTreeNode): boolean => {
    const self = predicate(node)
    let descendant = false
    for (const child of node.children) {
      if (visit(child)) descendant = true
    }
    if ((self || descendant) && (node.kind === 'group' || node.kind === 'folder')) {
      result.add(node.id)
    }
    return self || descendant
  }
  for (const node of nodes) visit(node)
  return result
}

/** Every group/folder id in the tree; used to auto-expand complete search results. */
export function collectExpandableIds(nodes: GitTreeNode[]): Set<string> {
  const result = new Set<string>()
  const visit = (node: GitTreeNode): void => {
    if (node.kind === 'group' || node.kind === 'folder') result.add(node.id)
    for (const child of node.children) visit(child)
  }
  for (const node of nodes) visit(node)
  return result
}

export function flattenRefTree(nodes: GitTreeNode[], expanded: ReadonlySet<string>): GitTreeRow[] {
  const rows: GitTreeRow[] = []
  const visit = (node: GitTreeNode): void => {
    const hasChildren = node.children.length > 0
    const isOpen =
      hasChildren && (node.kind === 'group' || node.kind === 'folder') && expanded.has(node.id)
    rows.push({ node, depth: node.depth, expanded: isOpen, hasChildren })
    if (isOpen) {
      for (const child of node.children) visit(child)
    }
  }
  for (const node of nodes) visit(node)
  return rows
}

/** Find the ref a request refers to. `head` resolves to the checked-out branch, if any. */
export function findScopeRef(refs: GitRefInfo[], scope: GitScopeRequest): GitRefInfo | null {
  if (scope.kind === 'head') return refs.find((ref) => ref.current) ?? null
  if (!scope.name) return null
  return refs.find((ref) => ref.kind === scope.kind && ref.name === scope.name) ?? null
}

/** Build the request that selects a specific ref (the inverse of `findScopeRef`). */
export function refToScope(ref: GitRefInfo): GitScopeRequest {
  return { kind: ref.kind, name: ref.name }
}

/** Labels for the group rows; the UI translates these ids through i18n. */
export type GitGroupTranslationKey =
  'harness.startPage.git.local' | 'harness.startPage.git.remote' | 'harness.startPage.git.tags'

export function groupTranslationKey(node: GitTreeNode): GitGroupTranslationKey | null {
  if (node.kind !== 'group') return null
  if (node.id === GROUP_LOCAL) return 'harness.startPage.git.local'
  if (node.id === GROUP_REMOTE) return 'harness.startPage.git.remote'
  if (node.id === GROUP_TAGS) return 'harness.startPage.git.tags'
  return null
}

/**
 * Clamp a drag/keyboard resize of the refs layer.
 *
 * The two layers share a fixed vertical space: `currentTree + currentHistory`. The refs layer may
 * shrink to a few rows and the history may not go below `minHistory`; the result is rounded so
 * repeated arrow presses do not accumulate sub-pixel drift.
 */
export function clampSplitHeight(
  next: number,
  currentTree: number,
  currentHistory: number,
  minTree = 60,
  minHistory = 120
): number {
  const maxTree = Math.max(minTree, currentTree + currentHistory - minHistory)
  return Math.min(Math.max(Math.round(next), minTree), Math.round(maxTree))
}

/** Normalize a repository path for comparison (separators and a trailing slash only). */
export function normalizeRepositoryPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

/**
 * Pick the repository requested by the user, falling back to the first discovered one. The
 * renderer only sends paths it received from a previous snapshot; this keeps an arbitrary path from
 * ever becoming a git working directory.
 */
export function selectRepository(
  repositories: GitRepositoryInfo[],
  requestedPath?: string | null
): GitRepositoryInfo | null {
  if (repositories.length === 0) return null
  if (requestedPath) {
    const wanted = normalizeRepositoryPath(requestedPath)
    const match = repositories.find(
      (repository) => normalizeRepositoryPath(repository.path) === wanted
    )
    if (match) return match
  }
  return repositories[0]
}

/** Parse `git status --porcelain=v1 -z` entries (NUL-separated, rename-aware). */
export function parsePorcelainStatus(raw: string): GitStatusEntry[] {
  const entries: GitStatusEntry[] = []
  const tokens = raw.split('\u0000')
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]
    index += 1
    if (!token || token.length < 3) continue
    const indexStatus = token[0] ?? ' '
    const worktreeStatus = token[1] ?? ' '
    if (indexStatus === '!' && worktreeStatus === '!') continue
    const path = token.slice(3)
    if (!path) continue
    let originalPath: string | null = null
    if (
      indexStatus === 'R' ||
      indexStatus === 'C' ||
      worktreeStatus === 'R' ||
      worktreeStatus === 'C'
    ) {
      originalPath = tokens[index] ?? null
      index += 1
    }
    entries.push({ path, index: indexStatus, worktree: worktreeStatus, originalPath })
  }
  return entries
}

function workingStatus(code: string, untracked = false): GitWorkingFileStatus {
  if (untracked || code === '?') return 'untracked'
  if (code === 'A') return 'added'
  if (code === 'D') return 'deleted'
  if (code === 'R') return 'renamed'
  if (code === 'C') return 'copied'
  if (code === 'U') return 'conflicted'
  if (code === 'M' || code === 'T') return 'modified'
  return 'unknown'
}

/**
 * Porcelain v1 lists an unmerged entry with one of seven `XY` pairs: `DD`, `AU`, `UD`, `UA`, `DU`,
 * `AA`, `UU` (`git status` man page, "Unmerged paths"). Only `AA` (both added) and `DD` (both
 * deleted) contain no `U`, so checking for a `U` side alone let add/add and delete/delete conflicts
 * fall through to the normal staged/unstaged split and shown as two ordinary changes.
 */
function isUnmergedEntry(entry: GitStatusEntry): boolean {
  if (entry.index === 'U' || entry.worktree === 'U') return true
  return (
    (entry.index === 'A' && entry.worktree === 'A') ||
    (entry.index === 'D' && entry.worktree === 'D')
  )
}

/** Merge porcelain entries with the staged/unstaged numstat maps. */
export function buildWorkingTree(
  entries: GitStatusEntry[],
  stagedStats: GitCommitFileInfo[],
  unstagedStats: GitCommitFileInfo[]
): GitWorkingTree {
  const stagedMap = new Map(stagedStats.map((file) => [file.path, file]))
  const unstagedMap = new Map(unstagedStats.map((file) => [file.path, file]))
  const staged: GitWorkingFile[] = []
  const unstaged: GitWorkingFile[] = []
  const untracked: GitWorkingFile[] = []

  for (const entry of entries) {
    if (entry.index === '?' || entry.worktree === '?') {
      untracked.push({
        path: entry.path,
        status: 'untracked',
        additions: 0,
        deletions: 0
      })
      continue
    }
    if (isUnmergedEntry(entry)) {
      const stats = unstagedMap.get(entry.path) ?? stagedMap.get(entry.path)
      unstaged.push({
        path: entry.path,
        status: 'conflicted',
        additions: stats?.additions ?? 0,
        deletions: stats?.deletions ?? 0
      })
      continue
    }
    if (entry.index !== ' ') {
      const stats = stagedMap.get(entry.path)
      staged.push({
        path: entry.path,
        status: workingStatus(entry.index),
        additions: stats?.additions ?? 0,
        deletions: stats?.deletions ?? 0
      })
    }
    if (entry.worktree !== ' ') {
      const stats = unstagedMap.get(entry.path)
      unstaged.push({
        path: entry.path,
        status: workingStatus(entry.worktree),
        additions: stats?.additions ?? 0,
        deletions: stats?.deletions ?? 0
      })
    }
  }

  const sort = (files: GitWorkingFile[]): GitWorkingFile[] =>
    files.sort((left, right) => left.path.localeCompare(right.path, undefined, { numeric: true }))
  sort(staged)
  sort(unstaged)
  sort(untracked)
  const all = [...staged, ...unstaged, ...untracked]
  return {
    staged,
    unstaged,
    untracked,
    additions: all.reduce((total, file) => total + file.additions, 0),
    deletions: all.reduce((total, file) => total + file.deletions, 0),
    clean: all.length === 0
  }
}

/**
 * Assign lanes to a topologically ordered commit list (newest first).
 *
 * Up to `maxLanes` columns; the first parent stays in the commit lane, extra parents get the
 * nearest free lane (a curve). A merge with more parents than free lanes (an octopus merge) only
 * draws the parents that fit: reusing an occupied lane would overwrite the in-flight parent that
 * lane is carrying, collapsing two edges onto one column and corrupting the rows below. The rest
 * are reported through `overflowParents` instead of being drawn wrong.
 * Rendering is SVG per row; the model is pure so merges/crossings can be regression-tested without
 * a DOM.
 */
export function layoutCommitGraph(commits: GitCommitInfo[], maxLanes = 3): GitGraphRow[] {
  const lanes = Math.max(1, Math.min(4, maxLanes))
  const active: Array<string | null> = []
  const rows: GitGraphRow[] = []

  for (const commit of commits) {
    let lane = active.indexOf(commit.hash)
    if (lane < 0) {
      lane = active.findIndex((value) => value === null)
      if (lane < 0) lane = Math.min(active.length, lanes - 1)
      active[lane] = commit.hash
    }
    const incomingLanes: number[] = []
    for (let index = 0; index < Math.min(active.length, lanes); index += 1) {
      if (index !== lane && active[index] === commit.hash) incomingLanes.push(index)
    }
    for (const incoming of incomingLanes) active[incoming] = null

    const throughLanes: number[] = []
    for (let index = 0; index < Math.min(active.length, lanes); index += 1) {
      if (index !== lane && active[index]) throughLanes.push(index)
    }

    const parents = commit.parents.filter(Boolean)
    const firstParent = parents[0] ?? null
    const edges: Array<{ toLane: number; parentHash: string }> = []
    active[lane] = firstParent
    if (firstParent) {
      edges.push({ toLane: lane, parentHash: firstParent })
    }

    let overflowParents = 0
    for (const parent of parents.slice(1)) {
      if (!parent) continue
      const existing = active.findIndex((value, index) => index !== lane && value === parent)
      if (existing >= 0) {
        edges.push({ toLane: existing, parentHash: parent })
        continue
      }
      let target = active.findIndex(
        (value, index) => index !== lane && (value === null || value === undefined)
      )
      if (target < 0 && active.length < lanes) {
        target = active.length
        active.push(null)
      }
      if (target < 0) {
        // No free lane inside the renderer cap: do not overwrite another parent's lane.
        overflowParents += 1
        continue
      }
      active[target] = parent
      edges.push({ toLane: target, parentHash: parent })
    }

    while (active.length > 0 && active[active.length - 1] === null) active.pop()
    const highestLane = Math.max(
      lane + 1,
      active.length,
      ...incomingLanes.map((incoming) => incoming + 1)
    )
    rows.push({
      lane,
      throughLanes,
      incomingLanes,
      edges,
      laneCount: Math.min(lanes, highestLane),
      merge: parents.length > 1,
      ...(overflowParents > 0 ? { overflowParents } : {})
    })
  }
  return rows
}

export const GIT_REF_FORMAT = [
  '%(refname)',
  '%(refname:short)',
  '%(objectname)',
  '%(HEAD)',
  '%(upstream:short)',
  '%(upstream:track,nobracket)',
  '%(symref)'
].join('%00')

export const GIT_LOG_FORMAT = ['%H', '%h', '%P', '%an', '%ae', '%aI', '%s', '%D'].join('%x00')
