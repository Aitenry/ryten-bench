import React from 'react'
import { theme } from '@renderer/ui'
import { RiCheckLine, RiSparkling2Line } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { proposalActionText, type MessageProposalView } from '../../../utils/harness/proposal'

/**
 * Suggestion chips for one assistant reply (`suggest_actions`, plus the legacy `propose_action`).
 *
 * User decision 2026-12-07: suggestions live **under every assistant reply** as up to four
 * clickable chips, not as a prefill bar above the composer. Clicking a chip only inserts its text
 * into the composer; sending stays an explicit user action. The picked state is owned by the page
 * (`activeActionKey`) so editing the composer can clear it and only one chip is marked at a time.
 */

interface ProposalActionsProps {
  proposal: MessageProposalView
  /** Key of the action currently sitting in the composer (`${proposal.key}#${index}`), if any */
  activeActionKey: string | null
  /** Insert the action's text into the composer (never sends) */
  onPick: (actionKey: string, text: string) => void
}

const ProposalActions: React.FC<ProposalActionsProps> = ({ proposal, activeActionKey, onPick }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()

  if (proposal.actions.length === 0) return null

  /**
   * Theme tokens are passed as CSS variables, so the hover / picked rules can live in main.css
   * instead of a component-level style block (inline styles cannot express `:hover`).
   */
  const themeVars = {
    '--proposal-border': token.colorBorder,
    '--proposal-bg': token.colorFillQuaternary,
    '--proposal-text': token.colorText,
    '--proposal-spark': token.colorPrimary,
    '--proposal-hover-border': token.colorPrimary,
    '--proposal-hover-bg': token.colorPrimaryBg,
    '--proposal-divider': token.colorPrimaryBorder,
    '--proposal-picked-text': token.colorPrimaryText
  } as React.CSSProperties

  return (
    <div
      className="harness-proposal-actions"
      role="group"
      aria-label={t('harness.suggestions.groupLabel')}
      style={themeVars}
      data-proposal-actions="1"
    >
      {proposal.actions.map((action, index) => {
        const actionKey = `${proposal.key}#${index}`
        const text = proposalActionText(action)
        const picked = activeActionKey === actionKey
        return (
          <button
            key={actionKey}
            type="button"
            className={`harness-proposal-chip${picked ? ' is-picked' : ''}`}
            title={text}
            aria-label={t('harness.suggestions.ariaLabel', { label: action.label })}
            onClick={() => {
              if (text) onPick(actionKey, text)
            }}
          >
            <RiSparkling2Line size={14} aria-hidden="true" />
            <span className="harness-proposal-chip-label">{action.label}</span>
            {picked ? (
              <span className="harness-proposal-chip-state">
                <RiCheckLine size={12} aria-hidden="true" />
                {t('harness.suggestions.picked')}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

export default ProposalActions
