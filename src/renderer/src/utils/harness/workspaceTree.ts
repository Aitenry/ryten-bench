/**
 * Path rules and the package-chain loader behind the workspace explorer.
 *
 * The explorer mirrors IntelliJ's project view for Java sources: a directory chain with exactly
 * one subdirectory per level (and no files) is shown as one dotted package row, e.g.
 * `cn.iocoder.yudao.module.system`, instead of eight indented rows. Keeping the rules here makes
 * them testable without a DOM or the IPC bridge.
 */

/** One row returned by `harness:workspace-list-dir` (and its test doubles) */
export interface WorkspaceDirEntry {
  name: string
  isDirectory: boolean
  path: string
}

/** A Java package chain folded into a single display row */
export interface PackageChain {
  /** Dotted display label, e.g. `cn.iocoder.yudao.module.system` */
  label: string
  /** Deepest directory in the chain; the row's path for expansion/open operations */
  path: string
  /** Every absolute directory path folded into the row, outermost first */
  chain: string[]
  /** Contents of the deepest directory */
  children: WorkspaceDirEntry[]
}

const JAVA_SOURCE_ROOT = /(^|[\\/])src[\\/](main|test)[\\/]java$/i
const JAVA_SOURCE_CHILD = /(^|[\\/])src[\\/](main|test)[\\/]java[\\/]/i
const JAVA_RESOURCE_ROOT = /(^|[\\/])src[\\/](main|test)[\\/]resources$/i

/** Guard against pathological symlink loops / accidental 1000-level package chains */
export const MAX_PACKAGE_CHAIN_DEPTH = 32

function stripTrailingSeparators(path: string): string {
  return path.replace(/[\\/]+$/, '')
}

/** True for the `.../src/main/java` and `.../src/test/java` source roots */
export function isJavaSourceRoot(path: string): boolean {
  return JAVA_SOURCE_ROOT.test(stripTrailingSeparators(path))
}

/** True for directories below a Java source root (packages, not the source root itself) */
export function isJavaPackagePath(path: string): boolean {
  const trimmed = stripTrailingSeparators(path)
  return JAVA_SOURCE_CHILD.test(trimmed) && !JAVA_SOURCE_ROOT.test(trimmed)
}

/** True for `.../src/main/resources` and `.../src/test/resources` */
export function isJavaResourceRoot(path: string): boolean {
  return JAVA_RESOURCE_ROOT.test(stripTrailingSeparators(path))
}

/** Last segment of a path on either separator (`C:\repo\src` / `/repo/src/` → `src`). */
export function basenameOfPath(inputPath: string): string {
  const normalized = stripTrailingSeparators(inputPath.replace(/\\/g, '/'))
  const index = normalized.lastIndexOf('/')
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

/** Platform-aware slash-normalized comparison key (used by the copy/rename helpers). */
function comparablePath(value: string, platform: string): string {
  const slashed = value.replace(/\\/g, '/').replace(/\/+$/, '')
  return platform === 'win32' ? slashed.toLowerCase() : slashed
}

/**
 * Workspace-relative path for display / clipboard copy: forward slashes, no leading slash, and
 * an empty string for the workspace root itself.
 */
export function workspaceRelativePath(
  workspacePath: string,
  targetPath: string,
  platform: string
): string {
  const root = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '')
  const target = targetPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const comparableRoot = comparablePath(root, platform)
  const comparableTarget = comparablePath(target, platform)
  if (comparableTarget === comparableRoot) return ''
  if (comparableRoot && comparableTarget.startsWith(`${comparableRoot}/`)) {
    return target.slice(root.length + 1)
  }
  return target.replace(/^\/+/, '')
}

/**
 * Rewrite `targetPath` when it is `oldPrefix` itself or (for directories) below it.
 *
 * Used after a rename to keep expanded-tree keys, open tabs and selected paths pointing at the
 * new entry. Paths outside the renamed branch are returned unchanged.
 */
export function replacePathPrefix(
  targetPath: string,
  oldPrefix: string,
  newPrefix: string,
  isDirectory: boolean,
  platform: string
): string {
  const target = targetPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const old = oldPrefix.replace(/\\/g, '/').replace(/\/+$/, '')
  const comparableTarget = comparablePath(target, platform)
  const comparableOld = comparablePath(old, platform)
  const matches = isDirectory
    ? comparableTarget === comparableOld || comparableTarget.startsWith(`${comparableOld}/`)
    : comparableTarget === comparableOld
  if (!matches) return targetPath
  const suffix = target.slice(old.length)
  const separator = newPrefix.includes('\\') ? '\\' : '/'
  const nextBase = newPrefix.replace(/[\\/]+$/, '')
  return nextBase + (separator === '/' ? suffix : suffix.replace(/\//g, '\\'))
}

/** Whether `candidate` is `target` itself or (when `target` is a directory) lies below it. */
export function isPathAtOrBelow(
  candidate: string,
  target: string,
  isDirectory: boolean,
  platform: string
): boolean {
  const candidateKey = comparablePath(candidate, platform)
  const targetKey = comparablePath(target, platform)
  return candidateKey === targetKey || (isDirectory && candidateKey.startsWith(`${targetKey}/`))
}

/** A package continues the chain only while it holds exactly one directory and nothing else */
export function hasSingleDirectoryChild(entries: WorkspaceDirEntry[]): boolean {
  return entries.length === 1 && entries[0].isDirectory
}

/**
 * Follow a single-directory package chain from `start`.
 *
 * Each step lists the current directory; the chain stops at the first directory that has anything
 * else in it (a file, a second directory, or nothing). The returned `children` belong to the
 * deepest directory, so the caller can render its contents when the row is expanded.
 *
 * The caller decides when compaction applies (the explorer only does it for children of a Java
 * source root), so this function does not re-check whether `start` is a package itself.
 */
export async function loadPackageChain(
  start: WorkspaceDirEntry,
  listDirectory: (path: string) => Promise<WorkspaceDirEntry[]>,
  maxDepth = MAX_PACKAGE_CHAIN_DEPTH
): Promise<PackageChain> {
  const chain = [start.path]
  const labels = [start.name]
  let current = start
  let children = await listDirectory(current.path)

  while (chain.length < maxDepth && hasSingleDirectoryChild(children)) {
    const next = children[0]
    // Never swallow a source/resource root or a directory outside the Java tree.
    if (!isJavaPackagePath(next.path)) break
    labels.push(next.name)
    chain.push(next.path)
    current = next
    children = await listDirectory(current.path)
  }

  return { label: labels.join('.'), path: current.path, chain, children }
}
