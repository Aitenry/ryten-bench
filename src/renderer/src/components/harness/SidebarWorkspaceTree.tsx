/**
 * Workspace grouping list of the harness sidebar (work mode), plus the conversation list that
 * workspace rows and plugin rows share.
 *
 * Extracted from `HarnessSidebar` (god-component extraction #6). Only presentation moved: the
 * sidebar keeps the conversation store (`workspaceTopics` / reveal counts / paging), the search
 * filtering, the expanded and active selection state, and every mutating callback (toggle, new
 * session, rename, reveal in folder, delete, show more). What this module owns is the tree itself:
 * the sticky workspace headers, their hover actions, the loading / empty states under an expanded
 * workspace, the conversation rows — supplied by the sidebar through `renderTopicRow`, so the row
 * wiring and its handlers stay there — and the "show N more rows" button.
 *
 * `SidebarWorkspaceTopicList` is shared with the plugin rows of plugin mode (a plugin session
 * lives under a "plugin workspace"), so both places render the same skeleton / empty / paging row
 * and cannot drift apart.
 *
 * i18n keys, class names and the `data-workspace-*` / `data-harness-topic-more` hooks are exactly
 * the ones from the inline JSX, so translations and the E2E harness keep working.
 */
import React, { useState } from 'react'
import { Dropdown } from '@renderer/ui'
import { SkeletonListRows } from '@renderer/components/system/Skeleton'
import {
  RiAddLine,
  RiDeleteBin6Line,
  RiEditLine,
  RiFolder2Line,
  RiFolderOpenLine,
  RiMoreLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type { HarnessTopicRow, WorkspaceRow } from '../../../../shared/harness/types'

/** antd theme colors the tree reads (passed by the sidebar, so this module never touches the theme itself) */
export interface SidebarWorkspaceTreeColors {
  /** Sidebar surface the sticky headers are layered on / collapsed header background */
  bgContainer: string
  /** Workspace name */
  text: string
  /** Expanded folder icon, hover action icons, "show N more" label */
  textSecondary: string
  /** Collapsed folder icon, empty state */
  textTertiary: string
  /** Expanded header fill (layered over bgContainer) */
  fillTertiary: string
  /** Hovered (collapsed) header fill (layered over bgContainer) */
  fillQuaternary: string
  /** Header action button hover background */
  fillSecondary: string
  /** Expanded header hairline and the "show N more" hover background */
  fillAlter: string
}

/** One workspace's conversation list, already filtered / sorted / paged by the sidebar */
export interface SidebarWorkspaceTopicListModel {
  /** Conversation rows currently revealed */
  rows: HarnessTopicRow[]
  /** Every non-archived conversation of the workspace (the "show N more" label states the rest) */
  total: number
  /** First fetch of this list is in flight and nothing is cached yet: show the skeleton */
  loading: boolean
  /** "show N more" request in flight */
  moreLoading: boolean
  /** Local title filter active: render every match and no "show N more" row */
  filtering: boolean
}

/** One row of the workspace grouping list */
export interface SidebarWorkspaceGroup {
  workspace: WorkspaceRow
  expanded: boolean
  active: boolean
  /** Any conversation under this workspace is generating: deleting the workspace is blocked */
  hasRunningTopic: boolean
  /** Conversation list of this workspace (already sliced by the sidebar) */
  topics: SidebarWorkspaceTopicListModel
}

interface SidebarWorkspaceTopicListProps {
  /** Workspace whose conversations are listed (plugin rows pass their plugin workspace id) */
  workspaceId: number
  model: SidebarWorkspaceTopicListModel
  colors: SidebarWorkspaceTreeColors
  /** Renders one conversation row; supplied by the sidebar, where the row handlers live */
  renderTopicRow: (workspaceId: number, topic: HarnessTopicRow) => React.ReactNode
  onShowMoreTopics: (workspaceId: number) => void | Promise<void>
}

/**
 * The conversation list under an expanded workspace.
 *
 * Workspace rows and plugin rows share it (plugin conversations attach under their "plugin
 * workspace"): loading skeleton / empty state / conversation rows / scroll pagination landing all
 * behave the same, so the two places do not diverge over time.
 *
 * The empty state, like loading, is centered in the whole column: no extra left indent, otherwise
 * text-center only centers inside "what is left after the indent" and looks shifted right overall.
 */
const SidebarWorkspaceTopicList: React.FC<SidebarWorkspaceTopicListProps> = ({
  workspaceId,
  model,
  colors,
  renderTopicRow,
  onShowMoreTopics
}) => {
  const { t } = useTranslation()
  const { textSecondary, textTertiary, fillAlter } = colors
  const { rows, total, loading, moreLoading, filtering } = model
  // The sidebar already sliced the list; the backend total is the only source for "how many are left"
  const remaining = Math.max(0, total - rows.length)
  return (
    <div className="pb-1">
      {loading && rows.length === 0 ? (
        <div className="py-1">
          <SkeletonListRows rows={5} variant="stacked" />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-center py-3" style={{ fontSize: 12, color: textTertiary }}>
          {filtering ? t('harness.sidebar.noMatchTopic') : t('harness.sidebar.emptyTopics')}
        </p>
      ) : (
        <>
          {rows.map((topic) => renderTopicRow(workspaceId, topic))}
          {/* One click reveals five more conversations (no scroll-triggered loading) */}
          {!filtering && remaining > 0 && (
            <button
              type="button"
              onClick={() => void onShowMoreTopics(workspaceId)}
              disabled={moreLoading}
              data-harness-topic-more="1"
              data-more-count={remaining}
              className="flex items-center justify-center gap-1.5 mx-2 mt-0.5 mb-1 rounded-md transition-colors"
              style={{
                width: 'calc(100% - 16px)',
                height: 30,
                fontSize: 12,
                color: textSecondary,
                background: 'transparent',
                opacity: moreLoading ? 0.65 : 1
              }}
              onMouseEnter={(e) => {
                if (!moreLoading) e.currentTarget.style.background = fillAlter
              }}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              {moreLoading
                ? t('harness.sidebar.showMoreTopicsLoading')
                : t('harness.sidebar.showMoreTopics', { count: remaining })}
            </button>
          )}
        </>
      )}
    </div>
  )
}

interface SidebarWorkspaceTreeProps {
  /** One row per (already title-filtered) user workspace, in display order */
  groups: SidebarWorkspaceGroup[]
  /** A title filter is active: the empty state says "no matching result" instead of "no workspace" */
  queryActive: boolean
  /** Platform-specific "show in folder" label (Finder / Explorer / File manager), already translated */
  revealLabel: string
  colors: SidebarWorkspaceTreeColors
  renderTopicRow: (workspaceId: number, topic: HarnessTopicRow) => React.ReactNode
  onToggleWorkspace: (workspaceId: number) => void
  onCreateSession: (workspace: WorkspaceRow) => void | Promise<void>
  onRenameWorkspace: (workspace: WorkspaceRow) => void
  onRevealWorkspace: (workspace: WorkspaceRow) => void | Promise<void>
  onDeleteWorkspace: (workspace: WorkspaceRow) => void
  onShowMoreTopics: (workspaceId: number) => void | Promise<void>
}

/**
 * Work mode's grouping list: every user workspace is an accordion section whose header stays
 * pinned while its own conversations scroll.
 *
 * The hovered header only drives the visibility of its "…" / "+" actions, so that state is local
 * to this subtree: hovering a workspace no longer re-renders the whole sidebar.
 */
const SidebarWorkspaceTree: React.FC<SidebarWorkspaceTreeProps> = ({
  groups,
  queryActive,
  revealLabel,
  colors,
  renderTopicRow,
  onToggleWorkspace,
  onCreateSession,
  onRenameWorkspace,
  onRevealWorkspace,
  onDeleteWorkspace,
  onShowMoreTopics
}) => {
  const { t } = useTranslation()
  const {
    bgContainer,
    text,
    textSecondary,
    textTertiary,
    fillTertiary,
    fillQuaternary,
    fillSecondary,
    fillAlter
  } = colors
  const [hoveredWorkspaceId, setHoveredWorkspaceId] = useState<number | null>(null)

  /** Workspace header row + its conversations below */
  const renderGroup = (group: SidebarWorkspaceGroup): React.ReactNode => {
    const { workspace: ws, expanded, active, hasRunningTopic, topics } = group
    const hovered = hoveredWorkspaceId === ws.id
    const showControls = hovered || active

    return (
      <div key={ws.id} className="mb-0.5">
        <div
          onClick={() => onToggleWorkspace(ws.id)}
          data-workspace-id={ws.id}
          data-workspace-expanded={expanded ? '1' : '0'}
          className="flex items-center gap-2 mx-2 rounded-md cursor-pointer transition-colors"
          style={{
            padding: '0 6px',
            height: 32,
            /* Every workspace header pins to the top while its own section scrolls; the next header
               pushes the previous one away. That is what keeps "which workspace am I looking at"
               visible when several workspaces are expanded in one tree. The background must be
               opaque (a fill layered over the sidebar surface), otherwise rows scroll through it. */
            position: 'sticky',
            top: 0,
            zIndex: 2,
            background: expanded
              ? `linear-gradient(${fillTertiary}, ${fillTertiary}), ${bgContainer}`
              : bgContainer,
            boxShadow: expanded ? `0 1px 0 ${fillAlter}` : undefined
          }}
          onMouseEnter={(e) => {
            setHoveredWorkspaceId(ws.id)
            if (!expanded) {
              e.currentTarget.style.background = `linear-gradient(${fillQuaternary}, ${fillQuaternary}), ${bgContainer}`
            }
          }}
          onMouseLeave={(e) => {
            setHoveredWorkspaceId(null)
            if (!expanded) e.currentTarget.style.background = bgContainer
          }}
        >
          <span
            className="flex items-center justify-center shrink-0"
            style={{ width: 16, color: expanded ? textSecondary : textTertiary }}
          >
            {expanded ? <RiFolderOpenLine size={15} /> : <RiFolder2Line size={15} />}
          </span>
          <span
            className="flex-1 min-w-0 truncate"
            style={{ fontSize: 13, color: text, fontWeight: 500 }}
          >
            {ws.name}
          </span>

          {/* Shown on hover/active: rename / show in folder / delete menu + new conversation */}
          <span className="flex items-center gap-0.5 shrink-0">
            <Dropdown
              menu={{
                items: [
                  {
                    key: 'rename',
                    label: t('common.action.rename'),
                    icon: <RiEditLine size={14} />,
                    // Same as the conversation row: menu clicks must not bubble to the workspace row's onClick (that would collapse/expand it as a side effect)
                    onClick: ({ domEvent }) => {
                      domEvent.stopPropagation()
                      onRenameWorkspace(ws)
                    }
                  },
                  {
                    key: 'reveal',
                    label: revealLabel,
                    icon: <RiFolderOpenLine size={14} />,
                    onClick: ({ domEvent }) => {
                      domEvent.stopPropagation()
                      void onRevealWorkspace(ws)
                    }
                  },
                  {
                    key: 'delete',
                    // Forbid deleting while a conversation under this workspace is generating (to avoid deleting in-progress conversations along with it)
                    label: hasRunningTopic
                      ? t('harness.sidebar.workspaceHasRunning')
                      : t('harness.sidebar.workspaceDelete'),
                    danger: true as const,
                    disabled: hasRunningTopic,
                    icon: <RiDeleteBin6Line size={14} />,
                    onClick: ({ domEvent }) => {
                      domEvent.stopPropagation()
                      if (hasRunningTopic) return
                      onDeleteWorkspace(ws)
                    }
                  }
                ]
              }}
              trigger={['click']}
              placement="bottomRight"
            >
              <button
                onClick={(e) => e.stopPropagation()}
                title={
                  hasRunningTopic
                    ? t('harness.sidebar.workspaceHasRunning')
                    : t('harness.sidebar.workspaceActions')
                }
                className="flex items-center justify-center rounded transition-opacity"
                style={{
                  width: 22,
                  height: 22,
                  color: textSecondary,
                  background: 'transparent',
                  opacity: showControls ? 1 : 0,
                  pointerEvents: showControls ? 'auto' : 'none'
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = fillSecondary)}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <RiMoreLine size={15} />
              </button>
            </Dropdown>
            <button
              onClick={(e) => {
                e.stopPropagation()
                void onCreateSession(ws)
              }}
              title={t('harness.sidebar.newSession')}
              className="flex items-center justify-center rounded transition-opacity"
              style={{
                width: 22,
                height: 22,
                color: textSecondary,
                background: 'transparent',
                opacity: showControls ? 1 : 0,
                pointerEvents: showControls ? 'auto' : 'none'
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = fillSecondary)}
              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
            >
              <RiAddLine size={16} />
            </button>
          </span>
        </div>

        {expanded && (
          <SidebarWorkspaceTopicList
            workspaceId={ws.id}
            model={topics}
            colors={colors}
            renderTopicRow={renderTopicRow}
            onShowMoreTopics={onShowMoreTopics}
          />
        )}
      </div>
    )
  }

  if (groups.length === 0) {
    return (
      <p className="text-xs text-center py-8" style={{ color: textTertiary }}>
        {queryActive ? t('harness.sidebar.noMatchResult') : t('harness.sidebar.noWorkspace')}
      </p>
    )
  }

  return <>{groups.map((group) => renderGroup(group))}</>
}

export { SidebarWorkspaceTopicList }
export default SidebarWorkspaceTree
