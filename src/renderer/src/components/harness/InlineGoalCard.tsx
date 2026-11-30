import React, { useCallback, useEffect, useState } from 'react'
import { App, Dropdown, theme, Tooltip } from 'antd'
import type { MenuProps } from 'antd'
import { RiEditLine, RiFlag2Line, RiMore2Fill } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'

import type { GoalView } from '../../../../shared/harness/types'
import { harnessApi } from '../../api/harness'

/**
 * Goal card (inline) — the first layer above the input box.
 *
 * Editing the objective text does not expand inside the card; it reuses the chat input below:
 * - clicking the pencil / `/goal` switches the input into "goal input" mode;
 * - the goal bar is then highlighted and its status reads "editing"; with no goal a "new goal"
 *   hint row is shown instead;
 * - pressing Enter in the input saves the objective and immediately starts a round.
 *
 * The compose controls (the Enter/Esc hint and the rounds limit) belong to this card, not to the
 * chat input: they are goal settings, and keeping them inside the input card made it taller and
 * mixed goal controls with message controls (user request 2026-11-30: "输入框里面的圈中的内容移到上面").
 */
interface InlineGoalCardProps {
  currentTopicId: number | null
  /** Whether the goal input is selected (goal bar highlighted, status switched to editing) */
  selected?: boolean
  /** Lock goal actions while a plan review is pending */
  disabled?: boolean
  /** Edit click: hand the current objective text to the main input */
  onRequestEdit: (objective: string) => void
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
  currentTopicId,
  selected = false,
  disabled = false,
  onRequestEdit,
  roundsLimit = null,
  onRoundsLimitChange
}) => {
  const { token } = theme.useToken()
  const { message } = App.useApp()
  const { t } = useTranslation()

  const [goal, setGoal] = useState<GoalView | null>(null)

  useEffect(() => {
    setGoal(null)
    if (currentTopicId == null) return
    let cancelled = false
    const topicId = currentTopicId
    void harnessApi.harness
      .getGoal(topicId)
      .then((next) => {
        if (!cancelled) setGoal(next)
      })
      .catch(() => {})
    const unsubscribe = harnessApi.harness.onGoalUpdated((data) => {
      if (data.topicId === topicId) setGoal(data.goal)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [currentTopicId])

  /**
   * Rounds limit as a text draft ('' = backend default).
   *
   * A plain controlled input instead of the antd `InputNumber`: the widget inside the goal bar has
   * to look like the rest of the bar (a 20px pill with a 10.5px number), while InputNumber brings
   * its own 24px box and stepper buttons that read as a form control from another screen
   * (user feedback 2026-11-30: "上限轮次的输入框，看起来格格不入…不用组件了"). Keeping the draft as a
   * string also lets "1" be typed before "12" without clamping in between; blur/Enter commits.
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

  const runGoalAction = useCallback(
    async (action: 'pause' | 'resume' | 'complete' | 'clear'): Promise<void> => {
      if (currentTopicId == null) return
      try {
        if (action === 'clear') {
          const result = await harnessApi.harness.clearGoal(currentTopicId)
          if (!result.ok) {
            message.error(result.error ?? t('harness.goalInline.actionFailed'))
            return
          }
          setGoal(null)
        } else {
          const result = await harnessApi.harness.updateGoal({ topicId: currentTopicId, action })
          if (!result.ok) {
            message.error(result.error ?? t('harness.goalInline.actionFailed'))
            return
          }
          setGoal(result.goal ?? null)
        }
      } catch (err) {
        message.error(t('harness.goalInline.actionFailed') + (err as Error).message)
      }
    },
    [currentTopicId, message, t]
  )

  const menuItems = ((): MenuProps['items'] => {
    if (!goal) return []
    const items: MenuProps['items'] = []
    if (goal.phase === 'active') {
      items.push({ key: 'pause', label: t('harness.goalDialog.pause') })
    } else if (goal.phase === 'paused' || goal.phase === 'blocked') {
      items.push({ key: 'resume', label: t('harness.goalDialog.resume') })
    }
    if (goal.phase !== 'complete') {
      items.push({ key: 'complete', label: t('harness.goalDialog.complete') })
    }
    items.push({ type: 'divider' })
    items.push({ key: 'clear', label: t('harness.goalDialog.clear'), danger: true })
    return items
  })()

  /**
   * Compose-only controls (keyboard hint + rounds limit) shown **inline in the goal bar**, on the
   * same line as the goal itself. They belong to the goal, not to the chat input where they used to
   * live (user request 2026-11-30: "输入框里面的圈中的内容移到上面" / "一行显示").
   *
   * The rounds field is a plain input inside a 20px pill so it reads as part of the bar; see the
   * `roundsDraft` comment above for why it is not an antd InputNumber.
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
   * which read as a foreign accent (user feedback 2026-11-30: "这些蓝色样式和整体主题不符合").
   * Only a warning stays colored — blocked is a real semantic state.
   */
  const phaseColor =
    goal.phase === 'blocked' ? token.colorWarning : token.colorTextSecondary
  const blockedTitle = goal.blockedReason
    ? t('harness.goalBar.blocked', {
        code: goal.blockedReason.code,
        message: goal.blockedReason.message
      })
    : undefined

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
      <span className="inline-goal-text" style={{ color: token.colorText }} title={goal.objective}>
        {goal.objective}
      </span>
      <span className="inline-goal-side">
        {goal.roundsStarted > 0 ? (
          <span
            className="inline-goal-rounds"
            style={{ color: token.colorTextTertiary, borderColor: token.colorBorderSecondary }}
          >
            {t('harness.goalInline.rounds', { rounds: goal.roundsStarted })}
          </span>
        ) : null}
        {selected ? (
          <span
            className="inline-goal-status"
            style={{ color: token.colorTextSecondary, borderColor: token.colorBorderSecondary }}
          >
            {t('harness.goalInline.editing')}
          </span>
        ) : (
          <>
            <Tooltip title={blockedTitle}>
              <span
                className="inline-goal-status"
                style={{
                  color: phaseColor,
                  borderColor: phaseColor
                }}
              >
                {t(phaseLabelKeys[goal.phase])}
              </span>
            </Tooltip>
            <Tooltip title={t('harness.goalInline.editTitle')}>
              <button
                type="button"
                className="inline-goal-icon"
                onClick={() => onRequestEdit(goal.objective)}
                style={{ color: token.colorTextSecondary }}
              >
                <RiEditLine size={14} />
              </button>
            </Tooltip>
            <Dropdown
              trigger={['click']}
              menu={{
                items: menuItems,
                onClick: ({ key }) => {
                  if (
                    key === 'pause' ||
                    key === 'resume' ||
                    key === 'complete' ||
                    key === 'clear'
                  ) {
                    void runGoalAction(key)
                  }
                }
              }}
            >
              <button
                type="button"
                className="inline-goal-icon"
                style={{ color: token.colorTextTertiary }}
              >
                <RiMore2Fill size={14} />
              </button>
            </Dropdown>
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
.inline-goal-icon:hover { background: rgba(127,127,127,.14); }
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
