import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import {
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiCheckLine,
  RiCollapseDiagonalLine,
  RiDeleteBin6Line,
  RiEditLine,
  RiExternalLinkLine,
  RiFileAddLine,
  RiFileCopyLine,
  RiFileTextLine,
  RiFolderAddLine,
  RiFolder3Fill,
  RiFolder3Line,
  RiFolderOpenFill,
  RiRefreshLine
} from '@remixicon/react'
import { getFileIcon } from '../../utils/harness/fileIcons'
import { useTranslation } from '@renderer/i18n'
import { useMessage } from '@renderer/hooks/useMessage'
import { harnessApi } from '../../api/harness'
import {
  basenameOfPath,
  isPathAtOrBelow,
  isJavaPackagePath,
  isJavaResourceRoot,
  isJavaSourceRoot,
  loadPackageChain,
  replacePathPrefix,
  workspaceRelativePath
} from '../../utils/harness/workspaceTree'
import {
  normalizeWorkspaceEntryName,
  type WorkspaceEntryKind,
  type WorkspaceEntryOpResult
} from '@shared/harness/workspace-entry'
import FileExplorerMenu, { type ExplorerMenuEntry } from './FileExplorerMenu'
import './file-explorer.css'

export interface FileEntry {
  name: string
  isDirectory: boolean
  path: string
}

interface FileExplorerProps {
  workspacePath: string
  isDarkMode: boolean
  colorBgContainer: string
  colorText: string
  colorTextTertiary: string
  onOpenFile: (filePath: string, fileName: string) => void
  activeFilePath?: string | null
  /**
   * The (real absolute) path requested for reveal: when it changes, expand the tree level by level and highlight it.
   * Triggered from tool cards (ls) — "show this directory in the explorer".
   * Carries a nonce: requesting the same directory again (the user collapsed the tree and clicked
   * the card once more) must expand it again.
   */
  revealRequest?: { path: string; nonce: number } | null
  /** Files with pending changes → number of changes (count on file rows, a dot on parent directories) */
  pendingByPath?: Map<string, number>
  /** Total number of pending changes (when > 0 the title bar shows an entry that can keep them all at once) */
  pendingTotal?: number
  /**
   * Number of **files** with pending changes (reported in the title bar too when > 1).
   *
   * Why it is required: pendingTotal is the **number of change records** (one per model write/edit),
   * so a file changed 10 times counts as 10 — reporting only that number makes people think 10
   * files were touched (user feedback 2026-09-23: "only one file was edited, but this shows 10").
   */
  pendingFiles?: number
  /** Keep all (clear every pending-review mark; disk content is unchanged) */
  onKeepAllPending?: () => void
  /**
   * Disk change event (model writes / command execution / external editor): refresh only the
   * affected directories, and **preserve the expanded state** — this is exactly the fix for
   * "collapsed content gets collapsed again after refreshing".
   */
  fsEvent?: { nonce: number; paths: string[] } | null
  /** Explorer file operations (implemented by WorkspacePanel: confirmation, toasts, open-tab sync) */
  onCreateEntry: (
    parentPath: string,
    name: string,
    kind: WorkspaceEntryKind
  ) => Promise<WorkspaceEntryOpResult>
  onRenameEntry: (
    targetPath: string,
    newName: string,
    isDirectory: boolean
  ) => Promise<WorkspaceEntryOpResult>
  onDeleteEntry: (
    targetPath: string,
    name: string,
    isDirectory: boolean
  ) => Promise<WorkspaceEntryOpResult>
  onRevealEntry: (targetPath: string) => Promise<WorkspaceEntryOpResult>
}

interface TreeNode extends FileEntry {
  children: TreeNode[] | null
  expanded: boolean
  loaded: boolean
  /**
   * Absolute paths folded into this row by Java package compaction (`cn.iocoder.yudao...`).
   * Reveal requests and disk-change refreshes can target an intermediate path, so lookups match
   * the whole chain instead of only the deepest directory.
   */
  packageChain?: string[]
}

interface VisibleRow {
  node: TreeNode
  depth: number
}

type EditingState =
  | { mode: 'create'; parentPath: string; kind: WorkspaceEntryKind; value: string }
  | {
      mode: 'rename'
      nodePath: string
      originalName: string
      isDirectory: boolean
      value: string
    }

type ExplorerMenuTarget = { type: 'root' } | { type: 'node'; node: TreeNode }

interface ExplorerMenuState {
  x: number
  y: number
  target: ExplorerMenuTarget
}

/** Persistence key for the expanded state (isolated per workspace) */
function storageKey(workspacePath: string): string {
  return `workspace-explorer:${workspacePath.replace(/\\/g, '/')}`
}

/** Path normalization (for comparison: forward slashes, no trailing slash, case-insensitive on Windows) */
function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** Get the parent directory (after normalization) */
function parentOf(p: string): string {
  const normalized = p.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return index > 0 ? normalized.slice(0, index) : normalized
}

/** Does this row (or one of the directories folded into it) stand for `wanted`? */
function nodeHasPath(node: TreeNode, wanted: string): boolean {
  if (normalizePath(node.path) === wanted) return true
  return node.packageChain?.some((path) => normalizePath(path) === wanted) ?? false
}

/** Does `candidate` equal `target`, or sit below it when `target` is a directory? */
/**
 * IntelliJ-style Java package icon: an outlined folder with a dot in the middle.
 * Plain folders use the filled amber icon so packages remain distinguishable at a glance.
 */
const PackageIcon: React.FC<{ color: string }> = ({ color }) => (
  <span className="rb-package-icon" aria-hidden="true">
    <RiFolder3Line size={15} style={{ color }} />
    <span className="rb-package-dot" style={{ background: color }} />
  </span>
)

/** Resource-root folder: a normal folder with the lighter gold stripe IntelliJ uses */
const ResourceFolderIcon: React.FC<{ color: string }> = ({ color }) => (
  <span className="rb-resource-icon" aria-hidden="true">
    <RiFolder3Fill size={15} style={{ color }} />
    <span className="rb-resource-stripe" />
  </span>
)

