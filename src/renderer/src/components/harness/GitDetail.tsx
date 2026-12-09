import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dropdown, theme, type MenuProps } from 'antd'
import dayjs from 'dayjs'
import {
  RiArrowDownLine,
  RiArrowDownSLine,
  RiArrowLeftLine,
  RiArrowUpLine,
  RiCloseLine,
  RiCloudLine,
  RiErrorWarningLine,
  RiFileCopyLine,
  RiFolderLine,
  RiFolderOpenLine,
  RiGitBranchLine,
  RiGitRepositoryLine,
  RiMoreFill,
  RiPriceTag3Line,
  RiRefreshLine,
  RiSearchLine,
  RiSortAsc,
  RiSortDesc,
  RiStarFill
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { useMessage } from '@renderer/hooks/useMessage'
import { harnessApi } from '../../api/harness'
import CommitRow from './CommitHoverCard'
import GitChangesPane from './GitChangesPane'
import {
  buildRefTree,
  clampSplitHeight,
  collectAncestorIds,
  collectExpandableIds,
  filterRefTree,
  flattenRefTree,
  groupTranslationKey,
  layoutCommitGraph,
  refToScope,
  type GitGraphRow,
  type GitReadErrorCode,
  type GitReadResult,
  type GitRefKind,
  type GitRepoSnapshot,
  type GitScopeRequest,
  type GitTreeRow
} from '@shared/harness/git'
import { HARNESS_TOP_BAR_HEIGHT } from '../../utils/harness/topBarLayout'
import './git-detail.css'

/**
 * Start page > Git detail.
 *
 * This is a local view of StartPage (not a new right-column panel kind): the home item list opens
 * it, the back arrow returns. Git data is read only when this view mounts / switches scope, and
 * the main process runs fixed read-only commands (see services/harness/git.ts).
 *
 * The detail has three stacked panes: uncommitted changes, refs and the topological history.
 * The history graph is a small multi-lane DAG, capped at three lanes; the changed-files card and
 * the working-tree commands remain read-only.
 */

interface GitDetailProps {
  workspacePath: string
  isDarkMode: boolean
  onBack: () => void
}

const MIN_CHANGES_HEIGHT = 100
const MIN_REFS_HEIGHT = 60
const MIN_HISTORY_HEIGHT = 120
const DEFAULT_CHANGES_HEIGHT = 196
const DEFAULT_REFS_HEIGHT = 170
const SPLIT_STEP = 16

const ERROR_COPY = {  'no-workspace': {
    title: 'harness.startPage.git.noWorkspace',
    hint: 'harness.startPage.git.noWorkspaceHint'
  },
  'not-a-repo': {
    title: 'harness.startPage.git.notRepo',
    hint: 'harness.startPage.git.notRepoHint'
  },
  'git-missing': {
    title: 'harness.startPage.git.gitMissing',
    hint: 'harness.startPage.git.gitMissingHint'
  },
  timeout: {
    title: 'harness.startPage.git.timeout',
    hint: 'harness.startPage.git.timeoutHint'
  },
  error: {
    title: 'harness.startPage.git.failed',
    hint: 'harness.startPage.git.failedHint'
  }
} as const satisfies Record<GitReadErrorCode, { title: string; hint: string }>

type CommitTime =
  | { kind: 'today' | 'yesterday'; clock: string; text?: undefined }
  | { kind: 'date'; clock?: undefined; text: string }

function relativeCommitTime(iso: string): CommitTime {
  const value = dayjs(iso)
  if (!value.isValid()) return { kind: 'date', text: '' }
  const now = dayjs()
  const clock = value.format('HH:mm')
  if (value.isSame(now, 'day')) return { kind: 'today', clock }
  if (value.isSame(now.subtract(1, 'day'), 'day')) return { kind: 'yesterday', clock }
  return {
    kind: 'date',
    text: value.year() === now.year() ? value.format('MM-DD HH:mm') : value.format('YYYY-MM-DD')
  }
}

const GitDetail: React.FC<GitDetailProps> = ({ workspacePath, isDarkMode, onBack }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const { viewMessage } = useMessage()

  const [snapshot, setSnapshot] = useState<GitRepoSnapshot | null>(null)
  const [result, setResult] = useState<GitReadResult | null>(null)
  const [repoPath, setRepoPath] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [scope, setScope] = useState<GitScopeRequest>({ kind: 'head' })
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [commitQuery, setCommitQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [sortDesc, setSortDesc] = useState(true)
  const [selectedHash, setSelectedHash] = useState<string | null>(null)
  const [changesHeight, setChangesHeight] = useState(DEFAULT_CHANGES_HEIGHT)
  const [refsHeight, setRefsHeight] = useState(DEFAULT_REFS_HEIGHT)

  const snapshotRef = useRef<GitRepoSnapshot | null>(null)
  const repoPathRef = useRef<string | null>(null)
  const loadSeq = useRef(0)
  const commitSearchRef = useRef<HTMLInputElement>(null)
  const treeRef = useRef<HTMLDivElement>(null)
  const changesRef = useRef<HTMLDivElement>(null)
  const refsRef = useRef<HTMLElement>(null)
  const historyRef = useRef<HTMLElement>(null)
  const histListRef = useRef<HTMLDivElement>(null)
  const splitDragRef = useRef<{
    kind: 'changes' | 'refs'
    startY: number
    startChanges: number
    startRefs: number
    startHistory: number
  } | null>(null)

  const load = useCallback(
    async (
      nextScope: GitScopeRequest,
      initial = false,
      nextRepoPath: string | null = repoPathRef.current
    ): Promise<void> => {
      const seq = ++loadSeq.current
      if (initial) setLoading(true)
      else setBusy(true)
      try {
        const response = await harnessApi.git.read(
          workspacePath,
          nextScope,
          nextRepoPath
        )
        if (seq !== loadSeq.current) return
        setResult(response)
        if (response.ok) {
          snapshotRef.current = response.snapshot
          repoPathRef.current = response.snapshot.repository.path
          setRepoPath(response.snapshot.repository.path)
          setSnapshot(response.snapshot)
          setSelectedHash(null)
        }
      } catch (error) {
        if (seq !== loadSeq.current) return
        setResult({ ok: false, code: 'error', detail: String(error) })
      } finally {
        if (seq === loadSeq.current) {
          setLoading(false)
          setBusy(false)
        }
      }
    },
    [workspacePath]
  )

  // A workspace switch always starts from the default repository/scope and drops local UI state.
  useEffect(() => {
    setSnapshot(null)
    snapshotRef.current = null
    repoPathRef.current = null
    setRepoPath(null)
    setResult(null)
    setScope({ kind: 'head' })
    setQuery('')
    setExpanded(new Set())
    setCommitQuery('')
    setSearchOpen(false)
    setSortDesc(true)
    setSelectedHash(null)
    setChangesHeight(DEFAULT_CHANGES_HEIGHT)
    setRefsHeight(DEFAULT_REFS_HEIGHT)
    void load({ kind: 'head' }, true, null)
  }, [load])

  useEffect(() => {
    if (searchOpen) commitSearchRef.current?.focus()
  }, [searchOpen])

  // Reveal the current branch and the selected scope after a load/refresh, without resetting
  // folders the user has already opened.
  useEffect(() => {
    if (!snapshot) return
    const tree = buildRefTree(snapshot.refs)
    const needed = new Set<string>(['group:local', 'group:remote'])
    const current = snapshot.currentBranch
    for (const id of collectAncestorIds(tree, (node) => Boolean(node.ref?.current))) {
      needed.add(id)
    }
    if (snapshot.scope.kind !== 'head') {
      const selectedKind = snapshot.scope.kind
      const selectedName = snapshot.scope.name
      for (const id of collectAncestorIds(
        tree,
        (node) => node.ref?.kind === selectedKind && node.ref.name === selectedName
      )) {
        needed.add(id)
      }
    }
    if (current) {
      // Show origin/<current> next to the local branch when that remote branch exists.
      for (const id of collectAncestorIds(
        tree,
        (node) => node.ref?.kind === 'remote' && node.ref.name.endsWith(`/${current}`)
      )) {
        needed.add(id)
      }
    }
    setExpanded((previous) => {
      const next = new Set(previous)
      for (const id of needed) next.add(id)
      return next
    })
  }, [snapshot])

  const tree = useMemo(() => buildRefTree(snapshot?.refs ?? []), [snapshot])
  const filtering = query.trim().length > 0
  const visibleTree = useMemo(
    () => (filtering ? filterRefTree(tree, query) : tree),
    [filtering, query, tree]
  )
  const visibleExpanded = useMemo(
    () => (filtering ? collectExpandableIds(visibleTree) : expanded),
    [expanded, filtering, visibleTree]
  )
  const rows = useMemo(
    () => flattenRefTree(visibleTree, visibleExpanded),
    [visibleExpanded, visibleTree]
  )

  const commits = snapshot?.commits ?? []
  const visibleCommits = useMemo(() => {
    const needle = commitQuery.trim().toLowerCase()
    const filtered = needle
      ? commits.filter((commit) => {
          return (
            commit.subject.toLowerCase().includes(needle) ||
            commit.author.toLowerCase().includes(needle) ||
            commit.shortHash.toLowerCase().includes(needle) ||
            commit.hash.toLowerCase().includes(needle)
          )
        })
      : commits
    return sortDesc ? filtered : [...filtered].reverse()
  }, [commitQuery, commits, sortDesc])

  const tipHash = commits[0]?.hash ?? null
  const unpushedSet = useMemo(
    () => new Set(snapshot?.unpushed ?? []),
    [snapshot?.unpushed]
  )
  const refKinds = useMemo(() => {
    const kinds = new Map<string, GitRefKind>()
    for (const ref of snapshot?.refs ?? []) kinds.set(ref.name, ref.kind)
    return kinds
  }, [snapshot?.refs])
  const graphRows = useMemo<GitGraphRow[]>(() => {
    if (visibleCommits.length === 0) return []
    if (sortDesc) return layoutCommitGraph(visibleCommits)
    // Reversed display: the lane model is parent-below, so keep a simple single lane.
    return visibleCommits.map((commit) => ({
      lane: 0,
      throughLanes: [],
      incomingLanes: [],
      edges: [],
      laneCount: 1,
      merge: commit.parents.length > 1
    }))
  }, [sortDesc, visibleCommits])
  const showUnpushedGroup = Boolean(
    snapshot &&
      snapshot.scope.kind === 'head' &&
      snapshot.upstream &&
      snapshot.ahead > 0 &&
      snapshot.unpushed.length > 0 &&
      sortDesc &&
      !commitQuery.trim()
  )
  const firstPushedIndex = useMemo(
    () => visibleCommits.findIndex((commit) => !unpushedSet.has(commit.hash)),
    [unpushedSet, visibleCommits]
  )
  const showPushBoundary =
    showUnpushedGroup &&
    firstPushedIndex > 0 &&
    firstPushedIndex < visibleCommits.length
  const refresh = useCallback((): void => {
    void load(scope, snapshotRef.current === null, repoPathRef.current)
  }, [load, scope])

  const chooseScope = useCallback(
    (next: GitScopeRequest): void => {
      setScope(next)
      void load(next, snapshotRef.current === null, repoPathRef.current)
    },
    [load]
  )

  /**
   * Switch to another repository discovered under the workspace. The search/scope state belongs to
   * the previous repository, so it is reset; the split preference is a panel-level preference and
   * is kept.
   */
  const selectRepo = useCallback(
    (nextPath: string): void => {
      if (nextPath === repoPathRef.current) return
      repoPathRef.current = nextPath
      setRepoPath(nextPath)
      setSnapshot(null)
      snapshotRef.current = null
      setResult(null)
      setScope({ kind: 'head' })
      setQuery('')
      setExpanded(new Set())
      setCommitQuery('')
      setSearchOpen(false)
      setSelectedHash(null)
      setLoading(true)
      void load({ kind: 'head' }, true, nextPath)
    },
    [load]
  )

  const toggleFolder = useCallback((id: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  /**
   * Two splitters between the three panes. The first drags the changes pane, the second the
   * branches pane; the history pane takes the remaining height. `clampSplitHeight` already keeps
   * both sides of a splitter above their minimums.
   */
  const currentLayout = useCallback((): {
    changes: number
    refs: number
    history: number
  } | null => {
    const changes = changesRef.current?.getBoundingClientRect().height
    const refs = refsRef.current?.getBoundingClientRect().height
    const history = historyRef.current?.getBoundingClientRect().height
    if (changes == null || refs == null || history == null) return null
    return { changes, refs, history }
  }, [])

  const beginSplitDrag = useCallback(
    (kind: 'changes' | 'refs', event: React.PointerEvent<HTMLDivElement>): void => {
      const current = currentLayout()
      if (!current) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      splitDragRef.current = {
        kind,
        startY: event.clientY,
        startChanges: current.changes,
        startRefs: current.refs,
        startHistory: current.history
      }
    },
    [currentLayout]
  )

  const moveSplitDrag = useCallback((event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = splitDragRef.current
    if (!drag) return
    const delta = event.clientY - drag.startY
    if (drag.kind === 'changes') {
      const next = clampSplitHeight(
        drag.startChanges + delta,
        drag.startChanges,
        drag.startRefs + drag.startHistory,
        MIN_CHANGES_HEIGHT,
        MIN_REFS_HEIGHT + MIN_HISTORY_HEIGHT
      )
      setChangesHeight(next)
    } else {
      const next = clampSplitHeight(
        drag.startRefs + delta,
        drag.startRefs,
        drag.startChanges + drag.startHistory,
        MIN_REFS_HEIGHT,
        MIN_CHANGES_HEIGHT + MIN_HISTORY_HEIGHT
      )
      setRefsHeight(next)
    }
  }, [])

  const endSplitDrag = useCallback((event: React.PointerEvent<HTMLDivElement>): void => {
    splitDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  const resizeSplitBy = useCallback(
    (kind: 'changes' | 'refs', delta: number): void => {
      const current = currentLayout()
      if (!current) return
      if (kind === 'changes') {
        setChangesHeight(
          clampSplitHeight(
            current.changes + delta,
            current.changes,
            current.refs + current.history,
            MIN_CHANGES_HEIGHT,
            MIN_REFS_HEIGHT + MIN_HISTORY_HEIGHT
          )
        )
      } else {
        setRefsHeight(
          clampSplitHeight(
            current.refs + delta,
            current.refs,
            current.changes + current.history,
            MIN_REFS_HEIGHT,
            MIN_CHANGES_HEIGHT + MIN_HISTORY_HEIGHT
          )
        )
      }
    },
    [currentLayout]
  )

  const splitter = (
    kind: 'changes' | 'refs',
    value: number,
    min: number,
    reset: () => void
  ): React.ReactNode => (
    <div
      className="gd-splitter"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('harness.startPage.git.resize')}
      aria-valuemin={min}
      aria-valuenow={Math.round(value)}
      title={t('harness.startPage.git.resize')}
      tabIndex={0}
      onPointerDown={(event) => beginSplitDrag(kind, event)}
      onPointerMove={moveSplitDrag}
      onPointerUp={endSplitDrag}
      onPointerCancel={endSplitDrag}
      onDoubleClick={reset}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          resizeSplitBy(kind, -SPLIT_STEP)
        } else if (event.key === 'ArrowDown') {
          event.preventDefault()
          resizeSplitBy(kind, SPLIT_STEP)
        } else if (event.key === 'Home') {
          event.preventDefault()
          resizeSplitBy(kind, -10000)
        } else if (event.key === 'End') {
          event.preventDefault()
          resizeSplitBy(kind, 10000)
        }
      }}
    >
      <span className="gd-splitter-line" />
    </div>
  )

  const copyText = useCallback(
    async (value: string | null | undefined): Promise<void> => {
      if (!value) return
      try {
        await navigator.clipboard.writeText(value)
        viewMessage('git-copy', 'success', t('harness.startPage.git.copied'))
      } catch {
        viewMessage('git-copy', 'error', t('harness.startPage.git.copyFailed'))
      }
    },
    [t, viewMessage]
  )

  const menuItems: MenuProps['items'] = [
    {
      key: 'copy-branch',
      icon: <RiFileCopyLine size={13} />,
      label: t('harness.startPage.git.copyBranch'),
      disabled: !snapshot?.currentBranch
    },
    {
      key: 'copy-root',
      icon: <RiFileCopyLine size={13} />,
      label: t('harness.startPage.git.copyRepo'),
      disabled: !snapshot?.root
    },
    { type: 'divider' },
    {
      key: 'refresh',
      icon: <RiRefreshLine size={13} />,
      label: t('harness.startPage.git.refresh')
    }
  ]

  const onMenuClick: MenuProps['onClick'] = ({ key }) => {
    if (key === 'refresh') {
      refresh()
    } else if (key === 'copy-branch') {
      void copyText(snapshot?.currentBranch ?? null)
    } else if (key === 'copy-root') {
      void copyText(snapshot?.root ?? null)
    }
  }

  const repositories = snapshot?.repositories ?? []
  const showRepositoryPicker = Boolean(snapshot) && repositories.length > 1
  const duplicateRepositoryName = snapshot
    ? repositories.filter((repository) => repository.name === snapshot.repository.name).length > 1
    : false
  const repositoryLabel = snapshot
    ? duplicateRepositoryName && snapshot.repository.relativePath !== '.'
      ? snapshot.repository.relativePath
      : snapshot.repository.name
    : ''
  const repositoryMenuItems: MenuProps['items'] = repositories.map((repository) => ({
    key: repository.path,
    icon: <RiGitRepositoryLine size={13} />,
    label: (
      <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
        <span style={{ fontSize: 12 }}>{repository.name}</span>
        <span
          style={{
            maxWidth: 280,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: 10,
            color: token.colorTextTertiary
          }}
        >
          {repository.relativePath === '.'
            ? t('harness.startPage.git.workspaceRoot')
            : repository.relativePath}
        </span>
      </span>
    )
  }))

  const header = (
    <header className="gd-head">
      <button
        type="button"
        className="gd-back"
        onClick={onBack}
        title={t('harness.startPage.git.back')}
        aria-label={t('harness.startPage.git.back')}
      >
        <RiArrowLeftLine size={14} />
      </button>
      <RiGitBranchLine className="gd-branch-ico" />
      <span className="gd-title">{t('harness.startPage.git.title')}</span>
      {showRepositoryPicker && snapshot ? (
        <Dropdown
          menu={{
            items: repositoryMenuItems,
            selectable: true,
            selectedKeys: [repoPath ?? snapshot.repository.path],
            onClick: ({ key }) => selectRepo(String(key))
          }}
          trigger={['click']}
        >
          <button
            type="button"
            className="gd-repo-trigger"
            data-gd-repo-picker="1"
            title={`${t('harness.startPage.git.switchRepository')} · ${snapshot.repository.path}`}
            aria-label={t('harness.startPage.git.switchRepository')}
            aria-haspopup="menu"
          >
            <RiGitRepositoryLine />
            <span className="gd-repo-name">{repositoryLabel}</span>
            <RiArrowDownSLine />
          </button>
        </Dropdown>
      ) : null}
      {snapshot && (snapshot.currentBranch || snapshot.detached) ? (
        <>
          <span className="gd-vsep" />
          <span className="gd-current">
            {snapshot.currentBranch ? <RiStarFill /> : null}
            <span className="gd-current-name">
              {snapshot.currentBranch ??
                `${t('harness.startPage.git.headDetached')}${
                  snapshot.headShort ? ` · ${snapshot.headShort}` : ''
                }`}
            </span>
          </span>
          <span className="gd-sync">
            <span
              className="is-ahead"
              title={t('harness.startPage.git.ahead', { count: snapshot.ahead })}
            >
              <RiArrowUpLine />
              {snapshot.ahead}
            </span>
            <span title={t('harness.startPage.git.behind', { count: snapshot.behind })}>
              <RiArrowDownLine />
              {snapshot.behind}
            </span>
          </span>
        </>
      ) : null}
      <span className="gd-actions">
        <button
          type="button"
          className="gd-icon-btn"
          onClick={refresh}
          disabled={loading}
          aria-label={t('harness.startPage.git.refresh')}
          title={t('harness.startPage.git.refresh')}
        >
          <RiRefreshLine className={busy ? 'gd-spin' : undefined} />
        </button>
        <Dropdown menu={{ items: menuItems, onClick: onMenuClick }} trigger={['click']}>
          <button
            type="button"
            className="gd-icon-btn"
            aria-label={t('harness.startPage.git.more')}
            title={t('harness.startPage.git.more')}
          >
            <RiMoreFill />
          </button>
        </Dropdown>
      </span>
    </header>
  )

  const vars = {
    '--gd-head-h': `${HARNESS_TOP_BAR_HEIGHT}px`,
    '--gd-bg': token.colorBgContainer,
    '--gd-head-bg': isDarkMode ? '#1a1a1a' : '#fafafa',
    '--gd-border': token.colorBorderSecondary,
    '--gd-text': token.colorText,
    '--gd-strong': token.colorTextHeading,
    '--gd-dim': token.colorTextSecondary,
    '--gd-faint': token.colorTextTertiary,
    '--gd-hover': isDarkMode ? '#202020' : '#f0f0f0',
    '--gd-accent': isDarkMode ? '#4d6bfe' : '#2f5fbf',
    '--gd-selected': isDarkMode ? '#3b66b2' : '#e6efff',
    '--gd-selected-text': isDarkMode ? '#ffffff' : '#17427c',
    '--gd-star': isDarkMode ? '#e8b339' : '#c28b00',
    '--gd-folder': isDarkMode ? '#c2c9d2' : '#6b7280',
    '--gd-tag': isDarkMode ? '#e3c27c' : '#a47514',
    '--gd-count': isDarkMode ? '#5aa7e8' : '#1677ff',
    '--gd-graph': isDarkMode ? '#c9a94f' : '#b0892f',
    '--gd-unpushed': isDarkMode ? '#5aa7e8' : '#1677ff',
    '--gd-add': isDarkMode ? '#7fc79a' : '#2f7a45',
    '--gd-del': isDarkMode ? '#e08a70' : '#b3452f',
    '--gd-staged': isDarkMode ? '#6fbf8f' : '#2f7a45',
    '--gd-unstaged': isDarkMode ? '#d7a45a' : '#9a5b12',
    '--gd-untracked-text': isDarkMode ? '#5aa7e8' : '#1677ff',
    '--gd-dash': isDarkMode ? '#3a3a3a' : '#d9d9d9',
    '--gd-branch': isDarkMode ? '#9aa4b0' : '#6b7280',
    '--gd-head-row': isDarkMode ? '#20252d' : '#f3f7ff',
    '--gd-author': isDarkMode ? '#c9ced7' : '#404040',
    '--gd-msg': isDarkMode ? '#b9c0cb' : '#4d4d4d',
    '--gd-time': isDarkMode ? '#7a828d' : '#8c8c8c',
    '--gd-input-bg': isDarkMode ? '#101010' : '#ffffff',
    '--gd-input-border': isDarkMode ? '#333333' : '#d9d9d9',
    '--gd-placeholder': isDarkMode ? '#6e7681' : '#a3a3a3',
    '--gd-chip-bg': isDarkMode ? '#242b35' : '#f2f6fc',
    '--gd-chip-border': isDarkMode ? '#333d4a' : '#dce6f5',
    '--gd-chip-text': isDarkMode ? '#a9c0da' : '#315f9e',
    '--gd-toolbar-bg': isDarkMode ? '#191919' : '#f7f7f7',
    '--gd-toolbar-border': isDarkMode ? '#262626' : '#ededed',
    '--gd-scroll': isDarkMode ? 'rgba(255,255,255,.22)' : 'rgba(0,0,0,.2)',
    '--gd-scroll-hover': isDarkMode ? 'rgba(255,255,255,.4)' : 'rgba(0,0,0,.35)',
    '--gd-ahead': '#74b98b',
    '--gd-error': token.colorError,
    '--gd-error-bg': token.colorErrorBg
  } as React.CSSProperties

  const renderRow = (row: GitTreeRow): React.ReactNode => {
    const node = row.node
    const isFolder = node.kind === 'group' || node.kind === 'folder'
    const ref = node.ref
    const groupKey = groupTranslationKey(node)
    const label = groupKey ? String(t(groupKey)) : node.label
    const isSelected = ref
      ? snapshot?.scope.kind === 'head'
        ? ref.current
        : snapshot?.scope.kind === ref.kind && snapshot.scope.name === ref.name
      : false
    const isCurrent = ref?.current ?? false
    const icon = isFolder ? (
      row.expanded ? (
        <RiFolderOpenLine />
      ) : (
        <RiFolderLine />
      )
    ) : node.kind === 'tag' ? (
      <RiPriceTag3Line />
    ) : isCurrent ? (
      <RiStarFill />
    ) : (
      <RiGitBranchLine />
    )
    const count =
      ref && ref.ahead > 0 ? (
        <span className="gd-count" title={t('harness.startPage.git.ahead', { count: ref.ahead })}>
          {ref.ahead}
        </span>
      ) : ref && ref.behind > 0 ? (
        <span className="gd-count" title={t('harness.startPage.git.behind', { count: ref.behind })}>
          ↓{ref.behind}
        </span>
      ) : null

    return (
      <button
        key={node.id}
        type="button"
        role="treeitem"
        aria-level={row.depth + 1}
        aria-expanded={isFolder ? row.expanded : undefined}
        aria-selected={isSelected}
        title={ref?.fullName ?? label}
        className={[
          'gd-row',
          isSelected ? 'is-selected' : '',
          isCurrent ? 'is-current' : ''
        ]
          .filter(Boolean)
          .join(' ')}
        style={{ paddingLeft: 8 + row.depth * 15 }}
        onClick={() => {
          if (isFolder) toggleFolder(node.id)
          else if (ref) chooseScope(refToScope(ref))
        }}
        onKeyDown={(event) => {
          if (!isFolder) return
          if (event.key === 'ArrowRight' && !row.expanded) {
            event.preventDefault()
            toggleFolder(node.id)
          } else if (event.key === 'ArrowLeft' && row.expanded) {
            event.preventDefault()
            toggleFolder(node.id)
          }
        }}
      >
        <span className="gd-chev">
          {isFolder ? row.expanded ? <ChevronDown /> : <ChevronRight /> : null}
        </span>
        <span className="gd-row-ico">{icon}</span>
        <span className="gd-label">{label}</span>
        {count}
      </button>
    )
  }

  const error = result && !result.ok ? result : null
  const errorCopy = error ? ERROR_COPY[error.code] : null

  const body = (() => {
    if (loading && !snapshot) {
      return (
        <div className="gd-loading">
          <span className="gd-spinner" />
          {t('harness.startPage.git.loading')}
        </div>
      )
    }
    if (!snapshot) {
      return (
        <div className="gd-state">
          <RiErrorWarningLine className="gd-state-icon" />
          <div className="gd-state-title">
            {errorCopy ? t(errorCopy.title) : t('harness.startPage.git.failed')}
          </div>
          <div className="gd-state-hint">
            {errorCopy ? t(errorCopy.hint) : t('harness.startPage.git.failedHint')}
          </div>
          <button type="button" className="gd-retry" onClick={refresh}>
            {t('harness.startPage.git.retry')}
          </button>
        </div>
      )
    }
    return (
      <div className="gd-body">
        <div
          ref={changesRef}
          className="gd-changes-slot"
          style={{ height: changesHeight }}
        >
          <GitChangesPane workingTree={snapshot.workingTree} isDarkMode={isDarkMode} />
        </div>
        {splitter('changes', changesHeight, MIN_CHANGES_HEIGHT, () =>
          setChangesHeight(DEFAULT_CHANGES_HEIGHT)
        )}
        <section
          ref={refsRef}
          className="gd-refs-pane"
          style={{ height: refsHeight }}
          aria-label={t('harness.startPage.git.branchesTitle')}
        >
          <div className="gd-refs-head">
            <span className="gd-refs-title">
              <RiGitBranchLine />
              <span>{t('harness.startPage.git.branchesTitle')}</span>
              <span className="gd-refs-count">{snapshot.refs.length}</span>
            </span>
            <label className="gd-ref-search">
              <RiSearchLine />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('harness.startPage.git.searchPlaceholder')}
                aria-label={t('harness.startPage.git.searchPlaceholder')}
              />
            </label>
          </div>
          <div
            ref={treeRef}
            className="gd-tree-wrap"
            role="tree"
            aria-label={t('harness.startPage.git.branchesTitle')}
          >
            {rows.length > 0 ? (
              rows.map(renderRow)
            ) : (
              <div className="gd-no-refs">{t('harness.startPage.git.noRefs')}</div>
            )}
          </div>
        </section>
        {splitter('refs', refsHeight, MIN_REFS_HEIGHT, () =>
          setRefsHeight(DEFAULT_REFS_HEIGHT)
        )}
        <section className="gd-history-pane" ref={historyRef}>
          <div className="gd-hist-head">
            {searchOpen ? (
              <input
                ref={commitSearchRef}
                className="gd-commit-search"
                value={commitQuery}
                onChange={(event) => setCommitQuery(event.target.value)}
                placeholder={t('harness.startPage.git.searchCommits')}
                aria-label={t('harness.startPage.git.searchCommits')}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.stopPropagation()
                    setSearchOpen(false)
                    setCommitQuery('')
                  }
                }}
              />
            ) : (
              <span className="gd-hist-label">
                <span className="gd-hist-title">{t('harness.startPage.git.history')}</span>
                <span className="gd-hist-count">
                  {t('harness.startPage.git.commitCount', { count: commits.length })}
                </span>
              </span>
            )}
            <span className="gd-scope" title={snapshot.scope.fullName ?? snapshot.scope.label}>
              {snapshot.scope.kind === 'tag' ? <RiPriceTag3Line /> : <RiGitBranchLine />}
              <span className="gd-scope-label">{snapshot.scope.label}</span>
              {snapshot.scope.kind !== 'head' ? (
                <button
                  type="button"
                  className="gd-scope-clear"
                  title={t('harness.startPage.git.clearScope')}
                  aria-label={t('harness.startPage.git.clearScope')}
                  onClick={() => chooseScope({ kind: 'head' })}
                >
                  <RiCloseLine />
                </button>
              ) : null}
            </span>
            <span className="gd-hist-tools">
              <button
                type="button"
                className="gd-icon-btn"
                aria-label={t('harness.startPage.git.searchCommits')}
                title={t('harness.startPage.git.searchCommits')}
                onClick={() => {
                  setSearchOpen((open) => {
                    if (open) setCommitQuery('')
                    return !open
                  })
                }}
              >
                <RiSearchLine />
              </button>
              <button
                type="button"
                className="gd-icon-btn"
                aria-label={
                  sortDesc
                    ? t('harness.startPage.git.sortNewest')
                    : t('harness.startPage.git.sortOldest')
                }
                title={
                  sortDesc
                    ? t('harness.startPage.git.sortNewest')
                    : t('harness.startPage.git.sortOldest')
                }
                onClick={() => setSortDesc((desc) => !desc)}
              >
                {sortDesc ? <RiSortDesc /> : <RiSortAsc />}
              </button>
            </span>
          </div>
          <div className="gd-hist-list" ref={histListRef}>
            {showUnpushedGroup ? (
              <div className="gd-push-head">
                <span className="gd-push-count">
                  <RiArrowUpLine size={10} />
                  {t('harness.startPage.git.unpushed', { count: snapshot.ahead })}
                </span>
                <span className="gd-push-upstream">
                  {t('harness.startPage.git.aheadOf', {
                    upstream: snapshot.upstream ?? 'origin/main'
                  })}
                </span>
              </div>
            ) : null}
            {visibleCommits.length > 0 ? (
              visibleCommits.map((commit, index) => {
                const time = relativeCommitTime(commit.date)
                const timeLabel =
                  time.kind === 'today'
                    ? String(
                        t('harness.startPage.git.relativeToday', { time: time.clock })
                      )
                    : time.kind === 'yesterday'
                      ? String(
                          t('harness.startPage.git.relativeYesterday', { time: time.clock })
                        )
                      : time.text ?? ''
                const graph = graphRows[index] ?? {
                  lane: 0,
                  throughLanes: [],
                  incomingLanes: [],
                  edges: [],
                  laneCount: 1,
                  merge: commit.parents.length > 1
                }
                return (
                  <React.Fragment key={commit.hash}>
                    {showPushBoundary && index === firstPushedIndex ? (
                      <div className="gd-push-boundary">
                        <RiCloudLine size={11} />
                        <span>{snapshot.upstream ?? 'origin/main'}</span>
                        <span className="gd-push-boundary-dash" aria-hidden="true" />
                        <span>{t('harness.startPage.git.pushed')}</span>
                      </div>
                    ) : null}
                    <CommitRow
                      commit={commit}
                      graph={graph}
                      unpushed={unpushedSet.has(commit.hash)}
                      first={index === 0}
                      refKinds={refKinds}
                      timeLabel={timeLabel}
                      isHead={commit.hash === tipHash}
                      isSelected={selectedHash === commit.hash}
                      workspacePath={workspacePath}
                      repoPath={repoPath ?? snapshot.repository.path}
                      isDarkMode={isDarkMode}
                      onSelect={() => setSelectedHash(commit.hash)}
                    />
                  </React.Fragment>
                )
              })
            ) : (
              <div className="gd-no-commits">
                {commitQuery.trim()
                  ? t('harness.startPage.git.noCommits')
                  : snapshot.empty
                    ? t('harness.startPage.git.emptyRepoHint')
                    : t('harness.startPage.git.emptyHistory')}
              </div>
            )}
          </div>
        </section>
      </div>
    )
  })()


  return (
    <div
      className="gd-root"
      data-gd-theme={isDarkMode ? 'dark' : 'light'}
      style={vars}
    >
      {header}
      {error && snapshot ? (
        <div className="gd-banner">
          <RiErrorWarningLine size={12} />
          {errorCopy ? t(errorCopy.title) : t('harness.startPage.git.failed')}
          <button type="button" onClick={refresh}>
            {t('harness.startPage.git.retry')}
          </button>
        </div>
      ) : null}
      {body}
    </div>
  )
}

const ChevronDown: React.FC = () => (
  <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
    <path
      d="m4.2 6.1 3.8 3.8 3.8-3.8"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const ChevronRight: React.FC = () => (
  <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
    <path
      d="m6.1 4.2 3.8 3.8-3.8 3.8"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

export default GitDetail
