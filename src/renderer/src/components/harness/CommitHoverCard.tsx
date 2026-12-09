import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Popover, theme } from 'antd'
import { RiArrowDownSLine, RiFolderLine, RiGitCommitLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { harnessApi } from '../../api/harness'
import { getFileIcon } from '../../utils/harness/fileIcons'
import CommitGraph from './CommitGraph'
import {
  buildCommitFileTree,
  type GitCommitDetail,
  type GitCommitFileTreeNode,
  type GitCommitInfo,
  type GitGraphRow,
  type GitRefKind
} from '@shared/harness/git'

/**
 * A history row with a lazily loaded commit preview.
 *
 * Details are requested only when the popover first opens (file tree + full message), so the
 * history list itself never blocks on `git show` for all 40 commits. The card mirrors the IDE
 * reference: changed files in a compressed folder tree, then the full commit message.
 */

interface CommitRowProps {
  commit: GitCommitInfo
  graph: GitGraphRow
  unpushed: boolean
  first: boolean
  refKinds: Map<string, GitRefKind>
  timeLabel: string
  isHead: boolean
  isSelected: boolean
  workspacePath: string
  repoPath: string
  isDarkMode: boolean
  onSelect: () => void
}

const FileNode: React.FC<{
  node: GitCommitFileTreeNode
  depth: number
  isDarkMode: boolean
}> = ({ node, depth, isDarkMode }) => {
  const { t } = useTranslation()
  if (node.isDirectory) {
    return (
      <>
        <div className="gd-cfile-row" style={{ paddingLeft: 8 + depth * 12 }}>
          <RiArrowDownSLine className="gd-cfile-chev" size={11} />
          <RiFolderLine className="gd-cfile-icon is-folder" size={12} />
          <span className="gd-cfile-name">{node.name}</span>
          <span className="gd-cfile-count">{t('harness.startPage.git.files', { count: node.fileCount })}</span>
        </div>
        {node.children.map((child) => (
          <FileNode
            key={child.path}
            node={child}
            depth={depth + 1}
            isDarkMode={isDarkMode}
          />
        ))}
      </>
    )
  }

  const spec = getFileIcon(node.path, isDarkMode)
  const Icon = spec.Icon
  return (
    <div className="gd-cfile-row" style={{ paddingLeft: 8 + depth * 12 }}>
      <span className="gd-cfile-chev" />
      <Icon className="gd-cfile-icon" size={12} style={{ color: spec.color }} />
      <span className="gd-cfile-name">{node.name}</span>
      <span className="gd-cfile-stats">
        {node.additions > 0 ? <span className="gd-cfile-add">+{node.additions}</span> : null}
        {node.deletions > 0 ? <span className="gd-cfile-del">-{node.deletions}</span> : null}
      </span>
    </div>
  )
}

const CommitRow: React.FC<CommitRowProps> = ({
  commit,
  graph,
  unpushed,
  first,
  refKinds,
  timeLabel,
  isHead,
  isSelected,
  workspacePath,
  repoPath,
  isDarkMode,
  onSelect
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<GitCommitDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const requestSeq = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    const seq = ++requestSeq.current
    setLoading(true)
    setFailed(false)
    try {
      const response = await harnessApi.git.commitDetail(
        workspacePath,
        repoPath,
        commit.hash
      )
      if (seq !== requestSeq.current) return
      if (response.ok) setDetail(response.detail)
      else setFailed(true)
    } catch {
      if (seq === requestSeq.current) setFailed(true)
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [commit.hash, repoPath, workspacePath])

  useEffect(
    () => () => {
      requestSeq.current += 1
    },
    []
  )

  const handleOpenChange = useCallback(
    (next: boolean): void => {
      setOpen(next)
      if (next && !detail && !loading) void load()
    },
    [detail, load, loading]
  )

  const tree = useMemo(
    () => (detail ? buildCommitFileTree(detail.files) : []),
    [detail]
  )

  const cardVars = {
    '--gdc-bg': isDarkMode ? '#1c1c1c' : '#ffffff',
    '--gdc-border': isDarkMode ? '#343434' : '#e7e7e7',
    '--gdc-text': token.colorText,
    '--gdc-strong': token.colorTextHeading,
    '--gdc-dim': token.colorTextSecondary,
    '--gdc-faint': token.colorTextTertiary,
    '--gdc-divider': isDarkMode ? '#2c2c2c' : '#efefef',
    '--gdc-add': isDarkMode ? '#7fc79a' : '#2f7a45',
    '--gdc-del': isDarkMode ? '#e08a70' : '#b3452f',
    '--gdc-folder': isDarkMode ? '#c2c9d2' : '#6b7280',
    '--gd-border': isDarkMode ? '#343434' : '#e7e7e7',
    '--gd-accent': isDarkMode ? '#4d6bfe' : '#2f5fbf'
  } as React.CSSProperties

  return (
    <Popover
      open={open}
      onOpenChange={handleOpenChange}
      trigger={['hover', 'focus']}
      placement="top"
      arrow={false}
      mouseEnterDelay={0.35}
      mouseLeaveDelay={0.12}
      rootClassName="gd-commit-popover"
      styles={{
        root: { width: 344, maxWidth: 'calc(100vw - 24px)' },
        container: {
          padding: 0,
          background: 'transparent',
          boxShadow: 'none'
        }
      }}
      content={
        <div className="gd-commit-card" style={cardVars}>
          {loading ? (
            <div className="gd-commit-card-state">
              <span className="gd-spinner" />
              {t('harness.startPage.git.loadingCommit')}
            </div>
          ) : failed ? (
            <div className="gd-commit-card-state is-error">
              <RiGitCommitLine size={16} />
              {t('harness.startPage.git.commitDetailFailed')}
            </div>
          ) : detail ? (
            <>
              {detail.files.length > 0 ? (
                <div className="gd-commit-files">
                  {tree.map((node) => (
                    <FileNode
                      key={node.path}
                      node={node}
                      depth={0}
                      isDarkMode={isDarkMode}
                    />
                  ))}
                </div>
              ) : (
                <div className="gd-commit-files-empty">
                  {t('harness.startPage.git.noFileChanges')}
                </div>
              )}
              <div className="gd-commit-message">
                <div className="gd-commit-subject">{detail.subject}</div>
                {detail.body ? <div className="gd-commit-body">{detail.body}</div> : null}
              </div>
              {detail.filesTruncated ? (
                <div className="gd-commit-more">
                  {t('harness.startPage.git.filesTruncated', {
                    count: detail.files.length
                  })}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      }
    >
      <button
        type="button"
        data-commit-hash={commit.hash}
        className={[
          'gd-commit',
          isHead ? 'is-head' : '',
          isSelected ? 'is-selected' : '',
          unpushed ? 'is-unpushed' : ''
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={onSelect}
      >
        <span className="gd-graph">
          <CommitGraph row={graph} unpushed={unpushed} first={first} />
        </span>
        <span className="gd-author">
          {commit.author || t('harness.startPage.git.noAuthor')}
        </span>
        <span className="gd-msg-line">
          <span className="gd-msg">{commit.subject}</span>
          {commit.refs.slice(0, 2).map((ref) => (
            <span
              key={ref}
              className={`gd-ref-chip is-${refKinds.get(ref) ?? 'branch'}`}
              title={ref}
            >
              {ref}
            </span>
          ))}
        </span>
        <span className="gd-time">{timeLabel}</span>
      </button>
    </Popover>
  )
}

export default CommitRow
