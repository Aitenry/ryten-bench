/**
 * Shell footer activity dock (pristine edition occupies the former account slot).
 *
 * - idle: falls back to the local vault identity and opens Settings → System data;
 * - one item: `title` + its statistic, clicking it opens the exact work location;
 * - several items: `N items · <primary kind>` + the primary stat, clicking opens the panel whose rows
 *   navigate to the same places;
 * - failed: an error icon and "view", the panel dismisses the failure once closed.
 *
 * The status glyph is deliberately **static**: a spinning loader suggested an unbounded wait and
 * was rejected by the user (2026-12-07). The dock never grows: one 30px row inside the 48px footer,
 * text ellipsis only.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { theme } from '@renderer/ui'
import {
  RiArrowRightSLine,
  RiErrorWarningLine,
  RiPulseLine,
  RiShieldKeyholeLine
} from '@remixicon/react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from '@renderer/i18n'
import { openSettingsModal } from '@renderer/components/system/settings/settings-modal-state'
import { useLockScreenState } from '@renderer/components/system/lock-screen-state'
import { subscribeVaultStatusChanged } from '@renderer/events/vault-status'
import { useOpenHarnessTopic } from '@renderer/notifications/openTarget'
import type { ActivityItem, ActivityKind, ActivityTarget } from '@shared/activity'
import ActivityPanel from './ActivityPanel'
import { formatElapsed, pickPrimaryActivity, progressPercent } from './summary'
import { useActivityFeed } from './useActivityFeed'
import { ROUTES, moreTabPath } from '@renderer/route/paths'

type VaultLabelKey =
  | 'shell.activity.vault.uninitialized'
  | 'shell.activity.vault.locked'
  | 'shell.activity.vault.unlocked'
  | 'shell.activity.vault.keystore'

const MEMORY_PATH = moreTabPath('memory')

/**
 * Page that owns a kind of work when the item has no precise target.
 *
 * A brand-new conversation starts without a topic id (main creates the row while the turn is
 * already running), so the chat fallback is the harness page that paints the live turn.
 */
const KIND_FALLBACK_PATH: Readonly<Record<ActivityKind, string>> = {
  chat: ROUTES.harness,
  plugin: ROUTES.plugins,
  workspace: ROUTES.notes,
  evolution: MEMORY_PATH
}

/**
 * Route for target kinds that need no database lookup.
 *
 * `topic` returns `null` on purpose: the conversation is opened by the assistant sidebar (mode tab
 * + workspace switch), see `useOpenHarnessTopic`.
 */
function activityTargetPath(target: ActivityTarget): string | null {
  switch (target.kind) {
    case 'plugin':
      return target.id ? `/plugins/${encodeURIComponent(target.id)}` : KIND_FALLBACK_PATH.plugin
    case 'workspace':
      return KIND_FALLBACK_PATH.workspace
    case 'memory':
      return MEMORY_PATH
    default:
      return null
  }
}

