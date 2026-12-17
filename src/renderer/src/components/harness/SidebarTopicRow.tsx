/**
 * Conversation rows of the harness sidebar, plus the "…" context menu they share.
 *
 * Extracted from `HarnessSidebar` (god-component split #5). Only the presentation moved: the
 * conversation store (`workspaceTopics` / `chatWorkspaceTopics` / the archived list), the
 * run-status sets, routing / mode switching and every mutating handler stay in the sidebar and
 * arrive as props. What a row owns lives here: the selected/hover styling fed by antd's theme
 * tokens, the 16px run indicator slot, the pinned marker, the relative time text (already
 * formatted by the sidebar, which also uses it in search results) and the menu structure —
 * labels, icons, shortcut hints and blocked states.
 *
 * Two variants: `SidebarTopicRow` is a conversation under a workspace (also the flat "chat" mode
 * list) and `SidebarArchivedTopicRow` is a row of the cross-workspace "Archived" group. They
 * share the same menu, so rename / fork / open-in-app / unarchive / delete behave identically in
 * both places.
 *
 * i18n keys, class names and the `data-topic-*` / `data-archived-topic-id` hooks are exactly the
 * ones from the inline JSX, so translations and the test harness keep working.
 */
import React from 'react'
import { Dropdown } from '@renderer/ui'
import {
  RiArchiveLine,
  RiCodeLine,
  RiDeleteBin6Line,
  RiEditLine,
  RiExternalLinkLine,
  RiFolderOpenLine,
  RiGitBranchLine,
  RiInboxUnarchiveLine,
  RiMoreLine,
  RiPushpinFill,
  RiPushpinLine
} from '@remixicon/react'
import ChaseDots from './ChaseDots'
import TopicStatusDot from './TopicStatusDot'
import { useTranslation } from '@renderer/i18n'
import { formatShortcut } from '@renderer/utils/platform'
import type { MenuProps } from '@renderer/ui'
import type { TFunction } from 'i18next'
import type { HarnessTopicRow } from '../../../../shared/harness/types'
import type { TopicRunStatus } from '../../hooks/harness/useTopicRunStatus'

/** Candidate app for "open in app" (the file explorer is always included; the rest are probed from local installs) */
export interface OpenInAppTarget {
  id: string
  label: string
  icon?: string
}

/** antd theme colors a conversation row reads (passed by the sidebar, so this module never touches the theme itself) */
export interface SidebarTopicRowColors {
  /** Title of the selected row / normal text */
  text: string
  /** Title of an unselected row */
  textSecondary: string
  /** Relative time, pin marker, archived icon, glyph color of the row-end button */
  textTertiary: string
  /** Background of the selected row */
  fill: string
  /** Background of a hovered (not selected) row */
  fillQuaternary: string
  /** Background of a row-end button while hovered */
  fillSecondary: string
  /** Breathing dot for "waiting for user confirmation" */
  warning: string
  /** Breathing dot for "just completed, not opened yet" */
  success: string
}

/** Handlers the row's context menu dispatches; supplied by the sidebar, where the business logic lives */
interface TopicMenuActions {
  onTogglePin: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onRename: (topic: HarnessTopicRow) => void
  onFork: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onOpenInApp: (workspaceId: number, appId: string) => void | Promise<void>
  onToggleArchive: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onDelete: (workspaceId: number, topic: HarnessTopicRow, running: boolean) => void | Promise<void>
}

interface BuildTopicMenuItemsArgs {
  workspaceId: number
  topic: HarnessTopicRow
  /** The conversation is generating right now: archive / delete are blocked */
  running: boolean
  /** Translation function (row components pass the one from useTranslation) */
  t: TFunction
  /** macOS shows ⌘/⌥ in the shortcut hints, Windows/Linux Ctrl/Alt */
  isMacPlatform: boolean
  /** Apps offered by the "open in" submenu */
  openInApps: OpenInAppTarget[]
  actions: TopicMenuActions
}

/**
 * The conversation row's "…" menu (order matches the mockup the user gave on 2026-11-25):
 * pin / rename / fork -> open in app ▸ -> archive / delete.
 * The mockup's "Copy Session ID" is **not** implemented per user wording.
 *
 * Every menu item calls `domEvent.stopPropagation()`: the menu lives in **this row's React subtree**
 * (the portal only changes the DOM location; React events still bubble along the component tree), and without stopping them they would also trigger the row's
 * onClick -> open this conversation (user 2026-10-26 "the deleted one is the current conversation… content is still the selected history").
 */
