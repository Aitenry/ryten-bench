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
