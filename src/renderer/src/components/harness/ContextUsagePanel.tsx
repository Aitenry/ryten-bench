import React from 'react'
import { theme } from '@renderer/ui'
import { useTranslation } from '@renderer/i18n'
import { formatCompactTokens, type ContextBreakdown } from '../../utils/harness/usage'

/**
 * Details shown when the context ring in the composer footer is clicked.
 *
 * The total is the real context reported by the last model call. The split between system prompt,
 * tool definitions and conversation is **allocated from character weights** (persisted with the
 * usage row), because providers only report the total prompt tokens. Every derived value is
 * therefore shown with "~", and the footer says how it was obtained.
 */
const MONO_FONT = 'ui-monospace, Consolas, monospace'

interface ContextUsagePanelProps {
  percent: number
  usedTokens: number
  windowTokens: number
  breakdown: ContextBreakdown | null
  isDarkMode: boolean
}

const ContextUsagePanel: React.FC<ContextUsagePanelProps> = ({
  percent,
  usedTokens,
  windowTokens,
  breakdown,
  isDarkMode
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const colors = {
    system: isDarkMode ? '#8b8b8b' : '#8c8c8c',
    tools: isDarkMode ? '#a371f7' : '#8250df',
    messages: isDarkMode ? '#4c8dff' : '#0969da',
    output: isDarkMode ? '#56d364' : '#1a7f37'
  }
  const usedPercent = Math.max(0, Math.min(100, Math.round(percent)))
  const parts = breakdown
    ? [
        {
          key: 'system',
          label: t('harness.usageMeter.contextSystem'),
          tokens: breakdown.systemTokens,
          color: colors.system
        },
        {
          key: 'tools',
          label: t('harness.usageMeter.contextTools'),
          tokens: breakdown.toolTokens,
          color: colors.tools
        },
        {
          key: 'messages',
          label: t('harness.usageMeter.contextMessages'),
          tokens: breakdown.messageTokens,
          color: colors.messages
        },
        ...(breakdown.outputTokens > 0
          ? [
              {
                key: 'output',
                label: t('harness.usageMeter.contextOutput'),
                tokens: breakdown.outputTokens,
                color: colors.output
              }
            ]
          : [])
      ].filter((part) => part.tokens > 0)
    : []
  /** Segment widths are relative to the model window, so the unfilled track is the headroom. */
  const widthBase = Math.max(usedTokens, breakdown?.totalTokens ?? 0, 1)

  return (
    <div
      role="dialog"
      aria-label={t('harness.usageMeter.contextDetails')}
      style={{
        width: 320,
        padding: '14px 15px 13px',
        border: '1px solid var(--rb-confirm-border)',
        borderRadius: 14,
        background: 'var(--rb-confirm-surface)',
        boxShadow: token.boxShadowSecondary
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: 12
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 650, color: token.colorText }}>
          {t('harness.usageMeter.contextUsed', { percent: usedPercent })}
        </span>
        <span
          style={{
            fontFamily: MONO_FONT,
            fontSize: 10.5,
            fontVariantNumeric: 'tabular-nums',
            color: token.colorTextTertiary,
            whiteSpace: 'nowrap'
          }}
        >
          ~{formatCompactTokens(usedTokens)} / {formatCompactTokens(windowTokens)}
        </span>
      </div>

      <div
        style={{
          marginTop: 12,
          height: 4,
          borderRadius: 2,
          overflow: 'hidden',
          display: 'flex',
          background: token.colorFillSecondary
        }}
      >
        {parts.length > 0 ? (
          parts.map((part) => (
            <i
              key={part.key}
              style={{
                display: 'block',
                flex: '0 0 auto',
                width: `${(part.tokens / widthBase) * usedPercent}%`,
                background: part.color
              }}
            />
          ))
        ) : (
          <i
            style={{
              display: 'block',
              width: `${usedPercent}%`,
              background: token.colorPrimary
            }}
          />
        )}
      </div>

      {parts.length > 0 && (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 7 }}>
          {parts.map((part) => (
            <div key={part.key} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                aria-hidden="true"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 2,
                  flex: '0 0 auto',
                  background: part.color
                }}
              />
              <span style={{ flex: '1 1 auto', fontSize: 11.5, color: token.colorTextSecondary }}>
                {part.label}
              </span>
              <span
                style={{
                  fontFamily: MONO_FONT,
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums',
                  color: token.colorTextTertiary
                }}
              >
                ~{formatCompactTokens(part.tokens)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default ContextUsagePanel