function buildTopicMenuItems({
  workspaceId,
  topic,
  running,
  t,
  isMacPlatform,
  openInApps,
  actions
}: BuildTopicMenuItemsArgs): NonNullable<MenuProps['items']> {
  const archived = Boolean(topic.archived_at)
  const pinned = Boolean(topic.pinned_at)
  const stop = (domEvent: { stopPropagation(): void }): void => domEvent.stopPropagation()
  /** Shortcut hint text using the shared platform formatter (⌘/⌥/⇧ on macOS, Ctrl/Alt/Shift elsewhere) */
  const shortcutPlatform = isMacPlatform ? 'darwin' : 'win32'
  const shortcutHint = (key: string, shift = false): string => {
    return formatShortcut(
      key,
      shift ? { mod: true, shift: true } : { mod: true, alt: true },
      shortcutPlatform
    )
  }

  const openInChildren: NonNullable<MenuProps['items']> = openInApps.length
    ? openInApps.map((app) => ({
        key: `open-in:${app.id}`,
        label: app.label,
        // Use the real icon of the app installed on the system (a PNG extracted by the main process via app.getFileIcon); fall back to the generic icon only when unavailable
        icon: app.icon ? (
          <img
            src={app.icon}
            alt=""
            width={16}
            height={16}
            style={{ display: 'block', objectFit: 'contain', borderRadius: 3 }}
          />
        ) : app.id === 'explorer' ? (
          <RiFolderOpenLine size={14} />
        ) : (
          <RiCodeLine size={14} />
        ),
        onClick: ({ domEvent }) => {
          stop(domEvent)
          void actions.onOpenInApp(workspaceId, app.id)
        }
      }))
    : [
        {
          key: 'open-in:none',
          label: t('harness.sidebar.topicOpenInAppEmpty'),
          disabled: true
        }
      ]

  const items: NonNullable<MenuProps['items']> = []
  if (!archived) {
    items.push({
      key: 'pin',
      label: pinned ? t('harness.sidebar.topicUnpin') : t('harness.sidebar.topicPin'),
      icon: <RiPushpinLine size={14} />,
      onClick: ({ domEvent }) => {
        stop(domEvent)
        void actions.onTogglePin(workspaceId, topic)
      }
    })
  }
  items.push(
    {
      key: 'rename',
      label: t('common.action.rename'),
      icon: <RiEditLine size={14} />,
      extra: shortcutHint('G'),
      onClick: ({ domEvent }) => {
        stop(domEvent)
        actions.onRename(topic)
      }
    },
    {
      key: 'fork',
      label: t('harness.sidebar.topicFork'),
      icon: <RiGitBranchLine size={14} />,
      extra: shortcutHint('F'),
      onClick: ({ domEvent }) => {
        stop(domEvent)
        void actions.onFork(workspaceId, topic)
      }
    },
    { type: 'divider' },
    {
      key: 'open-in',
      label: t('harness.sidebar.topicOpenInApp'),
      icon: <RiExternalLinkLine size={14} />,
      children: openInChildren
    },
    { type: 'divider' }
  )
  items.push(
    archived
      ? {
          key: 'unarchive',
          label: t('harness.sidebar.topicUnarchive'),
          icon: <RiInboxUnarchiveLine size={14} />,
          extra: shortcutHint('A', true),
          onClick: ({ domEvent }) => {
            stop(domEvent)
            void actions.onToggleArchive(workspaceId, topic)
          }
        }
      : {
          key: 'archive',
          label: running
            ? t('harness.sidebar.topicArchiveBlocked')
            : t('harness.sidebar.topicArchive'),
          icon: <RiArchiveLine size={14} />,
          extra: shortcutHint('A', true),
          disabled: running,
          onClick: ({ domEvent }) => {
            stop(domEvent)
            void actions.onToggleArchive(workspaceId, topic)
          }
        }
  )
  items.push({
    key: 'delete',
    // Deleting is forbidden while a conversation is generating (including topics still streaming in the background)
    label: running ? t('harness.sidebar.topicDeleteBlocked') : t('harness.sidebar.topicDelete'),
    danger: true,
    disabled: running,
    icon: <RiDeleteBin6Line size={14} />,
    onClick: ({ domEvent }) => {
      stop(domEvent)
      void actions.onDelete(workspaceId, topic, running)
    }
  })
  return items
}

