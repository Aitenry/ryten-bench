import React, { useEffect, useMemo, useState } from 'react'
import { theme } from '@renderer/ui'
import { RiQuestionAnswerLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type { PendingQuestionView } from '../../../../shared/harness/types'
import {
  QUESTION_OTHER_VALUE,
  buildQuestionAnswers,
  canSubmitAllQuestions,
  canSubmitQuestion,
  questionHasChoices,
  type QuestionDraft
} from '../../utils/harness/question'

/**
 * Inline panel inside the input area for ask_user_question (replaces the old dialog, user
 * requirement 2026-11-27).
 *
 * Semantics:
 * - No separate window anymore: the panel takes the place of the input box; the question area is
 *   highlighted and options are centered (radio vertically centered with the content on its right);
 * - Submit = answer, then the current turn continues (no new message);
 * - Cancel = does **not** terminate the turn: the main process is told to settle the pending
 *   question as cancelled, the panel disappears immediately and the input is restored, and the
 *   model continues after receiving "user cancelled the answer"; no cancel notice bar is shown;
 * - Multiple questions are asked one at a time (prev / next / submit); a single question submits
 *   directly.
 *
 * Pure logic (handling of "other", answer folding, submit checks) lives in
 * utils/harness/question.ts and has its own unit tests.
 */

interface AskQuestionPanelProps {
  pending: PendingQuestionView
  submitting: boolean
  onSubmit: (answers: ReturnType<typeof buildQuestionAnswers>) => void
  onCancel: () => void
}

const AskQuestionPanel: React.FC<AskQuestionPanelProps> = ({
  pending,
  submitting,
  onSubmit,
  onCancel
}) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const questions = pending.questions
  const [step, setStep] = useState(0)
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({})

  // A new batch of questions (new requestId) → back to the first question, clear drafts
  useEffect(() => {
    setStep(0)
    setDrafts({})
  }, [pending.requestId])

  const currentIndex = Math.min(step, Math.max(0, questions.length - 1))
  const question = questions[currentIndex]
  const draft = question ? drafts[question.id] : undefined
  const hasChoices = question ? questionHasChoices(question) : false
  const choseOther = Boolean(draft?.selected.includes(QUESTION_OTHER_VALUE))
  const skippedCurrent = Boolean(draft?.skipped)
  const canSubmitCurrent = question ? canSubmitQuestion(question, draft) : false
  const canSubmitAll = canSubmitAllQuestions(questions, drafts)
  const isLast = currentIndex >= questions.length - 1

  const updateDraft = (id: string, patch: Partial<QuestionDraft>): void => {
    setDrafts((prev) => ({
      ...prev,
      [id]: { selected: prev[id]?.selected ?? [], custom: prev[id]?.custom, ...patch }
    }))
  }

  const toggleMulti = (id: string, label: string): void => {
    const current = drafts[id]?.selected ?? []
    updateDraft(id, {
      skipped: false,
      selected: current.includes(label)
        ? current.filter((item) => item !== label)
        : [...current, label]
    })
  }

  const goNext = (): void => {
    if (!isLast && canSubmitCurrent) setStep((prev) => Math.min(prev + 1, questions.length - 1))
  }

  /** Skip the current question: mark it skipped, advance, and submit automatically when it was the last one */
  const skipCurrent = (): void => {
    if (!question || submitting) return
    const nextDrafts: Record<string, QuestionDraft> = {
      ...drafts,
      [question.id]: { selected: [], custom: undefined, skipped: true }
    }
    setDrafts(nextDrafts)
    if (!isLast) {
      setStep((prev) => Math.min(prev + 1, questions.length - 1))
      return
    }
    if (canSubmitAllQuestions(questions, nextDrafts)) {
      onSubmit(buildQuestionAnswers(questions, nextDrafts))
    }
  }

  const progressText = useMemo(() => {
    if (questions.length <= 1) return t('harness.askQuestion.singleHint')
    return t('harness.askQuestion.progress', {
      current: currentIndex + 1,
      total: questions.length
    })
  }, [currentIndex, questions.length, t])

  if (!question) return null

  return (
    <div className="ask-inline-wrap" data-ask-panel="1">
      <div
        className="ask-inline"
        style={{
          borderColor: 'var(--rb-accent-blue-border)',
          background: `linear-gradient(180deg, var(--rb-accent-blue-bg), ${token.colorBgElevated} 40%)`
        }}
      >
        <div className="ask-inline-head">
          <span
            className="ask-inline-icon"
            style={{ color: 'var(--rb-accent-blue)', background: 'var(--rb-accent-blue-bg)' }}
          >
            <RiQuestionAnswerLine size={15} />
          </span>
          <span className="ask-inline-title" style={{ color: token.colorText }}>
            {t('harness.askQuestion.headerTitle')}
          </span>
          <span className="ask-inline-progress" style={{ color: token.colorTextTertiary }}>
            {progressText}
          </span>
          {questions.length > 1 ? (
            <span className="ask-inline-dots" aria-hidden="true">
              {questions.map((item, index) => (
                <span
                  key={item.id}
                  className={`ask-inline-dot${index === currentIndex ? ' is-active' : ''}`}
                />
              ))}
            </span>
          ) : null}
        </div>

        <div
          className="ask-inline-question"
          style={{ color: token.colorText }}
          data-ask-question={question.id}
        >
          {question.header ? (
            <span style={{ color: token.colorTextSecondary }}>{question.header} · </span>
          ) : null}
          {question.question}
        </div>

        {hasChoices ? (
          <div className="ask-inline-options">
            {question.options!.map((option, optionIndex) => {
              const label = option.label
              const checked = draft?.selected.includes(label) ?? false
              return (
                <button
                  key={`${label}-${optionIndex}`}
                  type="button"
                  data-ask-option={label}
                  onClick={() =>
                    question.multi_select
                      ? toggleMulti(question.id, label)
                      : updateDraft(question.id, { selected: [label], skipped: false })
                  }
                  className={`ask-inline-opt${checked ? ' is-selected' : ''}`}
                  style={{
                    borderColor: checked
                      ? 'var(--rb-accent-blue-border)'
                      : token.colorBorderSecondary,
                    background: checked ? 'var(--rb-accent-blue-bg)' : token.colorBgContainer
                  }}
                >
                  <span
                    className={`ask-inline-radio${question.multi_select ? ' is-multi' : ''}${checked ? ' is-checked' : ''}`}
                    style={{ borderColor: checked ? 'var(--rb-accent-blue)' : token.colorBorder }}
                  />
                  <span className="ask-inline-opt-text">
                    <span style={{ color: token.colorText }}>{label}</span>
                    {option.description ? (
                      <span style={{ color: token.colorTextTertiary }}>{option.description}</span>
                    ) : null}
                  </span>
                </button>
              )
            })}
            <button
              type="button"
              data-ask-option={QUESTION_OTHER_VALUE}
              onClick={() =>
                question.multi_select
                  ? toggleMulti(question.id, QUESTION_OTHER_VALUE)
                  : updateDraft(question.id, {
                      selected: [QUESTION_OTHER_VALUE],
                      skipped: false
                    })
              }
              className={`ask-inline-opt${choseOther ? ' is-selected' : ''}`}
              style={{
                borderColor: choseOther
                  ? 'var(--rb-accent-blue-border)'
                  : token.colorBorderSecondary,
                background: choseOther ? 'var(--rb-accent-blue-bg)' : token.colorBgContainer
              }}
            >
              <span
                className={`ask-inline-radio${question.multi_select ? ' is-multi' : ''}${choseOther ? ' is-checked' : ''}`}
                style={{
                  borderColor: choseOther ? 'var(--rb-accent-blue)' : token.colorBorder
                }}
              />
              <span className="ask-inline-opt-text">
                <span style={{ color: token.colorText }}>
                  {t('harness.askQuestion.otherOption')}
                </span>
              </span>
            </button>
            {choseOther ? (
              <textarea
                data-ask-custom="1"
                autoFocus
                rows={2}
                placeholder={t('harness.askQuestion.customPlaceholder')}
                value={draft?.custom ?? ''}
                onChange={(event) =>
                  updateDraft(question.id, { custom: event.target.value, skipped: false })
                }
                className="custom-scrollbar"
                style={{
                  borderColor: token.colorBorderSecondary,
                  color: token.colorText,
                  background: token.colorBgContainer
                }}
              />
            ) : null}
          </div>
        ) : (
          <textarea
            data-ask-custom="1"
            autoFocus
            rows={2}
            placeholder={t('harness.askQuestion.customPlaceholder')}
            value={draft?.custom ?? ''}
            onChange={(event) =>
              updateDraft(question.id, { custom: event.target.value, skipped: false })
            }
            className="custom-scrollbar"
            style={{
              borderColor: token.colorBorderSecondary,
              color: token.colorText,
              background: token.colorBgContainer
            }}
          />
        )}

        <div className="ask-inline-foot" style={{ borderTopColor: token.colorBorderSecondary }}>
          <button
            type="button"
            className="ask-inline-btn is-plain"
            data-ask-cancel="1"
            disabled={submitting}
            onClick={onCancel}
            title={t('harness.askQuestion.cancelHint')}
          >
            {t('harness.askQuestion.cancelText')}
          </button>
          <span className="ask-inline-hint" style={{ color: token.colorTextTertiary }}>
            {canSubmitCurrent
              ? skippedCurrent
                ? t('harness.askQuestion.skipped')
                : t('harness.askQuestion.cancelHint')
              : t('harness.askQuestion.required')}
          </span>
          <span className="ask-inline-actions">
            {currentIndex > 0 ? (
              <button
                type="button"
                className="ask-inline-btn"
                data-ask-prev="1"
                disabled={submitting}
                onClick={() => setStep((prev) => Math.max(0, prev - 1))}
              >
                {t('harness.askQuestion.prev')}
              </button>
            ) : null}
            <button
              type="button"
              className="ask-inline-btn"
              data-ask-skip="1"
              disabled={submitting}
              onClick={skipCurrent}
            >
              {t('harness.askQuestion.skip')}
            </button>
            {isLast ? (
              <button
                type="button"
                className="ask-inline-btn is-primary"
                data-ask-submit="1"
                disabled={submitting || !canSubmitAll}
                onClick={() => onSubmit(buildQuestionAnswers(questions, drafts))}
              >
                {t('harness.askQuestion.okText')}
              </button>
            ) : (
              <button
                type="button"
                className="ask-inline-btn is-primary"
                data-ask-next="1"
                disabled={submitting || !canSubmitCurrent}
                onClick={goNext}
              >
                {t('harness.askQuestion.next')}
              </button>
            )}
          </span>
        </div>
      </div>
      <style>{askInlineStyles}</style>
    </div>
  )
}

