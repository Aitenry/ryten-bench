import React, { useCallback, useEffect, useState } from 'react'
import { App, Popconfirm, theme, Tooltip } from '@renderer/ui'
import { RiCheckLine, RiCloseLine, RiEditLine, RiFlag2Line } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'

import type { GoalView } from '../../../../shared/harness/types'

/**
 * Goal card (inline) — the first layer above the input box.
 *
 * Resting row (user requirements 2026-12-12 / 2026-12-13):
 *   [tag] [phase] [N rounds] objective              [edit] [complete] [close]
 * - the status and round count sit right after the tag, in front of the objective — the bar reads
 *   "goal · state · rounds · wording", and the right cluster is purely actions;
 * - the pencil reopens the objective in the composer, the same edit flow `/goal` starts, so there
 *   is still one editor and one save path (`update_goal` action `edit`);
 * - the check marks the goal complete through the same `update_goal` action the model's tool uses
 *   (the record is kept, automatic continuation stops);
 * - the close icon clears (deletes) the goal, visually consistent with the plan row.
 *
 * While the objective is being edited the action icons step aside and the row becomes
 *   [tag] [editing] [N rounds] objective            [Enter/Esc hint] [round limit]
 *
 * There is no "⋯" overflow menu: the 0.3.3 fix batch added one (GUI-H-02) and it was rejected at
 * once — it hid the edit action behind a generic trigger and mixed live-cycle actions into a status
 * row. Pause / start stay on the composer's primary button (see `resolveComposerPrimaryAction`).
 *
 * The compose controls (the Enter/Esc hint and the rounds limit) belong to this card, not to the
 * chat input: they are goal settings, and keeping them inside the input card made it taller and
 * mixed goal controls with message controls (user request 2026-11-30).
 */
interface InlineGoalCardProps {
  /** Current goal of the conversation (owned by the page so the composer can share it) */
  goal: GoalView | null
  /** Whether the goal input is selected (goal bar highlighted, status switched to editing) */
  selected?: boolean
  /** Lock goal actions while a plan review is pending */
  disabled?: boolean
  /** Close (delete) this goal; resolves with the main process result */
  onClearGoal: () => Promise<{ ok: boolean; error?: string }>
  /** Reopen this goal's objective in the composer (the `/goal` edit flow) */
  onEditGoal?: () => void
  /**
   * Mark the goal complete from the bar's check icon (user request 2026-12-13: an icon between edit
   * and close, no overflow menu). Same goal update IPC as the model-facing tool.
   */
  onCompleteGoal?: () => Promise<{ ok: boolean; error?: string }>
  /** Rounds limit while composing (null = backend default); only rendered in compose mode */
  roundsLimit?: number | null
  onRoundsLimitChange?: (rounds: number | null) => void
}

const phaseLabelKeys = {
  active: 'harness.goalBar.phaseActive',
  paused: 'harness.goalBar.phasePaused',
  blocked: 'harness.goalBar.phaseBlocked',
  complete: 'harness.goalBar.phaseComplete'
} as const