/** The "…" button at the row end; hidden until the row is hovered (`group-hover`) */
const TopicRowMenuButton: React.FC<{
  title: string
  items: NonNullable<MenuProps['items']>
  colors: SidebarTopicRowColors
}> = ({ title, items, colors }) => (
  <Dropdown menu={{ items }} trigger={['click']} placement="bottomRight">
    <button
      onClick={(e) => e.stopPropagation()}
      title={title}
      className="hidden group-hover:flex items-center justify-center shrink-0 rounded"
      style={{ width: 20, height: 20, color: colors.textTertiary, background: 'transparent' }}
      onMouseEnter={(e) => (e.currentTarget.style.background = colors.fillSecondary)}
      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
    >
      <RiMoreLine size={15} />
    </button>
  </Dropdown>
)

interface SidebarTopicRowProps {
  /** Workspace the conversation belongs to (chat mode uses the on-demand root workspace) */
  workspaceId: number
  topic: HarnessTopicRow
  /** This row is the currently selected conversation of the active workspace */
  selected: boolean
  /** Row-start indicator state, resolved by the sidebar from its run-status sets */
  status: TopicRunStatus
  /** The conversation is generating right now (hides the relative time, blocks archive / delete) */
  running: boolean
  /** Relative time already formatted by the sidebar */
  timeLabel: string
  colors: SidebarTopicRowColors
  /** Apps offered by the "open in" submenu (probed by the sidebar) */
  openInApps: OpenInAppTarget[]
  /** Shortcut modifier shown in the menu (⌘/⌥ on macOS, Ctrl/Alt elsewhere) */
  isMacPlatform: boolean
  onOpen: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onTogglePin: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onRename: (topic: HarnessTopicRow) => void
  onFork: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onOpenInApp: (workspaceId: number, appId: string) => void | Promise<void>
  onToggleArchive: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onDelete: (workspaceId: number, topic: HarnessTopicRow, running: boolean) => void | Promise<void>
}

/** A conversation row: title, run indicator, relative time, pinned marker and the "…" menu */
const SidebarTopicRow: React.FC<SidebarTopicRowProps> = ({
  workspaceId,
  topic,
  selected,
  status,
  running,
  timeLabel,
  colors,
  openInApps,
  isMacPlatform,
  onOpen,
  onTogglePin,
  onRename,
  onFork,
  onOpenInApp,
  onToggleArchive,
  onDelete
}) => {
  const { t } = useTranslation()
  const archived = Boolean(topic.archived_at)
  return (
    <div
      onClick={() => void onOpen(workspaceId, topic)}
      /* Stable hook: the test harness uses it to tell "which conversation is current" (whether content followed after a mode switch) */
      data-topic-id={topic.id}
      data-topic-selected={selected ? '1' : '0'}
      data-topic-archived={archived ? '1' : '0'}
      data-topic-pinned={topic.pinned_at ? '1' : '0'}
      /* Stable hook: state of the row-start indicator (idle / running / awaiting / completed), asserted by the test harness */
      data-topic-status={status}
      className="group flex items-center gap-2 mx-2 my-0.5 rounded-md cursor-pointer transition-colors"
      style={{
        // Left padding 6 + 16px row-start indicator slot = aligned with the workspace row icon column (14-30px);
        // with the slot + gap(8) the title lands at 38px, same column as workspace names
        paddingLeft: 6,
        paddingRight: 8,
        height: 30,
        color: selected ? colors.text : colors.textSecondary,
        background: selected ? colors.fill : 'transparent',
        // Archived conversations sit in the "Archived" group: rendered dimmer so they are obviously not in the main list
        opacity: archived ? 0.62 : 1
      }}
      onMouseEnter={(e) => {
        if (!selected) e.currentTarget.style.background = colors.fillQuaternary
      }}
      onMouseLeave={(e) => {
        if (!selected) e.currentTarget.style.background = 'transparent'
      }}
    >
      {/* Row-start indicator slot: fixed 16px (empty at rest; in progress = chasing dots, awaiting confirmation = yellow breathing dot,
          just finished = green breathing dot), keeping the same column as workspace icons and the title from shifting */}
      <span className="flex items-center justify-center shrink-0" style={{ width: 16, height: 16 }}>
        {status === 'awaiting' ? (
          <TopicStatusDot color={colors.warning} label={t('harness.sidebar.topicAwaiting')} />
        ) : status === 'running' ? (
          <ChaseDots size={14} color={colors.textTertiary} />
        ) : status === 'completed' ? (
          <TopicStatusDot color={colors.success} label={t('harness.sidebar.topicCompleted')} />
        ) : null}
      </span>
      {/* Pin marker at the row end (user wording 2026-11-25: "it should go at the back"): time on the left, pin rightmost;
          on hover only the time is replaced by …, the marker itself does not move */}
      <span className="flex-1 min-w-0 truncate" style={{ fontSize: 13 }}>
        {topic.title}
      </span>
      {!running && (
        <span
          className="shrink-0 group-hover:hidden"
          style={{ fontSize: 11, color: colors.textTertiary }}
        >
          {timeLabel}
        </span>
      )}
      <TopicRowMenuButton
        title={running ? t('harness.sidebar.topicRunning') : t('harness.sidebar.topicActions')}
        colors={colors}
        items={buildTopicMenuItems({
          workspaceId,
          topic,
          running,
          t,
          isMacPlatform,
          openInApps,
          actions: {
            onTogglePin,
            onRename,
            onFork,
            onOpenInApp,
            onToggleArchive,
            onDelete
          }
        })}
      />
      {topic.pinned_at ? (
        <RiPushpinFill
          size={12}
          style={{ color: colors.textTertiary, flexShrink: 0 }}
          aria-label={t('harness.sidebar.topicPinned')}
        />
      ) : null}
    </div>
  )
}

