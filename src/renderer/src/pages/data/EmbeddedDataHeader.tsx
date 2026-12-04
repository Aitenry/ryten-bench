/**
 * One-row toolbar shared by the System data settings views.
 *
 * The settings panel owns the section switcher (Overviews | Backups | Sync | Vault) and each view
 * owns its page actions (refresh / create / save / …). Rendering both in this single row keeps the
 * toolbar on one line: the panel must not stack the switcher above the actions.
 *
 * Layout rules:
 * - the row never wraps (`flexWrap: 'nowrap'`, `whiteSpace: 'nowrap'`);
 * - the leading control keeps its natural width as far as possible but may shrink when the window
 *   is narrow, instead of pushing the actions onto a second line;
 * - the actions keep their natural width and stay right-aligned.
 *
 * The leading control is usually the panel's section switcher. A view that replaces a section (the
 * backup detail) passes its own leading action instead — the return button — so its page actions
 * never crowd or clip the tabs.
 */
import React from 'react'

const EmbeddedDataHeader: React.FC<{
  /** Panel-owned leading control (the section switcher). */
  toolbar?: React.ReactNode
  children: React.ReactNode
}> = ({ toolbar, children }) => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      flexWrap: 'nowrap',
      gap: 12,
      minWidth: 0,
      marginBottom: 14
    }}
  >
    {toolbar && (
      <div style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}>
        {toolbar}
      </div>
    )}
    <div
      style={{
        marginLeft: 'auto',
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'nowrap',
        gap: 8,
        whiteSpace: 'nowrap'
      }}
    >
      {children}
    </div>
  </div>
)

export default EmbeddedDataHeader
