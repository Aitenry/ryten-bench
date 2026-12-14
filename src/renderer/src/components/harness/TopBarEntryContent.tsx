import React from 'react'
import { theme } from '@renderer/ui'
import { RiArrowRightSLine } from '@remixicon/react'

interface TopBarEntryContentProps {
  /** Whether the button's menu is open (rotates the chevron; the outer active style is CSS) */
  open: boolean
  icon: React.ReactNode
  /** Entry name, e.g. "Background jobs" / "Subagents" */
  title: string
  /** Right-hand count/status text, e.g. "1 running" */
  summary: string
}

/**
 * Shared inner layout for the two top-bar menu buttons (collaboration / background jobs):
 * a bordered chevron square, the entry icon, the title, and a "· count" summary. Keeping the
 * markup in one place guarantees the buttons stay pixel-identical (user request 2026-11-29).
 *
 * The icon slot always shows the entry's own icon. Running work is signalled by the animated
 * border in `main.css` (`[data-running='1']`), not by swapping the icon for a spinner: user
 * decision 2026-12-13, "the light travels around the whole border instead".
 *
 * The title, separator and summary live in one `.harness-topbar-entry-label` group: `main.css`
 * hides that group when the conversation top bar is narrow (container query), leaving only the
 * chevron and the entry icon (user request 2026-12-15, both top-bar entries).
 */
const TopBarEntryContent: React.FC<TopBarEntryContentProps> = ({
  open,
  icon,
  title,
  summary
}) => {
  const { token } = theme.useToken()
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
      <span
        aria-hidden="true"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 20,
          height: 20,
          flex: '0 0 20px',
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: 5,
          background: token.colorFillQuaternary,
          color: token.colorTextSecondary
        }}
      >
        <RiArrowRightSLine
          size={12}
          style={{
            transform: open ? 'rotate(90deg)' : 'none',
            transition: 'transform 0.18s ease'
          }}
        />
      </span>
      <span
        style={{
          width: 15,
          height: 15,
          flex: '0 0 15px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        {icon}
      </span>
      <span className="harness-topbar-entry-label">
        <span style={{ fontSize: 12, color: token.colorTextSecondary }}>{title}</span>
        {/*
         * The separator and the count must use the SAME font size as the title. They used to be
         * 11px / 11.5px flex items: flexbox centres each item's line box, and the different
         * line-box heights (+ subpixel glyph rounding) left the "· count" block visibly a pixel
         * higher than the title instead of vertically centred with it (user report 2026-12-08).
         * Colour, not size, carries the hierarchy here.
         */}
        <span style={{ fontSize: 12, color: token.colorTextTertiary }}>·</span>
        <span style={{ fontSize: 12, color: token.colorTextTertiary }}>{summary}</span>
      </span>
    </span>
  )
}

export default TopBarEntryContent
