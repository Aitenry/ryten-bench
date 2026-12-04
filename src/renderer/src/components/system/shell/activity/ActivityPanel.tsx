/**
 * Activity detail panel: floats above the sidebar footer, one compact row per running/failed item.
 *
 * Row layout follows the shell rule: the icon is vertically centered against the title + progress
 * block (`.activity-item-body`), and the right-hand statistic never truncates.
 */
import React, { useCallback } from 'react'
import { theme } from 'antd'
import {
  RiChat3Line,
  RiCloseLine,
  RiDatabase2Line,
  RiErrorWarningLine,
  RiPlug2Line,
  RiSparklingLine,
  type RemixiconComponentType
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type { ActivityItem, ActivityKind } from '@shared/activity'
import { formatElapsed, progressPercent } from './summary'

const KIND_ICONS: Record<ActivityKind, RemixiconComponentType> = {
  chat: RiChat3Line,
  plugin: RiPlug2Line,
  evolution: RiSparklingLine,
  workspace: RiDatabase2Line
}

const ActivityPanel: React.FC<{
  readonly items: readonly ActivityItem[]
  readonly now: number
  readonly onClose: () => void
  readonly onSelect: (item: ActivityItem) => void
}> = ({ items, now, onClose, onSelect }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const translate = useCallback(
    (key: string, params?: Readonly<Record<string, string | number>>): string =>
      t(key as never, (params ?? {}) as never) as unknown as string,
    [t]
  )

  return (
    <div
      className="activity-panel"
      role="dialog"
      aria-label={t('shell.activity.panel.title')}
      style={{
        background: token.colorBgElevated,
        borderColor: token.colorBorderSecondary,
        boxShadow: '0 14px 34px rgba(0, 0, 0, 0.5)'
      }}
    >
      <div className="activity-panel-head" style={{ color: token.colorTextSecondary }}>
        <span>{t('shell.activity.panel.title')}</span>
        <span style={{ color: token.colorTextTertiary }}>{items.length}</span>
        <button
          type="button"
          className="activity-panel-close"
          aria-label={t('shell.activity.panel.close')}
          onClick={onClose}
          style={{ color: token.colorTextTertiary }}
        >
          <RiCloseLine size={13} />
        </button>
      </div>

      {items.length === 0 ? (
        <div className="activity-panel-empty" style={{ color: token.colorTextTertiary }}>
          {t('shell.activity.panel.empty')}
        </div>
      ) : (
        items.map((item) => {
          const Icon = item.state === 'failed' ? RiErrorWarningLine : KIND_ICONS[item.kind]
          const percent = progressPercent(item.progress)
          const stat = item.stat
            ? translate(item.stat.key, item.stat.params)
            : percent !== null
              ? `${percent}%`
              : formatElapsed(item.startedAt, now)
          const title = translate(item.titleKey, item.params)
          const name = typeof item.params?.['name'] === 'string' ? item.params['name'] : null
          const failed = item.state === 'failed'
          return (
            <button
              key={item.id}
              type="button"
              className="activity-item"
              onClick={() => onSelect(item)}
              style={{ borderTopColor: token.colorBorderSecondary }}
            >
              <span
                className={
                  failed ? 'activity-item-icon is-failed' : 'activity-item-icon activity-spin'
                }
                style={{ color: failed ? token.colorError : token.colorTextTertiary }}
              >
                <Icon size={14} />
              </span>
              <span className="activity-item-body">
                <span className="activity-item-line">
                  <span
                    className="activity-item-name"
                    style={{ color: failed ? token.colorError : token.colorText }}
                  >
                    {name ? `${title} · ${name}` : title}
                  </span>
                  <span
                    className="activity-item-stat"
                    style={{ color: failed ? token.colorError : token.colorTextTertiary }}
                  >
                    {stat}
                  </span>
                </span>
                {percent !== null ? (
                  <span
                    className="activity-item-bar"
                    style={{ background: token.colorFillSecondary }}
                    aria-hidden="true"
                  >
                    <i style={{ width: `${percent}%`, background: token.colorPrimary }} />
                  </span>
                ) : null}
              </span>
            </button>
          )
        })
      )}
    </div>
  )
}

export default ActivityPanel