const FileExplorer: React.FC<FileExplorerProps> = ({
  workspacePath,
  isDarkMode,
  colorBgContainer,
  colorText,
  colorTextTertiary,
  onOpenFile,
  activeFilePath,
  revealRequest,
  pendingByPath,
  pendingTotal = 0,
  pendingFiles = 0,
  onKeepAllPending,
  fsEvent,
  onCreateEntry,
  onRenameEntry,
  onDeleteEntry,
  onRevealEntry
}) => {
  const [rootNodes, setRootNodes] = useState<TreeNode[]>([])
  const [loading, setLoading] = useState(false)
  const [selectedPath, setSelectedPath] = useState<string | null>(activeFilePath ?? null)
  const [editing, setEditing] = useState<EditingState | null>(null)
  const [menu, setMenu] = useState<ExplorerMenuState | null>(null)
  const { t } = useTranslation()
  const { viewMessage } = useMessage()
  /** Current snapshot of the tree: revealPath needs to read/load child nodes level by level without triggering extra renders */
  const rootNodesRef = useRef<TreeNode[]>([])
  rootNodesRef.current = rootNodes
  /**
   * Set of expanded directories (absolute paths, compared after normalization).
   * This is the **single source of truth** for the expanded state: after a refresh (manual or
   * disk-driven) the tree is restored level by level from it, no longer relying on the tree
   * nodes' own expanded flags (re-listing a directory replaces its nodes entirely).
   */
  const expandedRef = useRef<Set<string>>(new Set())
  const saveTimerRef = useRef<number | null>(null)
  /** The tree receives keyboard focus for arrow-key navigation (see handleTreeKeyDown) */
  const scrollRef = useRef<HTMLDivElement>(null)
  /** Shared input for inline create / rename rows */
  const editInputRef = useRef<HTMLInputElement | null>(null)
  /** Guards inline editing against double submits and blur-after-cancel */
  const submittingRef = useRef(false)
  const editingCancelledRef = useRef(false)

  const fetchDir = useCallback(async (dirPath: string): Promise<FileEntry[]> => {
    return harnessApi.workspace.listDir(dirPath)
  }, [])

  const makeNode = useCallback(
    (entry: FileEntry): TreeNode => ({
      ...entry,
      children: null,
      expanded: false,
      loaded: false
    }),
    []
  )

  const makeNodes = useCallback(
    (entries: FileEntry[]): TreeNode[] => entries.map((entry) => makeNode(entry)),
    [makeNode]
  )

  /**
   * Build the rows for one directory.
   *
   * The IntelliJ project view shows a Java package chain as one dotted row. We only compact the
   * direct children of a source root (`src/main/java`), which is where the long
   * `cn.iocoder.yudao.module.system` chains live; deeper directories load normally when expanded.
   * Each chain costs one listDirectory call per folded directory, so this stays bounded.
   */
  const listTree = useCallback(
    async (dirPath: string): Promise<TreeNode[]> => {
      const entries = await fetchDir(dirPath)
      if (!isJavaSourceRoot(dirPath)) return makeNodes(entries)
      return Promise.all(
        entries.map(async (entry) => {
          if (!entry.isDirectory) return makeNode(entry)
          try {
            const chain = await loadPackageChain(entry, fetchDir)
            return {
              name: chain.label,
              isDirectory: true,
              path: chain.path,
              children: makeNodes(chain.children),
              expanded: false,
              loaded: true,
              packageChain: chain.chain
            }
          } catch (err) {
            // A directory that vanished mid-walk falls back to an ordinary (lazy) row.
            console.warn('Failed to compact a Java package chain:', err)
            return makeNode(entry)
          }
        })
      )
    },
    [fetchDir, makeNode, makeNodes]
  )

  /** Persist the expanded state (debounced: expanding several directories in a row writes once) */
  const persistExpanded = useCallback(() => {
    if (!workspacePath) return
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      try {
        localStorage.setItem(storageKey(workspacePath), JSON.stringify([...expandedRef.current]))
      } catch {
        // Fail silently when storage is unavailable (private mode etc.): the in-memory expanded state remains valid
      }
    }, 200)
  }, [workspacePath])

  // On unmount (workspace switch / panel close / app quit) flush the pending expanded state immediately,
  // otherwise expanding a directory and closing the panel makes it "all collapsed" again next time
  useEffect(() => {
    return () => {
      if (saveTimerRef.current === null || !workspacePath) return
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
      try {
        localStorage.setItem(storageKey(workspacePath), JSON.stringify([...expandedRef.current]))
      } catch {
        // Same as above: ignore when storage is unavailable
      }
    }
  }, [workspacePath])

  /** Restore level by level from the saved expanded set (load only directories on expanded paths) */
  const restoreExpanded = useCallback(
    async (nodes: TreeNode[], cancelled: () => boolean): Promise<void> => {
      for (const node of nodes) {
        if (!node.isDirectory) continue
        if (!expandedRef.current.has(normalizePath(node.path))) continue
        if (!node.loaded) {
          try {
            node.children = await listTree(node.path)
            node.loaded = true
          } catch {
            // The directory may have been deleted: skip it but keep the parent
            continue
          }
        }
        node.expanded = true
        if (cancelled()) return
        if (node.children) await restoreExpanded(node.children, cancelled)
      }
    },
    [listTree]
  )

  /**
   * Reload the root directory (refresh button / root change).
   * Key point: **preserve the expanded state** — reload and expand level by level from expandedRef;
   * this is the direct fix for "collapsed content gets collapsed again after refreshing the explorer".
   */
  const loadRoot = useCallback(
    (showLoading = true) => {
      if (!workspacePath) return
      if (showLoading) setLoading(true)
      let cancelled = false
      listTree(workspacePath)
        .then(async (nodes) => {
          await restoreExpanded(nodes, () => cancelled)
          if (cancelled) return
          setRootNodes(nodes)
        })
        // Previously there was no catch here, so a deleted directory / permission error produced an unhandled rejection and a blank UI
        .catch((err) => {
          console.error('Failed to load workspace root:', err)
          if (!cancelled) setRootNodes([])
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
      return () => {
        cancelled = true
      }
    },
    [workspacePath, listTree, restoreExpanded]
  )

  // Workspace change: first read back this workspace's expanded state, then load the root directory
  useEffect(() => {
    if (!workspacePath) return
    expandedRef.current = new Set<string>()
    try {
      const raw = localStorage.getItem(storageKey(workspacePath))
      if (raw) {
        const saved = JSON.parse(raw) as unknown
        if (Array.isArray(saved)) {
          expandedRef.current = new Set(saved.map((p) => normalizePath(String(p))))
        }
      }
    } catch {
      // Treat a parse failure as "everything collapsed"
    }
    setEditing(null)
    setMenu(null)
    setSelectedPath(null)
    const cancel = loadRoot()
    return cancel
  }, [workspacePath, loadRoot])

  // Opening a file elsewhere (tool card, tab strip, command palette) highlights its row.
  useEffect(() => {
    if (activeFilePath) setSelectedPath(activeFilePath)
  }, [activeFilePath])

  /** Find a directory node by path (including paths folded into a package row) */
  const findNode = useCallback((targetPath: string): TreeNode | null => {
    const wanted = normalizePath(targetPath)
    const walk = (nodes: TreeNode[]): TreeNode | null => {
      for (const node of nodes) {
        if (nodeHasPath(node, wanted)) return node
        if (node.children) {
          const found = walk(node.children)
          if (found) return found
        }
      }
      return null
    }
    return walk(rootNodesRef.current)
  }, [])

  /**
   * Re-list a directory and merge the results:
   * entries that still exist **reuse the original node objects** (expanded state and loaded
   * children are preserved), new entries are inserted, disappeared ones removed. This way a
   * disk-change refresh does not collapse the tree.
   */
  const refreshDir = useCallback(
    async (dirPath: string): Promise<void> => {
      const isRoot = normalizePath(dirPath) === normalizePath(workspacePath)
      const node = isRoot ? null : findNode(dirPath)
      if (!isRoot && (!node || !node.isDirectory || !node.loaded)) return
      try {
        // A source root's rows are package chains, so there is nothing to merge by path:
        // rebuild the rows (and the chain labels) from disk, then restore the expanded state.
        if (isJavaSourceRoot(dirPath)) {
          const rebuilt = await listTree(dirPath)
          await restoreExpanded(rebuilt, () => false)
          if (isRoot) setRootNodes(rebuilt)
          else {
            node!.children = rebuilt
            setRootNodes([...rootNodesRef.current])
          }
          return
        }
        const entries = await fetchDir(dirPath)
        const existing = isRoot ? rootNodesRef.current : (node!.children ?? [])
        const byPath = new Map(existing.map((child) => [normalizePath(child.path), child]))
        const merged = entries.map((entry) => {
          const found = byPath.get(normalizePath(entry.path))
          if (found) {
            byPath.delete(normalizePath(entry.path))
            return found
          }
          return makeNode(entry)
        })
        if (isRoot) setRootNodes(merged)
        else {
          node!.children = merged
          setRootNodes([...rootNodesRef.current])
        }
      } catch (err) {
        console.warn('Failed to refresh directory:', err)
      }
    },
    [workspacePath, fetchDir, findNode, listTree, makeNode, restoreExpanded]
  )

  /**
   * Reveal (when a tool card's ls is clicked): walk from the root to the target directory and expand it.
   *
   * Paths are compared with forward slashes — the workspace path and the sub-paths returned by the
   * main process both use backslashes on Windows, but the target path held by the renderer comes
   * from virtual path concatenation, so the two sides are not guaranteed to use the same separator.
   * Levels not yet loaded are loaded in place (same listTree as toggleExpand), then the tree is
   * refreshed once at the end.
   */
  useEffect(() => {
    const target = revealRequest?.path
    if (!target) return
    let cancelled = false

    const run = async (): Promise<void> => {
      const rootNorm = normalizePath(workspacePath)
      const targetNorm = normalizePath(target)
      const segments = targetNorm.startsWith(rootNorm)
        ? targetNorm.slice(rootNorm.length).split('/').filter(Boolean)
        : []
      if (segments.length === 0) return

      let nodes = rootNodesRef.current
      let parentNorm = rootNorm
      let changed = false
      for (const segment of segments) {
        const wanted = `${parentNorm}/${segment}`
        const node = nodes.find((n) => nodeHasPath(n, wanted))
        if (!node || !node.isDirectory) return
        // The target is an intermediate directory of a compacted package row: reveal the row
        // itself, since the individual level has no row of its own anymore.
        if (normalizePath(node.path) !== wanted) {
          if (!node.expanded) {
            node.expanded = true
            expandedRef.current.add(normalizePath(node.path))
            changed = true
          }
          break
        }
        if (!node.loaded) {
          try {
            const entries = await listTree(node.path)
            if (cancelled) return
            node.children = entries
            node.loaded = true
          } catch (err) {
            console.warn('Failed to reveal directory:', err)
            return
          }
        }
        node.expanded = true
        expandedRef.current.add(normalizePath(node.path))
        changed = true
        parentNorm = normalizePath(node.path)
        nodes = node.children ?? []
      }
      if (!cancelled && changed) {
        persistExpanded()
        setRootNodes([...rootNodesRef.current])
      }
    }
    void run()
    return () => {
      cancelled = true
    }
    // rootNodes.length is a dependency: when the panel just mounted the root is still loading
    // asynchronously and the reveal request would miss; once the root is loaded (length changes)
    // it reruns automatically. run is idempotent (expansion only) and cannot self-trigger.
  }, [revealRequest, workspacePath, listTree, persistExpanded, rootNodes.length])

  /** Disk change: refresh only the affected directories (preserving the expanded state), not the whole tree */
  useEffect(() => {
    const changes = fsEvent?.paths
    if (!changes || changes.length === 0) return
    const rootNorm = normalizePath(workspacePath)
    // Normalized path → the path actually used for listing (listing must use the original path; Windows separators must not be swapped blindly)
    const targets = new Set<string>()
    for (const changed of changes) {
      const normalized = normalizePath(changed)
      if (!normalized.startsWith(rootNorm)) continue
      targets.add(normalizePath(parentOf(changed)))
    }
    if (targets.size === 0) return
    void (async () => {
      for (const target of targets) {
        if (target === rootNorm) {
          await refreshDir(workspacePath)
          continue
        }
        const node = findNode(target)
        if (!node) continue
        // A change inside a folded package chain is not visible to the deepest directory:
        // rebuild the chain from its source root instead of refreshing the wrong level.
        if (
          normalizePath(node.path) !== target &&
          node.packageChain &&
          node.packageChain.length > 1
        ) {
          const chainStart = node.packageChain[0]
          const chainParent = chainStart.replace(/[\\/][^\\/]+$/, '')
          await refreshDir(chainParent)
          continue
        }
        await refreshDir(node.path)
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fsEvent?.nonce])

  const toggleExpand = useCallback(
    async (node: TreeNode) => {
      if (!node.isDirectory) {
        onOpenFile(node.path, node.name)
        return
      }
      const key = normalizePath(node.path)
      if (node.expanded) {
        node.expanded = false
        expandedRef.current.delete(key)
        persistExpanded()
        setRootNodes([...rootNodesRef.current])
        return
      }
      if (!node.loaded) {
        try {
          const entries = await listTree(node.path)
          node.children = entries
          node.loaded = true
        } catch (err) {
          console.error('Failed to expand directory:', err)
          return
        }
      }
      node.expanded = true
      expandedRef.current.add(key)
      persistExpanded()
      setRootNodes([...rootNodesRef.current])
    },
    [listTree, onOpenFile, persistExpanded]
  )

  /** Flatten the expanded tree into rows: keyboard navigation and reveal both work on this list */
  const visibleRows = useMemo<VisibleRow[]>(() => {
    const rows: VisibleRow[] = []
    const walk = (nodes: TreeNode[], depth: number): void => {
      for (const node of nodes) {
        rows.push({ node, depth })
        if (node.isDirectory && node.expanded && node.children) walk(node.children, depth + 1)
      }
    }
    walk(rootNodes, 0)
    return rows
  }, [rootNodes])

  const selectedIndex = useMemo(() => {
    if (!selectedPath) return -1
    const wanted = normalizePath(selectedPath)
    return visibleRows.findIndex((row) => normalizePath(row.node.path) === wanted)
  }, [visibleRows, selectedPath])

  /** Where the inline "new entry" draft row appears when creating inside an expanded folder/root */
  const draftPlacement = useMemo<{ index: number; depth: number } | null>(() => {
    if (!editing || editing.mode !== 'create') return null
    const parentNorm = normalizePath(editing.parentPath)
    if (parentNorm === normalizePath(workspacePath)) {
      return { index: visibleRows.length, depth: 0 }
    }
    const parentIndex = visibleRows.findIndex((row) => normalizePath(row.node.path) === parentNorm)
    if (parentIndex < 0) return { index: visibleRows.length, depth: 0 }
    const parentDepth = visibleRows[parentIndex].depth
    let end = parentIndex
    for (
      let index = parentIndex + 1;
      index < visibleRows.length && visibleRows[index].depth > parentDepth;
      index += 1
    ) {
      end = index
    }
    return { index: end + 1, depth: parentDepth + 1 }
  }, [editing, visibleRows, workspacePath])

  const selectRowAt = useCallback(
    (index: number): void => {
      const row = visibleRows[index]
      if (!row) return
      setSelectedPath(row.node.path)
      requestAnimationFrame(() => {
        const element = scrollRef.current?.querySelector(`[data-row-index="${index}"]`)
        element?.scrollIntoView({ block: 'nearest' })
      })
    },
    [visibleRows]
  )

  /** Keep expanded-folder keys pointing at a renamed directory and its descendants */
  const remapExpandedPaths = useCallback(
    (oldPath: string, newPath: string, isDirectory: boolean): void => {
      if (!isDirectory) return
      const oldNorm = normalizePath(oldPath)
      const newNorm = normalizePath(newPath)
      const next = new Set<string>()
      for (const key of expandedRef.current) {
        next.add(normalizePath(replacePathPrefix(key, oldNorm, newNorm, true, window.api.platform)))
      }
      expandedRef.current = next
      persistExpanded()
    },
    [persistExpanded]
  )

  const pruneExpandedPaths = useCallback(
    (targetPath: string, isDirectory: boolean): void => {
      const targetNorm = normalizePath(targetPath)
      const next = new Set<string>()
      for (const key of expandedRef.current) {
        if (key === targetNorm) continue
        if (isDirectory && key.startsWith(`${targetNorm}/`)) continue
        next.add(key)
      }
      expandedRef.current = next
      persistExpanded()
    },
    [persistExpanded]
  )

  const cancelEditing = useCallback((): void => {
    editingCancelledRef.current = true
    submittingRef.current = false
    setEditing(null)
  }, [])

  const collapseAll = useCallback((): void => {
    const clear = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        node.expanded = false
        if (node.children) clear(node.children)
      }
    }
    clear(rootNodesRef.current)
    expandedRef.current = new Set()
    persistExpanded()
    setRootNodes([...rootNodesRef.current])
    cancelEditing()
    setMenu(null)
  }, [cancelEditing, persistExpanded])

  const ensureExpanded = useCallback(
    async (node: TreeNode): Promise<boolean> => {
      if (!node.isDirectory) return false
      if (!node.loaded) {
        try {
          node.children = await listTree(node.path)
          node.loaded = true
        } catch (err) {
          console.error('Failed to expand directory:', err)
          return false
        }
      }
      if (!node.expanded) {
        node.expanded = true
        expandedRef.current.add(normalizePath(node.path))
        persistExpanded()
        setRootNodes([...rootNodesRef.current])
      }
      return true
    },
    [listTree, persistExpanded]
  )

  const beginCreate = useCallback(
    async (kind: WorkspaceEntryKind, parentNode: TreeNode | null): Promise<void> => {
      setMenu(null)
      if (parentNode) {
        if (!parentNode.isDirectory) return
        if (!(await ensureExpanded(parentNode))) return
      }
      editingCancelledRef.current = false
      submittingRef.current = false
      setEditing({
        mode: 'create',
        parentPath: parentNode ? parentNode.path : workspacePath,
        kind,
        value: ''
      })
    },
    [ensureExpanded, workspacePath]
  )

  const beginRename = useCallback((node: TreeNode): void => {
    setMenu(null)
    editingCancelledRef.current = false
    submittingRef.current = false
    setSelectedPath(node.path)
    const actualName = basenameOfPath(node.path)
    setEditing({
      mode: 'rename',
      nodePath: node.path,
      originalName: actualName,
      isDirectory: node.isDirectory,
      value: actualName
    })
  }, [])

  const focusEditInput = useCallback((): void => {
    requestAnimationFrame(() => {
      editInputRef.current?.focus()
      editInputRef.current?.select()
    })
  }, [])

  const commitEditing = useCallback(async (): Promise<void> => {
    const current = editing
    if (!current || submittingRef.current) return
    if (editingCancelledRef.current) {
      editingCancelledRef.current = false
      return
    }
    const name = normalizeWorkspaceEntryName(current.value)
    if (!name) {
      cancelEditing()
      return
    }
    if (current.mode === 'rename' && name === current.originalName) {
      cancelEditing()
      return
    }
    submittingRef.current = true
    try {
      if (current.mode === 'create') {
        const result = await onCreateEntry(current.parentPath, name, current.kind)
        if (!result.ok) {
          focusEditInput()
          return
        }
        editingCancelledRef.current = true
        setEditing(null)
        setSelectedPath(result.path)
        loadRoot(false)
        if (current.kind === 'file') onOpenFile(result.path, name)
        return
      }
      const result = await onRenameEntry(current.nodePath, name, current.isDirectory)
      if (!result.ok) {
        focusEditInput()
        return
      }
      editingCancelledRef.current = true
      remapExpandedPaths(current.nodePath, result.path, current.isDirectory)
      setEditing(null)
      setSelectedPath(result.path)
      loadRoot(false)
    } finally {
      submittingRef.current = false
    }
  }, [
    cancelEditing,
    editing,
    focusEditInput,
    loadRoot,
    onCreateEntry,
    onOpenFile,
    onRenameEntry,
    remapExpandedPaths
  ])

  // Focus and select the inline input whenever a create / rename session starts.
  const editingIdentity = editing
    ? editing.mode === 'create'
      ? `create:${editing.parentPath}:${editing.kind}`
      : `rename:${editing.nodePath}`
    : null
  useEffect(() => {
    if (!editingIdentity) return
    focusEditInput()
  }, [editingIdentity, focusEditInput])

  const handleEditKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      void commitEditing()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancelEditing()
      return
    }
    event.stopPropagation()
  }

  const handleEditBlur = (): void => {
    void commitEditing()
  }

  const requestDelete = useCallback(
    async (node: TreeNode): Promise<void> => {
      setMenu(null)
      if (
        editing &&
        editing.mode === 'rename' &&
        normalizePath(editing.nodePath) === normalizePath(node.path)
      ) {
        cancelEditing()
      }
      const result = await onDeleteEntry(node.path, node.name, node.isDirectory)
      if (!result.ok) return
      pruneExpandedPaths(node.path, node.isDirectory)
      if (
        selectedPath &&
        isPathAtOrBelow(selectedPath, node.path, node.isDirectory, window.api.platform)
      ) {
        const parentPath = parentOf(node.path)
        setSelectedPath(
          normalizePath(parentPath) === normalizePath(workspacePath) ? null : parentPath
        )
      }
      loadRoot(false)
    },
    [
      cancelEditing,
      editing,
      loadRoot,
      onDeleteEntry,
      pruneExpandedPaths,
      selectedPath,
      workspacePath
    ]
  )

  const copyText = useCallback(
    async (value: string, successMessage: string): Promise<void> => {
      if (!value) return
      try {
        await navigator.clipboard.writeText(value)
        viewMessage('workspace-explorer-copy', 'success', successMessage)
      } catch {
        viewMessage('workspace-explorer-copy', 'error', t('common.action.copyFailed'))
      }
    },
    [t, viewMessage]
  )

  const openRowMenu = useCallback(
    (event: React.MouseEvent, node: TreeNode): void => {
      event.preventDefault()
      event.stopPropagation()
      if (editing) cancelEditing()
      setSelectedPath(node.path)
      setMenu({ x: event.clientX, y: event.clientY, target: { type: 'node', node } })
    },
    [cancelEditing, editing]
  )

  const openRootMenu = useCallback(
    (event: React.MouseEvent): void => {
      event.preventDefault()
      if (editing) cancelEditing()
      setMenu({ x: event.clientX, y: event.clientY, target: { type: 'root' } })
    },
    [cancelEditing, editing]
  )

  const closeMenu = useCallback((): void => setMenu(null), [])

  const buildMenuItems = (target: ExplorerMenuTarget): ExplorerMenuEntry[] => {
    const items: ExplorerMenuEntry[] = []
    if (target.type === 'node') {
      const { node } = target
      if (node.isDirectory) {
        items.push(
          {
            key: 'new-file',
            label: t('harness.fileExplorer.newFile'),
            icon: <RiFileAddLine size={14} />,
            onSelect: () => void beginCreate('file', node)
          },
          {
            key: 'new-folder',
            label: t('harness.fileExplorer.newFolder'),
            icon: <RiFolderAddLine size={14} />,
            onSelect: () => void beginCreate('directory', node)
          },
          { type: 'separator', key: 'sep-create' },
          {
            key: 'toggle-expanded',
            label: node.expanded
              ? t('harness.fileExplorer.collapse')
              : t('harness.fileExplorer.expand'),
            icon: node.expanded ? <RiArrowDownSLine size={14} /> : <RiArrowRightSLine size={14} />,
            onSelect: () => void toggleExpand(node)
          },
          { type: 'separator', key: 'sep-entry' }
        )
      } else {
        items.push(
          {
            key: 'open',
            label: t('harness.fileExplorer.open'),
            icon: <RiFileTextLine size={14} />,
            hint: 'Enter',
            onSelect: () => onOpenFile(node.path, node.name)
          },
          { type: 'separator', key: 'sep-entry' }
        )
      }
      items.push(
        {
          key: 'rename',
          label: t('harness.fileExplorer.rename'),
          icon: <RiEditLine size={14} />,
          hint: 'F2',
          onSelect: () => beginRename(node)
        },
        {
          key: 'delete',
          label: t('harness.fileExplorer.delete'),
          icon: <RiDeleteBin6Line size={14} />,
          hint: 'Del',
          danger: true,
          onSelect: () => void requestDelete(node)
        },
        { type: 'separator', key: 'sep-clipboard' },
        {
          key: 'copy-path',
          label: t('harness.fileExplorer.copyPath'),
          icon: <RiFileCopyLine size={14} />,
          onSelect: () => void copyText(node.path, t('harness.fileExplorer.copiedPath'))
        },
        {
          key: 'copy-relative-path',
          label: t('harness.fileExplorer.copyRelativePath'),
          icon: <RiFileCopyLine size={14} />,
          onSelect: () =>
            void copyText(
              workspaceRelativePath(workspacePath, node.path, window.api.platform),
              t('harness.fileExplorer.copiedRelativePath')
            )
        },
        {
          key: 'reveal',
          label: t('harness.fileExplorer.revealInFileManager'),
          icon: <RiExternalLinkLine size={14} />,
          onSelect: () => void onRevealEntry(node.path)
        }
      )
      return items
    }
    items.push(
      {
        key: 'new-file',
        label: t('harness.fileExplorer.newFile'),
        icon: <RiFileAddLine size={14} />,
        onSelect: () => void beginCreate('file', null)
      },
      {
        key: 'new-folder',
        label: t('harness.fileExplorer.newFolder'),
        icon: <RiFolderAddLine size={14} />,
        onSelect: () => void beginCreate('directory', null)
      },
      { type: 'separator', key: 'sep-root' },
      {
        key: 'copy-path',
        label: t('harness.fileExplorer.copyPath'),
        icon: <RiFileCopyLine size={14} />,
        onSelect: () => void copyText(workspacePath, t('harness.fileExplorer.copiedPath'))
      },
      {
        key: 'reveal',
        label: t('harness.fileExplorer.revealInFileManager'),
        icon: <RiExternalLinkLine size={14} />,
        onSelect: () => void onRevealEntry(workspacePath)
      },
      { type: 'separator', key: 'sep-root-actions' },
      {
        key: 'refresh',
        label: t('harness.fileExplorer.refresh'),
        icon: <RiRefreshLine size={14} />,
        onSelect: () => loadRoot()
      },
      {
        key: 'collapse-all',
        label: t('harness.fileExplorer.collapseAll'),
        icon: <RiCollapseDiagonalLine size={14} />,
        onSelect: collapseAll
      }
    )
    return items
  }

  const openKeyboardMenu = (row: VisibleRow, index: number): void => {
    const element = scrollRef.current?.querySelector<HTMLElement>(`[data-row-index="${index}"]`)
    const rect = element?.getBoundingClientRect()
    setMenu({
      x: rect ? rect.left + 24 : 24,
      y: rect ? rect.bottom : 24,
      target: { type: 'node', node: row.node }
    })
  }

  /** Arrow keys follow IntelliJ's project view; F2 / Delete / Menu open the standard row actions */
  const handleTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const targetTag = (event.target as HTMLElement | null)?.tagName
    if (targetTag === 'INPUT' || targetTag === 'TEXTAREA') return
    if (visibleRows.length === 0) return
    const row = selectedIndex >= 0 ? visibleRows[selectedIndex] : null
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        selectRowAt(selectedIndex < 0 ? 0 : Math.min(selectedIndex + 1, visibleRows.length - 1))
        break
      case 'ArrowUp':
        event.preventDefault()
        selectRowAt(selectedIndex < 0 ? visibleRows.length - 1 : Math.max(selectedIndex - 1, 0))
        break
      case 'Home':
        event.preventDefault()
        selectRowAt(0)
        break
      case 'End':
        event.preventDefault()
        selectRowAt(visibleRows.length - 1)
        break
      case 'ArrowRight':
        if (!row) return
        event.preventDefault()
        if (!row.node.isDirectory) return
        if (!row.node.expanded) {
          void toggleExpand(row.node)
        } else if (
          selectedIndex + 1 < visibleRows.length &&
          visibleRows[selectedIndex + 1].depth > row.depth
        ) {
          selectRowAt(selectedIndex + 1)
        }
        break
      case 'ArrowLeft':
        if (!row) return
        event.preventDefault()
        if (row.node.isDirectory && row.node.expanded) {
          void toggleExpand(row.node)
          return
        }
        for (let index = selectedIndex - 1; index >= 0; index -= 1) {
          if (visibleRows[index].depth < row.depth) {
            selectRowAt(index)
            break
          }
        }
        break
      case 'Enter':
        if (!row) return
        event.preventDefault()
        setSelectedPath(row.node.path)
        void toggleExpand(row.node)
        break
      case 'F2':
        if (!row) return
        event.preventDefault()
        beginRename(row.node)
        break
      case 'Delete':
        if (!row) return
        event.preventDefault()
        void requestDelete(row.node)
        break
      case 'ContextMenu':
        if (!row) return
        event.preventDefault()
        openKeyboardMenu(row, selectedIndex)
        break
      case 'F10':
        if (!row || !event.shiftKey) return
        event.preventDefault()
        openKeyboardMenu(row, selectedIndex)
        break
      default:
        break
    }
  }

  const titleBarBg = isDarkMode ? '#252526' : '#f3f3f3'
  const titleBarBorder = isDarkMode ? '#1e1e1e' : '#e4e4e4'
  const folderColor = isDarkMode ? '#dcb67a' : '#b8863b'
  const sourceColor = isDarkMode ? '#7aa9ef' : '#3f7fca'
  const resourceColor = isDarkMode ? '#d9b06a' : '#b08832'
  /** Folder name shown in the explorer toolbar (the tab itself reads "Explorer") */
  const workspaceName =
    workspacePath
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || workspacePath

  const getRelativePath = (absPath: string): string => {
    const normalizedWs = workspacePath.replace(/\\/g, '/').replace(/\/$/, '')
    const normalizedPath = absPath.replace(/\\/g, '/')
    if (normalizedPath.startsWith(normalizedWs)) {
      return normalizedPath.slice(normalizedWs.length) || '/'
    }
    return '/' + normalizedPath.replace(/^\/+/, '')
  }

  const handleDragStart = (e: React.DragEvent, node: TreeNode): void => {
    const relativePath = getRelativePath(node.path)
    e.dataTransfer.setData('text/plain', relativePath)
    e.dataTransfer.setData(
      'application/json',
      JSON.stringify({ path: relativePath, isDirectory: node.isDirectory })
    )
    e.dataTransfer.effectAllowed = 'copy'
  }

  /** Set of directories containing pending changes (parent directories show a dot, visible whether expanded or not) */
  const pendingDirs = useMemo(() => {
    const dirs = new Set<string>()
    if (!pendingByPath) return dirs
    for (const filePath of pendingByPath.keys()) {
      let dir = parentOf(filePath)
      const rootNorm = normalizePath(workspacePath)
      while (dir.startsWith(rootNorm) && dir.length >= rootNorm.length) {
        if (dirs.has(dir)) break
        dirs.add(dir)
        const next = parentOf(dir)
        if (next === dir) break
        dir = next
      }
    }
    return dirs
  }, [pendingByPath, workspacePath])

  const renderDirectoryIcon = (node: TreeNode): React.ReactNode => {
    if (isJavaSourceRoot(node.path)) {
      return <RiFolder3Fill size={15} style={{ color: sourceColor, flexShrink: 0 }} />
    }
    if (isJavaResourceRoot(node.path)) {
      return <ResourceFolderIcon color={resourceColor} />
    }
    if (isJavaPackagePath(node.path)) {
      return <PackageIcon color={folderColor} />
    }
    const FolderIcon = node.expanded ? RiFolderOpenFill : RiFolder3Fill
    return <FolderIcon size={15} style={{ color: folderColor, flexShrink: 0 }} />
  }

  const renderEditInput = (mode: 'create' | 'rename'): React.ReactNode => {
    const draftKind = editing?.mode === 'create' ? editing.kind : 'file'
    const placeholder =
      draftKind === 'directory'
        ? t('harness.fileExplorer.newFolderPlaceholder')
        : t('harness.fileExplorer.newFilePlaceholder')
    return (
      <input
        ref={editInputRef}
        className="rb-tree-input"
        data-explorer-input={mode}
        value={editing?.value ?? ''}
        placeholder={mode === 'create' ? placeholder : undefined}
        aria-label={mode === 'create' ? placeholder : t('harness.fileExplorer.rename')}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          const value = event.target.value
          setEditing((current) => {
            if (!current) return current
            if (current.mode === 'create') return { ...current, value }
            return { ...current, value }
          })
        }}
        onKeyDown={handleEditKeyDown}
        onBlur={handleEditBlur}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.stopPropagation()}
      />
    )
  }

  const renderDraftRow = (depth: number): React.ReactNode => {
    const kind = editing?.mode === 'create' ? editing.kind : 'file'
    return (
      <div
        key="__explorer_draft__"
        className="rb-file-explorer-row rb-file-explorer-row--editing"
        data-draft-row="1"
        role="treeitem"
        aria-level={depth + 1}
        style={{ paddingLeft: 6 + depth * 16 }}
        onClick={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        <span className="rb-tree-chevron" style={{ visibility: 'hidden' }}>
          <RiArrowRightSLine size={14} />
        </span>
        {kind === 'directory' ? (
          <RiFolder3Fill size={15} style={{ color: folderColor, flexShrink: 0 }} />
        ) : (
          <RiFileTextLine
            size={15}
            style={{ color: isDarkMode ? '#9aa0a6' : '#6e7781', flexShrink: 0 }}
          />
        )}
        {renderEditInput('create')}
      </div>
    )
  }

  const renderRow = (row: VisibleRow, index: number): React.ReactNode => {
    const { node, depth } = row
    const isSelected =
      selectedPath !== null && normalizePath(selectedPath) === normalizePath(node.path)
    const isRenaming =
      editing?.mode === 'rename' && normalizePath(editing.nodePath) === normalizePath(node.path)
    const pendingCount = !node.isDirectory ? (pendingByPath?.get(node.path) ?? 0) : 0
    const dirPending = node.isDirectory && pendingDirs.has(normalizePath(node.path))
    return (
      <div
        key={node.path}
        data-row-index={index}
        data-path={node.path}
        data-kind={node.isDirectory ? 'directory' : 'file'}
        role="treeitem"
        aria-level={depth + 1}
        aria-selected={isSelected}
        aria-expanded={node.isDirectory ? node.expanded : undefined}
        className={`rb-file-explorer-row${isSelected ? ' is-selected' : ''}${isRenaming ? ' is-editing' : ''}`}
        style={{ paddingLeft: 6 + depth * 16 }}
        title={isRenaming ? undefined : node.path}
        draggable={!isRenaming}
        onClick={() => {
          if (isRenaming) return
          setSelectedPath(node.path)
          scrollRef.current?.focus({ preventScroll: true })
          void toggleExpand(node)
        }}
        onDragStart={(e) => handleDragStart(e, node)}
        onContextMenu={(event) => {
          if (isRenaming) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          openRowMenu(event, node)
        }}
      >
        <span
          className={`rb-tree-chevron${node.expanded ? ' is-open' : ''}`}
          style={{ visibility: node.isDirectory ? 'visible' : 'hidden' }}
        >
          <RiArrowRightSLine size={14} />
        </span>
        {node.isDirectory
          ? renderDirectoryIcon(node)
          : (() => {
              // Icons are colored by file type (file names keep the body text color — no rainbow)
              const { Icon, color } = getFileIcon(node.path, isDarkMode)
              return <Icon size={15} style={{ color, flexShrink: 0 }} />
            })()}
        {isRenaming ? (
          renderEditInput('rename')
        ) : (
          <>
            <span className="rb-tree-label">{node.name}</span>
            <div className="flex-1" />
            {pendingCount > 0 && (
              <span
                className="rb-pending-count shrink-0 tabular-nums"
                style={{
                  fontSize: 10,
                  lineHeight: '14px',
                  padding: '0 4px',
                  borderRadius: 7,
                  color: isDarkMode ? '#9ecf8a' : '#2f6b4f',
                  background: isDarkMode ? 'rgba(120,190,140,0.16)' : 'rgba(70,150,100,0.14)'
                }}
              >
                {pendingCount}
              </span>
            )}
            {dirPending && (
              <span
                className="rb-pending-dot shrink-0"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: isDarkMode ? '#9ecf8a' : '#4a8f5b'
                }}
              />
            )}
          </>
        )}
      </div>
    )
  }

  /** Toolbar "new file/folder" target: selected folder, the selected file's parent, or root */
  const toolbarTargetDirectory = (): TreeNode | null => {
    if (!selectedPath) return null
    if (normalizePath(selectedPath) === normalizePath(workspacePath)) return null
    const node = findNode(selectedPath)
    if (!node) return null
    if (node.isDirectory) return node
    const parentPath = parentOf(node.path)
    if (normalizePath(parentPath) === normalizePath(workspacePath)) return null
    const parentNode = findNode(parentPath)
    return parentNode && parentNode.isDirectory ? parentNode : null
  }

  return (
    <div className="flex flex-col h-full overflow-hidden" style={{ background: colorBgContainer }}>
      {/* Toolbar: workspace folder name, review entry, create / collapse / refresh actions */}
      <div
        className="flex items-center gap-1.5 px-2 shrink-0"
        style={{
          height: 28,
          background: titleBarBg,
          borderBottom: `1px solid ${titleBarBorder}`
        }}
      >
        <RiFolder3Line size={13} style={{ color: colorTextTertiary, flexShrink: 0 }} />
        <span
          className="text-[11px] truncate min-w-0"
          style={{ color: colorTextTertiary }}
          title={workspacePath}
        >
          {workspaceName}
        </span>
        <div className="flex items-center gap-1 shrink-0 ml-auto">
          {/* Global pending-changes entry: confirm everything at once without opening the files
              (clears all badges; disk content is untouched).
              Label wording: **file count first, change count second** — the same file edited
              several times in one task produces several records, so reporting only the record
              count reads as "that many files were touched" (user feedback 2026-09-23).
              The button itself is shrink-0 + nowrap: on a narrow panel the title may be squeezed
              out, but the entry must not wrap or be clipped. */}
          {pendingTotal > 0 && onKeepAllPending && (
            <button
              className="flex items-center gap-1 px-1.5 h-5 rounded-md transition-opacity hover:opacity-80 shrink-0 whitespace-nowrap"
              onClick={onKeepAllPending}
              title={`${t('harness.fileExplorer.keepAllTip')}\n${t('harness.fileExplorer.pendingFilesTip')}`}
              style={{
                fontSize: 10.5,
                lineHeight: '16px',
                color: isDarkMode ? '#9ecf8a' : '#2f6b4f',
                background: isDarkMode ? 'rgba(120,190,140,0.16)' : 'rgba(70,150,100,0.14)'
              }}
            >
              <RiCheckLine size={11} style={{ flexShrink: 0 }} />
              {pendingFiles > 1
                ? t('harness.fileExplorer.pendingSummary', {
                    files: t('harness.fileExplorer.pendingFiles', { count: pendingFiles }),
                    changes: t('harness.fileExplorer.pendingReview', { count: pendingTotal })
                  })
                : t('harness.fileExplorer.pendingReview', { count: pendingTotal })}
            </button>
          )}
          <button
            type="button"
            className="rb-explorer-tool"
            data-explorer-action="new-file"
            onClick={() => void beginCreate('file', toolbarTargetDirectory())}
            title={t('harness.fileExplorer.newFile')}
            aria-label={t('harness.fileExplorer.newFile')}
            style={{ color: colorTextTertiary }}
          >
            <RiFileAddLine size={14} />
          </button>
          <button
            type="button"
            className="rb-explorer-tool"
            data-explorer-action="new-folder"
            onClick={() => void beginCreate('directory', toolbarTargetDirectory())}
            title={t('harness.fileExplorer.newFolder')}
            aria-label={t('harness.fileExplorer.newFolder')}
            style={{ color: colorTextTertiary }}
          >
            <RiFolderAddLine size={14} />
          </button>
          <button
            type="button"
            className="rb-explorer-tool"
            data-explorer-action="collapse-all"
            onClick={collapseAll}
            title={t('harness.fileExplorer.collapseAll')}
            aria-label={t('harness.fileExplorer.collapseAll')}
            style={{ color: colorTextTertiary }}
          >
            <RiCollapseDiagonalLine size={14} />
          </button>
          <button
            type="button"
            className="rb-explorer-tool"
            data-explorer-action="refresh"
            onClick={() => {
              cancelEditing()
              setMenu(null)
              loadRoot()
            }}
            title={t('harness.fileExplorer.refresh')}
            aria-label={t('harness.fileExplorer.refresh')}
            style={{ color: colorTextTertiary }}
          >
            <RiRefreshLine size={14} />
          </button>
        </div>
      </div>

      {/* Tree content */}
      <div
        ref={scrollRef}
        className={`rb-file-explorer flex-1 overflow-y-auto history-scrollbar${isDarkMode ? '' : ' is-light'}`}
        style={
          {
            '--rb-text': colorText,
            '--rb-muted': colorTextTertiary,
            '--rb-hover': isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.055)',
            paddingTop: 4,
            paddingBottom: 8,
            overflowX: 'hidden',
            outline: 'none'
          } as React.CSSProperties
        }
        role="tree"
        aria-label={t('harness.fileExplorer.tabTitle')}
        tabIndex={0}
        onKeyDown={handleTreeKeyDown}
        onContextMenu={openRootMenu}
      >
        {loading ? (
          <p className="text-xs text-center py-6" style={{ color: colorTextTertiary }}>
            {t('harness.fileExplorer.loading')}
          </p>
        ) : rootNodes.length === 0 && !draftPlacement ? (
          <p className="text-xs text-center py-6" style={{ color: colorTextTertiary }}>
            {t('harness.fileExplorer.empty')}
          </p>
        ) : (
          <>
            {visibleRows.map((row, index) => (
              <React.Fragment key={`${row.node.path}:${index}`}>
                {draftPlacement?.index === index ? renderDraftRow(draftPlacement.depth) : null}
                {renderRow(row, index)}
              </React.Fragment>
            ))}
            {draftPlacement && draftPlacement.index >= visibleRows.length
              ? renderDraftRow(draftPlacement.depth)
              : null}
          </>
        )}
      </div>
      {menu ? (
        <FileExplorerMenu
          x={menu.x}
          y={menu.y}
          items={buildMenuItems(menu.target)}
          ariaLabel={t('harness.fileExplorer.menuLabel')}
          onClose={closeMenu}
        />
      ) : null}
    </div>
  )
}

export default FileExplorer
