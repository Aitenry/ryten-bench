import React from 'react'
import { theme } from '@renderer/ui'
import { RiDoubleQuotesL } from '@remixicon/react'

/** Fixed pill geometry: the floating position math needs the real footprint. */
export const QUOTE_TEXT_BUTTON_WIDTH = 108
export const QUOTE_TEXT_BUTTON_HEIGHT = 28

interface QuoteTextButtonProps {
  /** Visible text (localized, e.g. "Quote text"); also used as the accessible name */
  label: string
  onClick: () => void
  /** Positioning styles for the floating variants (the pill itself is `harness-quote-pill`) */
  style?: React.CSSProperties
  className?: string
  /** Optional marker for probes (rendered as `data-quote-text-button`) */
  marker?: string
}

/**
 * Floating "quote text" pill shared by the conversation and the file editor.
 *
 * User (2026-12-10): "at the selected position show a rounded rectangle with an icon in front and
 * the text 'Quote text' after it; this style also applies to the quote button in conversation
 * messages." Keeping one presentational component makes the two entries identical.
 *
 * `onMouseDown` prevents focus loss: both call sites read the live selection (window selection in
 * the conversation / Markdown editor, CodeMirror selection in the source editor), and a normal
 * button mousedown would collapse it before click.
 */
const QuoteTextButton = React.forwardRef<HTMLButtonElement, QuoteTextButtonProps>(
  ({ label, onClick, style, className, marker }, ref) => {
    const { token } = theme.useToken()
    return (
      <button
        ref={ref}
        type="button"
        className={`harness-quote-pill${className ? ` ${className}` : ''}`}
        data-quote-text-button={marker}
        aria-label={label}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
        style={
          {
            position: 'fixed',
            '--qp-bg': token.colorBgElevated,
            '--qp-text': token.colorTextSecondary,
            '--qp-border': token.colorBorder,
            '--qp-shadow': token.boxShadowSecondary,
            '--qp-hover-text': token.colorText,
            '--qp-hover-border': token.colorTextQuaternary,
            ...style
          } as React.CSSProperties
        }
      >
        <RiDoubleQuotesL size={14} aria-hidden="true" />
        <span>{label}</span>
      </button>
    )
  }
)

QuoteTextButton.displayName = 'QuoteTextButton'

export default QuoteTextButton
