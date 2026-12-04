/**
 * Shell footer activity dock (pristine edition occupies the former account slot).
 *
 * - idle: falls back to the local vault identity and opens Settings → System data;
 * - one item: `title` + its statistic; several items: `N 项 · <primary kind>` + the primary stat;
 * - failed: an error icon and "view", the panel dismisses the failure once closed.
 *
 * The dock never grows: one 30px row inside the 48px footer, text ellipsis only.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { theme } from 'antd'
import {
  RiArrowRightSLine,
  RiErrorWarningLine,
  RiLoader4Line,
  RiShieldKeyholeLine
} from '@remixicon/react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from '@renderer/i18n'
import { openSettingsModal } from '@renderer/components/system/settings/settings-modal-state'
import type { ActivityItem, ActivityTarget } from '@shared/activity'
import ActivityPanel from './ActivityPanel'
import { formatElapsed, pickPrimaryActivity, progressPercent } from './summary'
import { useActivityFeed } from './useActivityFeed'

type VaultLabelKey =
  | 'shell.activity.vault.uninitialized'
  | 'shell.activity.vault.locked'
  | 'shell.activity.vault.unlocked'
  | 'shell.activity.vault.keystore'

/** Maps an activity target to the route that shows its work. */
function targetPath(target: ActivityTarget): string | null {
  switch (target.kind) {
    case 'plugin':
      return target.id ? `/plugins/${encodeURIComponent(target.id)}` : '/plugins'
    case 'workspace':
      return '/notes'
    case 'memory':
      return '/more/memory'
    case 'topic':
      return '/harness'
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
  const { snapshot, acknowledgeFailures } = useActivityFeed()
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

  useEffect(() => {
    let cancelled = false
    void window.api.dataPlatform
      .getVaultStatus()
      .then((result) => {
        if (cancelled || !result.ok) return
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
      })
      .catch(() => {
        // Keep the neutral label; the vault may not be readable during startup.
      })
    return () => {
      cancelled = true
    }
  }, [])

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

  const handleDockClick = useCallback((): void => {
    if (items.length === 0) {
      openSettingsModal('systemData')
      return
    }
    if (open) closePanel()
    else setOpen(true)
  }, [closePanel, items.length, open])

  const handleSelect = useCallback(
    (item: ActivityItem): void => {
      if (item.target) {
        const path = targetPath(item.target)
        if (path) navigate(path)
      }
      closePanel()
    },
    [closePanel, navigate]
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

  const iconColor = failed ? token.colorError : idle ? token.colorTextTertiary : token.colorPrimary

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
        <span
          className={idle || failed ? 'activity-dock-icon' : 'activity-dock-icon activity-spin'}
          style={{ color: iconColor }}
        >
          {idle ? (
            <RiShieldKeyholeLine size={14} />
          ) : failed ? (
            <RiErrorWarningLine size={14} />
          ) : (
            <RiLoader4Line size={14} />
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