const askInlineStyles = `
.ask-inline-wrap { position: relative; }
.ask-inline { display: flex; flex-direction: column; border: 1px solid; border-radius: 16px; padding: 13px 15px 12px; box-shadow: 0 12px 30px color-mix(in srgb, var(--rb-accent-blue) 8%, transparent); }
.ask-inline-head { display: flex; align-items: center; gap: 8px; }
.ask-inline-icon { width: 26px; height: 26px; border-radius: 9px; display: grid; place-items: center; flex: 0 0 auto; }
.ask-inline-title { font-size: 13px; font-weight: 600; }
.ask-inline-progress { font-size: 10.5px; }
.ask-inline-dots { margin-left: auto; display: inline-flex; align-items: center; gap: 5px; }
.ask-inline-dot { width: 6px; height: 6px; border-radius: 50%; background: rgba(127,127,127,.28); }
.ask-inline-dot.is-active { width: 14px; border-radius: 4px; background: var(--rb-accent-blue); }
.ask-inline-question { margin-top: 10px; font-size: 12.5px; font-weight: 500; line-height: 1.6; }
.ask-inline-options { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.ask-inline-opt { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; border: 1px solid; border-radius: 10px; padding: 8px 11px; cursor: pointer; font: inherit; }
.ask-inline-opt:hover { opacity: .92; }
.ask-inline-radio { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid; flex: 0 0 auto; position: relative; }
.ask-inline-radio.is-multi { border-radius: 4px; }
.ask-inline-radio.is-checked::after { content: ""; position: absolute; inset: 2.5px; border-radius: inherit; background: var(--rb-accent-blue); }
.ask-inline-opt-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.ask-inline-opt-text > span:first-child { font-size: 12px; }
.ask-inline-opt-text > span:last-child:not(:first-child) { font-size: 10.5px; }
.ask-inline-options textarea { width: 100%; resize: vertical; min-height: 54px; border: 1px solid; border-radius: 9px; padding: 8px 10px; font: inherit; font-size: 12px; line-height: 1.55; outline: none; }
.ask-inline-wrap > .ask-inline > textarea { width: 100%; margin-top: 8px; resize: vertical; min-height: 54px; border: 1px solid; border-radius: 9px; padding: 8px 10px; font: inherit; font-size: 12px; line-height: 1.55; outline: none; }
.ask-inline-foot { display: flex; align-items: center; gap: 10px; margin-top: 10px; padding-top: 9px; border-top: 1px solid; }
.ask-inline-hint { flex: 1; min-width: 0; font-size: 10px; line-height: 1.5; }
.ask-inline-actions { display: inline-flex; align-items: center; gap: 7px; margin-left: auto; }
.ask-inline-btn { height: 28px; padding: 0 12px; border-radius: 7px; border: 1px solid rgba(127,127,127,.35); background: transparent; font-family: inherit; font-size: 11.5px; cursor: pointer; color: inherit; }
.ask-inline-btn.is-primary { background: #1f2329; border-color: #1f2329; color: #fff; font-weight: 600; }
.ask-inline-btn.is-plain { color: #595f6b; }
.ask-inline-btn:disabled { opacity: .5; cursor: default; }
`

export default AskQuestionPanel
