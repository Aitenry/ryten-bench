import React from 'react'
import { theme } from '@renderer/ui'
import { NOTES_TOP_BAR_HEIGHT } from '../../utils/notes/topBarLayout'

interface NotesSidePanelProps {
  /** Panel width (adjustable by dragging the resizer to its left). */
  width: number
  title: string
  icon: React.ReactNode
  children: React.ReactNode
}

/**
 * Edge-docked right-hand panel shared by the document outline and the knowledge-graph entity
 * details. Mirrors the left sidebar: square right corners, a left-rounded edge and a hairline
 * header on the container surface.
 */
const NotesSidePanel: React.FC<NotesSidePanelProps> = ({ width, title, icon, children }) => {
  const { token } = theme.useToken()
  return (
    <aside
      className="notes-side-panel"
      style={{
        width,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        background: token.colorBgContainer,
        borderRadius: '0 12px 12px 0',
        overflow: 'hidden'
      }}
    >
      <div
        className="shell-topbar notes-side-panel__header"
        style={{
          height: NOTES_TOP_BAR_HEIGHT,
          boxSizing: 'border-box',
          gap: 6,
          padding: '0 14px',
          fontSize: 12.5,
          fontWeight: 600,
          color: token.colorTextSecondary,
          borderBottom: `1px solid ${token.colorBorderSecondary}`
        }}
      >
        <span
          aria-hidden
          style={{ display: 'inline-flex', flexShrink: 0, color: token.colorTextTertiary }}
        >
          {icon}
        </span>
        {title}
      </div>
      {children}
    </aside>
  )
}

export default NotesSidePanel
