import React from 'react'
import { useTranslation } from '@renderer/i18n'
import { getFileIcon } from '../../utils/harness/fileIcons'
import type { GitWorkingFile, GitWorkingTree } from '@shared/harness/git'

/**
 * Uncommitted changes pane (top of the Git detail).
 *
 * All three groups share one divider header: plain label, dashed rule, count on the right.
 * Group icons were explicitly rejected; file rows keep only the status letter and file-type icon.
 */

interface GitChangesPaneProps {
  workingTree: GitWorkingTree
  isDarkMode: boolean
}

const statusLetter = (file: GitWorkingFile): string => {
  switch (file.status) {
    case 'added':
      return 'A'
    case 'deleted':
      return 'D'
    case 'renamed':
      return 'R'
    case 'copied':
      return 'C'
    case 'conflicted':
      return 'U'
    case 'untracked':
      return 'A'
    default:
      return 'M'
  }
}

const statusClass = (file: GitWorkingFile): string => {
  switch (file.status) {
    case 'added':
    case 'untracked':
      return 'is-added'
    case 'deleted':
      return 'is-deleted'
    case 'renamed':
    case 'copied':
      return 'is-renamed'
    case 'conflicted':
      return 'is-conflicted'
    default:
      return 'is-modified'
  }
}

const splitPath = (path: string): { name: string; directory: string } => {
  const normalized = path.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  if (slash < 0) return { name: normalized, directory: '' }
  return { name: normalized.slice(slash + 1), directory: normalized.slice(0, slash) }
}

const GitChangesPane: React.FC<GitChangesPaneProps> = ({ workingTree, isDarkMode }) => {
  const { t } = useTranslation()
  const groups = [
    { key: 'staged', label: t('harness.startPage.git.staged'), files: workingTree.staged },
    {
      key: 'unstaged',
      label: t('harness.startPage.git.unstaged'),
      files: workingTree.unstaged
    },
    {
      key: 'untracked',
      label: t('harness.startPage.git.untracked'),
      files: workingTree.untracked
    }
  ]
  const count = groups.reduce((total, group) => total + group.files.length, 0)

  return (
    <section className="gd-changes-pane" data-gd-changes-pane="1">
      <div className="gd-changes-head">
        <span className="gd-changes-title">{t('harness.startPage.git.changesTitle')}</span>
        <span className="gd-changes-count">{count}</span>
        <span className="gd-changes-summary">
          <span className="gd-add">+{workingTree.additions}</span>
          <span className="gd-del">−{workingTree.deletions}</span>
        </span>
      </div>
      <div className="gd-changes-list">
        {workingTree.clean ? (
          <div className="gd-changes-empty">{t('harness.startPage.git.changesClean')}</div>
        ) : (
          groups.map((group) => {
            if (group.files.length === 0) return null
            return (
              <React.Fragment key={group.key}>
                <div
                  className={`gd-change-group is-${group.key}`}
                  data-gd-change-group={group.key}
                >
                  <span className="gd-change-label">{group.label}</span>
                  <span className="gd-change-dash" aria-hidden="true" />
                  <span className="gd-change-count">{group.files.length}</span>
                </div>
                {group.files.map((file) => {
                  const { name, directory } = splitPath(file.path)
                  const spec = getFileIcon(file.path, isDarkMode)
                  const Icon = spec.Icon
                  return (
                    <div
                      key={`${group.key}:${file.path}`}
                      className="gd-change-file"
                      data-gd-change-file={file.path}
                      title={file.path}
                    >
                      <span className={`gd-file-status ${statusClass(file)}`}>
                        {statusLetter(file)}
                      </span>
                      <Icon className="gd-change-file-icon" size={12} style={{ color: spec.color }} />
                      <span className="gd-change-file-name">{name}</span>
                      {directory ? (
                        <span className="gd-change-file-path">{directory}</span>
                      ) : null}
                      <span className="gd-change-file-stats">
                        {file.additions > 0 ? (
                          <span className="gd-add">+{file.additions}</span>
                        ) : null}
                        {file.deletions > 0 ? (
                          <span className="gd-del">−{file.deletions}</span>
                        ) : null}
                      </span>
                    </div>
                  )
                })}
              </React.Fragment>
            )
          })
        )}
      </div>
    </section>
  )
}

export default GitChangesPane