/** Re-renders once per second so elapsed labels stay current while work runs. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

const ActivityDock: React.FC = () => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const navigate = useNavigate()
  const openHarnessTopic = useOpenHarnessTopic()
  const { snapshot, acknowledgeFailures } = useActivityFeed()
  const lockState = useLockScreenState()
  const [open, setOpen] = useState(false)
  const [vaultLabel, setVaultLabel] = useState<VaultLabelKey>('shell.activity.vault.uninitialized')
  const rootRef = useRef<HTMLDivElement>(null)
  const translate = useCallback(
    (key: string, params?: Readonly<Record<string, string | number>>): string =>
      t(key as never, (params ?? {}) as never) as unknown as string,
    [t]
  )

  const items = snapshot.items
  const primary = useMemo(() => pickPrimaryActivity(items), [items])
  const now = useNow(items.length > 0)
  const failed = items.some((item) => item.state === 'failed')

  /**
   * Re-read the vault snapshot.
   *
   * The vault state changes in the renderer (create/restore/unlock) and in the main process (lock
   * on Esc/minimize/idle), and neither path pushed an update: the dock stayed on its mount-time
   * value, so a freshly created vault still read "Not set" and an unlocked one read "Locked".
   * The dock therefore refreshes on lock-state transitions and on explicit vault announcements
   * (`events/vault-status.ts`, sent by the surfaces that mutate the vault).
   */
  const refreshVaultLabel = useCallback(async (): Promise<void> => {
    try {
      const result = await window.api.dataPlatform.getVaultStatus()
      if (!result.ok) return
      const status = result.data
      if (status.state === 'unlocked') {
        setVaultLabel(
          status.initialized ? 'shell.activity.vault.unlocked' : 'shell.activity.vault.keystore'
        )
      } else if (status.state === 'locked') {
        setVaultLabel('shell.activity.vault.locked')
      } else {
        setVaultLabel('shell.activity.vault.uninitialized')
      }
    } catch {
      // Keep the neutral label; the vault may not be readable during startup.
    }
  }, [])

  useEffect(() => {
    void refreshVaultLabel()
  }, [refreshVaultLabel, lockState.locked])

  useEffect(() => subscribeVaultStatusChanged(() => void refreshVaultLabel()), [refreshVaultLabel])

  const closePanel = useCallback((): void => {
    setOpen(false)
    if (failed) acknowledgeFailures()
  }, [acknowledgeFailures, failed])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) closePanel()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closePanel()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [closePanel, open])

  // Everything finished while the panel was open: fall back to the idle dock instead of leaving an
  // empty popover on screen.
  useEffect(() => {
    if (open && items.length === 0) setOpen(false)
  }, [items.length, open])

  const statText = useCallback(
    (item: ActivityItem): string => {
      if (item.stat) return translate(item.stat.key, item.stat.params)
      const percent = progressPercent(item.progress)
      return percent !== null ? `${percent}%` : formatElapsed(item.startedAt, now)
    },
    [now, translate]
  )

  /**
   * Navigate to the place the activity belongs to.
   *
   * Conversations go through the assistant sidebar (mode tab + workspace switch), exactly like a
   * notification click; the other kinds map to their page. An item without a usable target — a new
   * chat whose row does not exist yet, a plugin removed mid-operation — lands on the page that owns
   * that kind of work instead of doing nothing.
   */
  const openActivity = useCallback(
    async (item: ActivityItem): Promise<void> => {
      const target = item.target
      if (target?.kind === 'topic') {
        const topicId = Number(target.id)
        if (!Number.isInteger(topicId) || topicId <= 0) {
          navigate(KIND_FALLBACK_PATH.chat)
          return
        }
        // The conversation may have been deleted while it was running: still land on the harness.
        if (!(await openHarnessTopic(topicId))) navigate(KIND_FALLBACK_PATH.chat)
        return
      }
      const path = target ? activityTargetPath(target) : null
      navigate(path ?? KIND_FALLBACK_PATH[item.kind])
    },
    [navigate, openHarnessTopic]
  )

  const handleDockClick = useCallback((): void => {
    if (items.length === 0) {
      openSettingsModal('systemData')
      return
    }
    if (open) {
      closePanel()
      return
    }
    // One running item: the dock itself is the link to its work. Several: open the picker.
    if (primary && items.length === 1) {
      closePanel()
      void openActivity(primary).catch((err) => {
        console.error('[activity] Failed to open the activity target:', err)
      })
      return
    }
    setOpen(true)
  }, [closePanel, items.length, open, openActivity, primary])

  const handleSelect = useCallback(
    (item: ActivityItem): void => {
      closePanel()
      void openActivity(item).catch((err) => {
        console.error('[activity] Failed to open the activity target:', err)
      })
    },
    [closePanel, openActivity]
  )

  const idle = items.length === 0
  const primaryTitle = primary ? translate(primary.titleKey, primary.params) : ''
  let label: string
  let meta: string
  if (idle) {
    label = t('shell.activity.vault.title')
    meta = translate(vaultLabel)
  } else if (failed && primary) {
    label = t('shell.activity.dock.failed', { name: primaryTitle })
    meta = t('shell.activity.dock.view')
  } else if (primary && items.length === 1) {
    label = primaryTitle
    meta = statText(primary)
  } else if (primary) {
    label = t('shell.activity.dock.multi', {
      count: items.length,
      kind: translate(`shell.activity.kind.${primary.kind}`)
    })
    meta = statText(primary)
  } else {
    label = t('shell.activity.vault.title')
    meta = translate(vaultLabel)
  }

  const iconColor = failed
    ? token.colorError
    : idle
      ? token.colorTextTertiary
      : 'var(--rb-accent-blue)'

  return (
    <div className="activity-dock-root" ref={rootRef}>
      {open && (
        <ActivityPanel items={items} now={now} onClose={closePanel} onSelect={handleSelect} />
      )}
      <button
        type="button"
        className="activity-dock"
        aria-expanded={open}
        aria-label={`${label}, ${meta}`}
        onClick={handleDockClick}
      >
        <span className="activity-dock-icon" style={{ color: iconColor }}>
          {idle ? (
            <RiShieldKeyholeLine size={14} />
          ) : failed ? (
            <RiErrorWarningLine size={14} />
          ) : (
            <RiPulseLine size={14} />
          )}
        </span>
        <span className="activity-dock-label">{label}</span>
        <span className={failed ? 'activity-dock-meta is-failed' : 'activity-dock-meta'}>
          {meta}
        </span>
        <RiArrowRightSLine size={11} className="activity-dock-chevron" />
      </button>
    </div>
  )
}

export default ActivityDock
