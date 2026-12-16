import React from 'react'
import { theme } from '@renderer/ui'
import { RiHome4Line, RiArrowRightSLine } from '@remixicon/react'
import { NOTES_TOP_BAR_HEIGHT } from '../../utils/notes/topBarLayout'

export interface BreadcrumbItem {
  label: string
  onClick?: () => void
}

interface BreadcrumbBarProps {
  items: BreadcrumbItem[]
  /** Right-side action area */
  actions?: React.ReactNode
}

const BreadcrumbBar: React.FC<BreadcrumbBarProps> = ({ items, actions }) => {
  const { token } = theme.useToken()

  return (
    <div
      className="shell-topbar notes-breadcrumb"
      style={{
        height: NOTES_TOP_BAR_HEIGHT,
        boxSizing: 'border-box',
        padding: '0 16px',
        gap: 2,
        borderBottom: `1px solid ${token.colorBorderSecondary}`
      }}
    >
      {items.map((item, index) => {
        const last = index === items.length - 1
        const clickable = Boolean(item.onClick) && !last
        const color = last
          ? token.colorText
          : clickable
            ? token.colorTextSecondary
            : token.colorTextTertiary
        return (
          <React.Fragment key={`${item.label}-${index}`}>
            {index > 0 && (
              <RiArrowRightSLine
                size={14}
                style={{ color: token.colorTextTertiary, flexShrink: 0, opacity: 0.7 }}
              />
            )}
            <span
              className={
                clickable
                  ? 'notes-breadcrumb-item notes-breadcrumb-item--clickable'
                  : 'notes-breadcrumb-item'
              }
              role={clickable ? 'button' : undefined}
              tabIndex={clickable ? 0 : undefined}
              onClick={clickable ? item.onClick : undefined}
              onKeyDown={
                clickable
                  ? (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        item.onClick?.()
                      }
                    }
                  : undefined
              }
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 13,
                fontWeight: last ? 600 : 400,
                color,
                cursor: clickable ? 'pointer' : 'default',
                padding: '3px 6px',
                borderRadius: 6,
                whiteSpace: 'nowrap',
                minWidth: 0,
                flexShrink: 0
              }}
              onMouseEnter={
                clickable
                  ? (e) => {
                      e.currentTarget.style.background = token.colorFillTertiary
                      e.currentTarget.style.color = token.colorText
                    }
                  : undefined
              }
              onMouseLeave={
                clickable
                  ? (e) => {
                      e.currentTarget.style.background = 'transparent'
                      e.currentTarget.style.color = token.colorTextSecondary
                    }
                  : undefined
              }
            >
              {index === 0 && <RiHome4Line size={14} />}
              <span className="notes-breadcrumb-label">{item.label}</span>
            </span>
          </React.Fragment>
        )
      })}
      <span style={{ flex: 1 }} />
      {actions && <div className="notes-breadcrumb-actions">{actions}</div>}
    </div>
  )
}

export default React.memo(BreadcrumbBar)