const InlineGoalCard: React.FC<InlineGoalCardProps> = ({
  goal,
  selected = false,
  disabled = false,
  onClearGoal,
  onEditGoal,
  onCompleteGoal,
  roundsLimit = null,
  onRoundsLimitChange
}) => {
  const { token } = theme.useToken()
  const { message } = App.useApp()
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)

  /**
   * Rounds limit as a text draft ('' = backend default).
   *
   * A plain controlled input instead of the antd `InputNumber`: the widget inside the goal bar has
   * to look like the rest of the bar (a 20px pill with a 10.5px number), while InputNumber brings
   * its own 24px box and stepper buttons that read as a form control from another screen
   * (user feedback 2026-11-30). Keeping the draft as a string also lets "1" be typed before "12"
   * without clamping in between; blur/Enter commits.
   */
  const [roundsDraft, setRoundsDraft] = useState(roundsLimit == null ? '' : String(roundsLimit))
  useEffect(() => {
    setRoundsDraft(roundsLimit == null ? '' : String(roundsLimit))
  }, [roundsLimit])

  const commitRounds = useCallback((): void => {
    const digits = roundsDraft.replace(/[^\d]/g, '')
    const next = digits === '' ? null : Math.min(9999, Math.max(1, Number(digits)))
    setRoundsDraft(next == null ? '' : String(next))
    if (next !== roundsLimit) onRoundsLimitChange?.(next)
  }, [onRoundsLimitChange, roundsDraft, roundsLimit])

  const clearGoal = useCallback(async (): Promise<void> => {
    if (disabled || busy) return
    setBusy(true)
    try {
      const result = await onClearGoal()
      if (!result.ok) {
        message.error(result.error ?? t('harness.goalInline.actionFailed'))
        return
      }
    } catch (err) {
      message.error(t('harness.goalInline.actionFailed') + (err as Error).message)
    } finally {
      setBusy(false)
    }
  }, [busy, disabled, message, onClearGoal, t])

  /**
   * "Mark complete" from the bar's check icon: the same goal update IPC the model's `update_goal`
   * tool uses (`action: 'complete'`), so the phase machine stays the single source of truth. The
   * page leaves the editor on success; failures are reported here, next to the icon that produced
   * them.
   */
  const completeGoal = useCallback(async (): Promise<void> => {
    if (disabled || busy || !onCompleteGoal) return
    setBusy(true)
    try {
      const result = await onCompleteGoal()
      if (!result.ok) {
        message.error(result.error ?? t('harness.goalInline.actionFailed'))
        return
      }
    } catch (err) {
      message.error(t('harness.goalInline.actionFailed') + (err as Error).message)
    } finally {
      setBusy(false)
    }
  }, [busy, disabled, message, onCompleteGoal, t])

  /**
   * Compose-only controls (keyboard hint + rounds limit) shown **inline in the goal bar**, on the
   * same line as the goal itself. They belong to the goal, not to the chat input where they used to
   * live (user request 2026-11-30).
   */
  const composeControls = selected ? (
    <span className="inline-goal-compose" style={{ color: token.colorTextTertiary }}>
      <span className="inline-goal-compose-hint">{t('harness.goalInline.composeHint')}</span>
      <span className="inline-goal-rounds-field">
        <span className="inline-goal-rounds-label">{t('harness.goalInline.roundsLimit')}</span>
        <span className="inline-goal-rounds-input">
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            maxLength={4}
            aria-label={t('harness.goalInline.roundsLimit')}
            placeholder={t('harness.goalInline.roundsLimitDefault')}
            value={roundsDraft}
            onChange={(event) =>
              setRoundsDraft(event.target.value.replace(/[^\d]/g, '').slice(0, 4))
            }
            onBlur={commitRounds}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commitRounds()
                // Enter in the composer starts the goal: hand the caret back so the next Enter
                // executes instead of editing the number again
                document
                  .querySelector<HTMLElement>('.harness-input-editor [contenteditable="true"]')
                  ?.focus()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                setRoundsDraft(roundsLimit == null ? '' : String(roundsLimit))
                event.currentTarget.blur()
              }
            }}
          />
        </span>
      </span>
    </span>
  ) : null

  // A blank session has no topic and therefore no goal yet. While the goal input is selected we
  // still show the "new goal" row: /goal must be usable before the first message creates the
  // topic (the topic is created when the goal is submitted).
  if (!goal) {
    if (!selected) return null
    return (
      <div
        className="inline-goal-empty-target"
        style={{ borderColor: token.colorBorder, background: token.colorFillQuaternary }}
      >
        <span
          className="inline-goal-tag"
          style={{ color: token.colorTextSecondary, background: token.colorFillSecondary }}
        >
          <RiFlag2Line size={13} />
          {t('harness.goalInline.newTarget')}
        </span>
        <span className="inline-goal-text" style={{ color: token.colorTextSecondary }}>
          {t('harness.goalInline.newTargetHint')}
        </span>
        {composeControls}
        <style>{goalStyles}</style>
      </div>
    )
  }

  // A finished goal leaves the input stack: after `complete` the record is kept in the database
  // (it can be reviewed / replaced via `/goal`), but a done goal must not keep occupying the
  // composer area. It is still rendered while selected so `/goal` can show the finished objective
  // and prefill the input for a new one.
  if (goal.phase === 'complete' && !selected) return null

  /**
   * Status tones stay monochrome: the app's chrome is neutral (its primary button is white/black on
   * purpose, see ThemeContext), so the goal bar uses text/fill emphasis instead of the antd blue,
   * which read as a foreign accent (user feedback 2026-11-30: "these blue styles do not match the overall theme").
   * Only a warning stays colored — blocked is a real semantic state.
   */
  const phaseColor = goal.phase === 'blocked' ? token.colorWarning : token.colorTextSecondary
  const blockedTitle = goal.blockedReason
    ? t('harness.goalBar.blocked', {
        code: goal.blockedReason.code,
        message: goal.blockedReason.message
      })
    : undefined
  // An active goal that is not armed is not going to continue on its own (stop pressed, process
  // restarted): show it as paused, matching the composer's "start" button.
  const displayPhase =
    goal.phase === 'active' && goal.activation !== 'armed' ? 'paused' : goal.phase

  // Goal-bar actions: edit (pencil) and close (clear). Nothing else lives on the bar — see the
  // component comment for why the overflow menu is gone.
  return (
    <div
      className={`inline-goal${disabled ? ' is-disabled' : ''}`}
      style={{
        borderColor: selected ? token.colorTextQuaternary : token.colorBorderSecondary,
        background: selected ? token.colorFillTertiary : token.colorFillQuaternary
      }}
    >
      <span
        className="inline-goal-tag"
        style={{ color: token.colorTextSecondary, background: token.colorFillSecondary }}
      >
        <RiFlag2Line size={13} />
        {t('harness.goalInline.tag')}
      </span>
      {/* Status and round count sit right after the tag, in front of the objective (user request
          2026-12-13: tag, status, round count order). They describe the goal; the action cluster
          stays on the far right. */}
      {selected ? (
        <span
          className="inline-goal-status"
          style={{ color: token.colorTextSecondary, borderColor: token.colorBorderSecondary }}
        >
          {t('harness.goalInline.editing')}
        </span>
      ) : (
        <Tooltip title={blockedTitle}>
          <span
            className="inline-goal-status"
            style={{
              color: phaseColor,
              borderColor: phaseColor
            }}
          >
            {t(phaseLabelKeys[displayPhase])}
          </span>
        </Tooltip>
      )}
      {goal.roundsStarted > 0 ? (
        <span
          className="inline-goal-rounds"
          style={{ color: token.colorTextTertiary, borderColor: token.colorBorderSecondary }}
        >
          {t('harness.goalInline.rounds', { rounds: goal.roundsStarted })}
        </span>
      ) : null}
      <span className="inline-goal-text" style={{ color: token.colorText }} title={goal.objective}>
        {goal.objective}
      </span>
      <span className="inline-goal-side">
        {!selected && (
          <>
            {/* Reopen the objective in the composer: the bar's edit affordance. */}
            {onEditGoal && (
              <button
                type="button"
                className="inline-goal-icon"
                disabled={disabled || busy}
                onClick={() => onEditGoal()}
                title={t('harness.goalInline.editTitle')}
                aria-label={t('harness.goalInline.editTitle')}
                style={{ color: token.colorTextTertiary }}
              >
                <RiEditLine size={14} />
              </button>
            )}
            {/* Mark complete: a check between edit and close (user request 2026-12-13). The record
                is kept, automatic continuation stops. */}
            {onCompleteGoal && goal.phase !== 'complete' && (
              <button
                type="button"
                className="inline-goal-icon"
                disabled={disabled || busy}
                onClick={() => void completeGoal()}
                title={t('harness.goalInline.completeHint')}
                aria-label={t('harness.goalInline.complete')}
                style={{ color: token.colorTextTertiary }}
              >
                <RiCheckLine size={14} />
              </button>
            )}
            {/* Clear (delete) the goal, visually identical to the plan row's exit icon. */}
            <Popconfirm
              title={t('harness.goalDialog.clearConfirmTitle')}
              description={t('harness.goalDialog.clearConfirmBody')}
              okText={t('harness.goalDialog.clearConfirmOk')}
              cancelText={t('harness.goalDialog.cancel')}
              okButtonProps={{ danger: true }}
              disabled={disabled || busy}
              onConfirm={() => void clearGoal()}
            >
              <button
                type="button"
                className="inline-goal-icon"
                disabled={disabled || busy}
                title={t('harness.goalInline.closeTitle')}
                aria-label={t('harness.goalInline.closeTitle')}
                style={{ color: token.colorTextTertiary }}
              >
                <RiCloseLine size={14} />
              </button>
            </Popconfirm>
          </>
        )}
        {composeControls}
      </span>
      <style>{goalStyles}</style>
    </div>
  )
}

