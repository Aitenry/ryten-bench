import React from 'react'
import { Tooltip, theme } from 'antd'
import { RiCloseLine, RiDoubleQuotesL } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'

interface ComposerQuoteProps {
  /** Selected conversation text, already normalized */
  text: string
  /** Border color of the surrounding composer card (the strip sits inside it) */
  colorBorderSecondary: string
  /** Remove the quote without touching the typed question */
  onClear: () => void
  /** Clicking the strip itself puts the caret back in the editor */
  onActivate: () => void
}

/**
 * Quote strip above the composer editor.
 *
 * The quoted text is **not** editor content: it is carried separately by the page, shown here as
 * one ellipsized line, and composed into the next message as a Markdown blockquote. Keeping it out
 * of the editor means the user can edit the question independently and never has to deal with
 * `>` markers, and the remove button can drop the quote without touching the draft.
 */
const ComposerQuote: React.FC<ComposerQuoteProps> = ({
  text,
  colorBorderSecondary,
  onClear,
  onActivate
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  return (
    <div
      className="harness-composer-quote"
      data-composer-quote
      role="group"
      aria-label={t('harness.input.quotePreviewAria')}
      onClick={onActivate}
      style={
        {
          '--quote-bg': token.colorFillQuaternary,
          '--quote-border': colorBorderSecondary,
          '--quote-text': token.colorTextSecondary,
          '--quote-icon': token.colorTextTertiary,
          '--quote-close-bg': token.colorFillTertiary,
          '--quote-close-text': token.colorText
        } as React.CSSProperties
      }
    >
      <RiDoubleQuotesL size={14} className="harness-composer-quote-icon" aria-hidden="true" />
      <span
        className="harness-composer-quote-text"
        data-composer-quote-text
        title={text.length > 300 ? `${text.slice(0, 300)}…` : text}
      >
        {text}
      </span>
      <Tooltip title={t('harness.input.quoteRemove')}>
        <button
          type="button"
          className="harness-composer-quote-close"
          aria-label={t('harness.input.quoteRemove')}
          onClick={onClear}
        >
          <RiCloseLine size={13} aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  )
}

export default ComposerQuote