interface SidebarArchivedTopicRowProps {
  topic: HarnessTopicRow
  /** This row is the currently selected conversation of the active workspace */
  selected: boolean
  /** Owning workspace name: the archived list is cross-workspace, so same-named conversations must be told apart */
  workspaceName: string
  colors: SidebarTopicRowColors
  /** Apps offered by the "open in" submenu (probed by the sidebar) */
  openInApps: OpenInAppTarget[]
  /** Shortcut modifier shown in the menu (⌘/⌥ on macOS, Ctrl/Alt elsewhere) */
  isMacPlatform: boolean
  onOpen: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onTogglePin: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onRename: (topic: HarnessTopicRow) => void
  onFork: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onOpenInApp: (workspaceId: number, appId: string) => void | Promise<void>
  onToggleArchive: (workspaceId: number, topic: HarnessTopicRow) => void | Promise<void>
  onDelete: (workspaceId: number, topic: HarnessTopicRow, running: boolean) => void | Promise<void>
}

/**
 * Archived row (a row in the "Archived" group at the bottom of the sidebar): title + owning
 * workspace (small text) + … menu.
 * Opening it = read-only view (input hidden, see currentTopicArchived in useHarnessHandlers).
 */
const SidebarArchivedTopicRow: React.FC<SidebarArchivedTopicRowProps> = ({
  topic,
  selected,
  workspaceName,
  colors,
  openInApps,
  isMacPlatform,
  onOpen,
  onTogglePin,
  onRename,
  onFork,
  onOpenInApp,
  onToggleArchive,
  onDelete
}) => {
  const { t } = useTranslation()
  return (
    <div
      data-archived-topic-id={topic.id}
      onClick={() => void onOpen(topic.workspace_id, topic)}
      className="group flex items-center gap-2 mx-1 my-0.5 rounded-md cursor-pointer transition-colors"
      style={{
        paddingLeft: 6,
        paddingRight: 6,
        height: 30,
        color: selected ? colors.text : colors.textSecondary,
        background: selected ? colors.fill : 'transparent'
      }}
      onMouseEnter={(e) => {
        if (!selected) e.currentTarget.style.background = colors.fillQuaternary
      }}
      onMouseLeave={(e) => {
        if (!selected) e.currentTarget.style.background = 'transparent'
      }}
    >
      <RiArchiveLine size={13} style={{ color: colors.textTertiary, flexShrink: 0 }} />
      <span className="flex-1 min-w-0 truncate" style={{ fontSize: 13 }}>
        {topic.title}
      </span>
      {workspaceName ? (
        <span
          className="shrink-0 truncate group-hover:hidden"
          style={{ maxWidth: 92, fontSize: 11, color: colors.textTertiary }}
        >
          {workspaceName}
        </span>
      ) : null}
      <TopicRowMenuButton
        title={t('harness.sidebar.topicActions')}
        colors={colors}
        // An archived conversation never generates: the archive / delete entries are not blocked
        items={buildTopicMenuItems({
          workspaceId: topic.workspace_id,
          topic,
          running: false,
          t,
          isMacPlatform,
          openInApps,
          actions: {
            onTogglePin,
            onRename,
            onFork,
            onOpenInApp,
            onToggleArchive,
            onDelete
          }
        })}
      />
    </div>
  )
}

export { SidebarArchivedTopicRow }
export default SidebarTopicRow