const goalStyles = `
.inline-goal { display: flex; align-items: center; gap: 9px; margin-bottom: 8px; min-height: 38px; padding: 0 7px 0 10px; border: 1px solid; border-radius: 12px; transition: border-color .18s ease, box-shadow .18s ease, background .18s ease; }
.inline-goal-tag { display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 23px; padding: 0 8px; border-radius: 7px; font-size: 11px; font-weight: 600; flex: 0 0 auto; white-space: nowrap; line-height: 1; }
.inline-goal-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.8px; line-height: 1.45; }
.inline-goal-side { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.inline-goal-rounds { display: inline-flex; align-items: center; justify-content: center; height: 19px; padding: 0 7px; border: 1px solid; border-radius: 6px; font-size: 10px; white-space: nowrap; line-height: 1; flex: 0 0 auto; }
.inline-goal-status { display: inline-flex; align-items: center; justify-content: center; height: 19px; padding: 0 7px; border: 1px solid; border-radius: 6px; font-size: 10px; white-space: nowrap; line-height: 1; flex: 0 0 auto; }
.inline-goal-icon { width: 24px; height: 24px; border: 0; border-radius: 7px; background: transparent; display: grid; place-items: center; cursor: pointer; padding: 0; }
.inline-goal-icon:hover:not(:disabled) { background: rgba(127,127,127,.14); }
.inline-goal-icon:disabled { opacity: .5; cursor: default; }
.inline-goal.is-disabled { opacity: .55; pointer-events: none; }
.inline-goal-empty-target { display: flex; align-items: center; gap: 9px; margin-bottom: 8px; min-height: 38px; padding: 0 9px 0 10px; border: 1px dashed; border-radius: 12px; }
.inline-goal-empty-hint { margin-left: auto; font-size: 10.5px; white-space: nowrap; }
.inline-goal-compose { display: inline-flex; align-items: center; gap: 9px; flex: 0 0 auto; margin-left: auto; white-space: nowrap; font-size: 10px; }
.inline-goal-side .inline-goal-compose { margin-left: 2px; }
.inline-goal-compose-hint { white-space: nowrap; }
.inline-goal-rounds-field { display: inline-flex; align-items: center; gap: 6px; font-size: 10px; flex: 0 0 auto; }
.inline-goal-rounds-label { white-space: nowrap; opacity: .85; }
.inline-goal-rounds-input { display: inline-flex; align-items: center; justify-content: center; height: 20px; padding: 0 5px; border: 1px solid rgba(127,127,127,.32); border-radius: 6px; background: rgba(127,127,127,.06); transition: border-color .15s ease, background .15s ease; }
.inline-goal-rounds-input:hover { border-color: rgba(127,127,127,.55); }
.inline-goal-rounds-input:focus-within { border-color: rgba(127,127,127,.72); background: rgba(127,127,127,.14); }
.inline-goal-rounds-input input { width: 52px; padding: 0; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; font-size: 10.5px; line-height: 1; text-align: center; font-variant-numeric: tabular-nums; }
.inline-goal-rounds-input input::placeholder { color: inherit; opacity: .6; }
`

export default InlineGoalCard
