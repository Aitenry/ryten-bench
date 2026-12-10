import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { App, Image, Tag, Tooltip, theme } from 'antd'
import {
  RiArrowDownSLine,
  RiArrowUpSLine,
  RiAttachment2,
  RiPencilLine,
  RiDeleteBin6Line,
  RiDoubleQuotesL
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import GoalRoundBanner from './GoalRoundBanner'
import FileRefIcon from '../FileRefIcon'
import { composeQuotedMessage, formatQuoteLineRange, splitQuotedMessage } from '../../../utils/harness/quote'
import { splitMessageReferences } from '../../../utils/harness/message-refs'
import type { Message } from '../../../types/harness/types'

/**
 * Collapsed height of a long user prompt (px) and the fade that hints at the hidden part.
 *
 * The 320px cap matches the existing task-segment fold height, so one screen does not use two
 * different "long content" thresholds. The 56px fade only softens the clipped edge; the control
 * itself lives below the capped box and never covers the text.
 */
const USER_MESSAGE_FOLD_MAX_HEIGHT = 320
const USER_MESSAGE_FOLD_FADE = 56
const USER_MESSAGE_FOLD_MASK = `linear-gradient(to bottom, #000 0, #000 calc(100% - ${USER_MESSAGE_FOLD_FADE}px), transparent 100%)`

interface UserMessageProps {
  message: Message
  isDarkMode: boolean
  colorText: string
  colorTextSecondary: string
  colorBorderSecondary: string
  /**
   * This question has no corresponding reply (the next message is not an assistant message, or it
   * is itself the last one).
   *
   * Typical cases for such an orphan question: the stream failed/was aborted on send, or a database
   * incident left only the question behind. In that case there is no actionable entry point after
   * the bubble and the user can only stare at it — so add "edit / delete" for it.
   */
  orphan?: boolean
  /** Editing this question **inside the bubble** */
  editing?: boolean
  /** Read-only (archived session): no "edit / delete" entry even for orphan questions */
  readOnly?: boolean
  /** Enter edit mode */
  onEdit?: () => void
  /** Enter inside the bubble submits (content replaces this question in place; no new user bubble) */
  onEditSubmit?: (content: string) => void
  /** Esc / cancel editing */
  onEditCancel?: () => void
  /** Click delete (after confirmation the parent removes the DB row and the UI message); the
   * promise is awaited so a failed delete does not close the dialog as if it succeeded */
  onDelete?: () => Promise<void>
}

const UserMessage: React.FC<UserMessageProps> = ({
  message,
  isDarkMode,
  colorText,
  colorTextSecondary,
  colorBorderSecondary,
  orphan = false,
  editing = false,
  readOnly = false,
  onEdit,
  onEditSubmit,
  onEditCancel,
  onDelete
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { modal } = App.useApp()
  const [hovered, setHovered] = useState<'edit' | 'delete' | null>(null)
  /**
   * A message may carry a quote block in front of the typed question (see
   * utils/harness/quote). Split it once per content change: the bubble renders the quote in its
   * own styled block, and in-bubble editing edits only the question (the quote stays read-only,
   * so its `>` markers are never shown to the user).
   */
  const quoted = useMemo(() => splitQuotedMessage(message.content), [message.content])
  /**
   * Inline file / folder chips: the composer serializes `@` references as plain paths, so the
   * bubble recognizes those path shapes and gives them the same chip visual as the input box.
   */
  const bodyParts = useMemo(() => splitMessageReferences(quoted.body), [quoted.body])
  /** Draft for in-bubble editing */
  const [draft, setDraft] = useState(quoted.body)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  /** Whether the long body is expanded (only meaningful when the body actually overflows) */
  const [expanded, setExpanded] = useState(false)
  /** Whether the body is taller than the collapse cap; measured from the uncapped text itself */
  const [overflowing, setOverflowing] = useState(false)
  /** The body paragraph (measured for the fold cap) */
  const contentRef = useRef<HTMLParagraphElement>(null)
  /** The quote block above the body, measured together with the body so a long quote also folds */
  const quoteRef = useRef<HTMLDivElement>(null)
  const contentId = useId()

  // Enter edit mode: the draft starts from the current body and focus lands at the end (matches the
  // "keep editing where I left off" intuition). The quoted part is not editable here.
  useEffect(() => {
    if (!editing) return
    setDraft(quoted.body)
  }, [editing, quoted.body])

  // Textarea height adapts to content (the bubble must not grow a scrollbar)
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft, editing])

  useEffect(() => {
    if (!editing) return
    const el = textareaRef.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editing])

  /**
   * Measure the **uncapped** body paragraph (plus the quote block above it), not the clipped
   * wrapper: both keep their full layout height inside the capped box, so resizing the window can
   * add or remove the fold without first expanding it. A ResizeObserver also covers width changes
   * and later font swaps.
   */
  useLayoutEffect(() => {
    if (editing) return
    const el = contentRef.current
    if (!el) return
    const measure = (): void => {
      const bodyHeight = el.getBoundingClientRect().height
      const quoteHeight = quoteRef.current?.getBoundingClientRect().height ?? 0
      const next = bodyHeight + quoteHeight > USER_MESSAGE_FOLD_MAX_HEIGHT + 1
      setOverflowing((prev) => (prev === next ? prev : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    const quote = quoteRef.current
    if (quote) observer.observe(quote)
    return () => observer.disconnect()
  }, [message.content, editing])

  /** A body that no longer overflows must return to the default (collapsed) state */
  useEffect(() => {
    if (!overflowing) setExpanded(false)
  }, [overflowing])

  /**
   * In-bubble keyboard convention: Enter sends, Shift+Enter inserts a newline, Esc cancels.
   * Enter while an IME is composing must not send (very easy to trigger by accident in Chinese).
   */
  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onEditCancel?.()
      return
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    if (e.nativeEvent.isComposing) return
    e.preventDefault()
    const text = draft.trim()
    if (!text) return
    onEditSubmit?.(composeQuotedMessage(text, quoted.quote))
  }

  const imageBlocks = message.blocks.filter((b) => b.type === 'image' && b.image_url)
  const documentBlocks = message.blocks.filter((b) => b.type === 'document' && b.fileName)
  // Goal auto-continuation round: rendered as a centered auto-run banner (not a normal user bubble)
  const goalRoundBlock = message.blocks.find((b) => b.type === 'goalRound')

  if (goalRoundBlock) {
    /* Continuation banner for a single round / unmerged rounds: same component as the batch banner
       (shrinkable in narrow windows, single-line ellipsis) */
    return (
      <GoalRoundBanner
        current={goalRoundBlock.round ?? 1}
        objective={goalRoundBlock.objective ?? ''}
        colorTextSecondary={colorTextSecondary}
        colorBorderSecondary={colorBorderSecondary}
      />
    )
  }

  /** Whether the fold control exists for this body (editing always shows the complete draft) */
  const foldable = !editing && overflowing
  /** Only the capped state gets the fade; the expanded body is clean text */
  const folded = foldable && !expanded
  /**
   * Quoted context above the question. Rendered from the parsed quote (never from the raw `>`
   * markers), with a vertical rule instead of a bubble so it reads as "excerpt", not as part of
   * what the user wrote. A file quote also shows its address + line range (the same source line the
   * model received); the full path stays in the title so a narrow bubble does not overflow.
   */
  const quoteSource = quoted.quote?.source
  const quoteFilePath =
    quoteSource?.kind === 'file' && quoteSource.path
      ? quoteSource.path
          .replace(/\\/g, '/')
          .split('/')
          .filter(Boolean)
          .slice(-3)
          .join('/')
      : null
  const quoteRange = formatQuoteLineRange(quoteSource?.startLine, quoteSource?.endLine)
  const quotedBlock = quoted.quote ? (
    <div
      ref={quoteRef}
      data-user-message-quote
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 6,
        marginBottom: quoted.body ? 8 : 0,
        padding: '6px 9px',
        borderRadius: '0 8px 8px 0',
        borderLeft: `2px solid ${token.colorTextQuaternary}`,
        background: isDarkMode ? 'rgba(255, 255, 255, 0.055)' : 'rgba(0, 0, 0, 0.04)',
        color: colorTextSecondary
      }}
    >
      <RiDoubleQuotesL
        size={12}
        aria-hidden="true"
        style={{ flex: '0 0 auto', marginTop: 3, color: token.colorTextTertiary }}
      />
      <div style={{ minWidth: 0 }}>
        {quoteFilePath ? (
          <div
            data-user-message-quote-source
            title={quoteSource?.path}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginBottom: 2,
              fontSize: 11,
              lineHeight: '15px',
              color: token.colorTextTertiary
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {quoteFilePath}
            </span>
            {quoteRange ? (
              <span style={{ flex: '0 0 auto', fontVariantNumeric: 'tabular-nums' }}>
                {quoteRange}
              </span>
            ) : null}
          </div>
        ) : null}
        <p
          className="whitespace-pre-wrap"
          style={{ margin: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}
        >
          {quoted.quote.text}
        </p>
      </div>
    </div>
  ) : null
  /** Chip colors for inline file references, matched to the composer chip scale */
  const fileRefChipStyle = {
    '--urf-bg': isDarkMode ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.05)',
    '--urf-border': isDarkMode ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.10)',
    '--urf-text': colorText
  } as React.CSSProperties
  /** Theme values for the fold control; kept on the button so the CSS stays theme-agnostic */
  const foldButtonStyle = {
    '--user-fold-bg': isDarkMode ? 'rgba(255, 255, 255, 0.055)' : 'rgba(0, 0, 0, 0.035)',
    '--user-fold-bg-hover': isDarkMode ? 'rgba(255, 255, 255, 0.11)' : 'rgba(0, 0, 0, 0.07)',
    '--user-fold-border': isDarkMode ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.09)',
    '--user-fold-border-hover': isDarkMode ? 'rgba(255, 255, 255, 0.18)' : 'rgba(0, 0, 0, 0.16)',
    '--user-fold-text': isDarkMode ? 'rgba(255, 255, 255, 0.64)' : 'rgba(0, 0, 0, 0.54)',
    '--user-fold-text-hover': colorText,
    '--user-fold-focus': token.colorPrimary
  } as React.CSSProperties

  /** Action buttons for an orphan question: same as the assistant message action bar (icon + Tooltip, background darkens on hover) */
  const actionButton = (
    kind: 'edit' | 'delete',
    icon: React.ReactNode,
    title: string,
    onClick: () => void
  ): React.ReactNode => {
    const active = hovered === kind
    return (
      /* Aligned with the assistant message action bar (tooltipCommon in MessageActions): both pop
         downward so they never cover the question text the user just finished typing */
      <Tooltip title={title} placement="bottom">
        <button
          type="button"
          aria-label={title}
          onClick={onClick}
          onMouseEnter={() => setHovered(kind)}
          onMouseLeave={() => setHovered(null)}
          className="p-1 rounded-md transition-colors"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            background: active ? token.colorFillTertiary : 'transparent',
            color: kind === 'delete' && active ? token.colorError : token.colorTextTertiary
          }}
        >
          {icon}
        </button>
      </Tooltip>
    )
  }

  return (
    <div className="flex justify-end harness-message-body">
      {/* min-w-0: flex children default to min-width:auto, so long unbreakable tokens such as
          hashes/URLs push the bubble past the 80% limit */}
      <div className="max-w-[80%] min-w-0">
        <div
          style={{
            /* User bubble: neutral dark gray (style specified by the user on 2026-11-19 as
                rgb(60 60 60) / rgba(255,255,255,.85)), replacing the old blue bubble; the light
                theme uses the corresponding neutral light gray so no jarring blue block appears. */
            background: isDarkMode ? 'rgb(60 60 60)' : token.colorFillSecondary,
            color: colorText,
            // Editing: add a primary-colored outline to make "editing this question" obvious
            boxShadow: editing ? `0 0 0 1.5px ${token.colorPrimary}` : undefined
          }}
          className="px-5 py-3 rounded-2xl rounded-br-sm"
        >
          {editing ? (
            /* In-place editing: the input lives inside the bubble (not the chat input), Enter sends.
               The quote stays visible above it (read-only) and is put back on submit. */
            <>
              {quotedBlock}
              <textarea
                ref={textareaRef}
                value={draft}
                rows={1}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleEditorKeyDown}
                className="whitespace-pre-wrap"
                style={{
                  display: 'block',
                  width: '100%',
                  minWidth: 240,
                  margin: 0,
                  padding: 0,
                  border: 'none',
                  outline: 'none',
                  resize: 'none',
                  overflow: 'hidden',
                  background: 'transparent',
                  color: 'inherit',
                  font: 'inherit',
                  lineHeight: 'inherit',
                  caretColor: token.colorPrimary,
                  overflowWrap: 'anywhere',
                  wordBreak: 'break-word'
                }}
              />
            </>
          ) : (
            <>
              <div
                id={contentId}
                data-user-message-content
                style={{
                  maxHeight: folded ? USER_MESSAGE_FOLD_MAX_HEIGHT : undefined,
                  overflow: folded ? 'hidden' : undefined,
                  // Fade the clipped edge instead of ending on a hard half-line; a mask works for
                  // both theme backgrounds without guessing the bubble color.
                  WebkitMaskImage: folded ? USER_MESSAGE_FOLD_MASK : undefined,
                  maskImage: folded ? USER_MESSAGE_FOLD_MASK : undefined
                }}
              >
                {quotedBlock}
                <p
                  ref={contentRef}
                  data-user-message-body
                  className="whitespace-pre-wrap"
                  style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                >
                  {bodyParts.map((part, index) =>
                    part.type === 'text' ? (
                      <React.Fragment key={`text-${index}`}>{part.text}</React.Fragment>
                    ) : (
                      <span
                        key={`fileref-${index}`}
                        className="harness-user-fileref"
                        data-user-message-fileref
                        data-user-message-fileref-directory={part.isDirectory ? 'true' : 'false'}
                        title={part.path}
                        style={fileRefChipStyle}
                      >
                        <FileRefIcon isDirectory={part.isDirectory} />
                        <span className="harness-user-fileref-label">{part.path}</span>
                      </span>
                    )
                  )}
                </p>
              </div>
              {foldable ? (
                <div className="harness-user-fold">
                  <button
                    type="button"
                    className="harness-user-fold__button"
                    data-user-message-fold
                    data-folded={folded ? 'true' : 'false'}
                    aria-expanded={expanded}
                    aria-controls={contentId}
                    onClick={() => setExpanded((prev) => !prev)}
                    style={foldButtonStyle}
                  >
                    <span>
                      {folded
                        ? t('harness.userMessage.foldExpand')
                        : t('harness.userMessage.foldCollapse')}
                    </span>
                    {folded ? (
                      <RiArrowDownSLine size={13} aria-hidden="true" />
                    ) : (
                      <RiArrowUpSLine size={13} aria-hidden="true" />
                    )}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
        {imageBlocks.length > 0 && (
          <Image.PreviewGroup items={imageBlocks.map((b) => b.image_url!)}>
            <div className="flex gap-2 mt-2 justify-end flex-wrap">
              {imageBlocks.map((b, idx) => (
                <Image
                  key={idx}
                  src={b.image_url}
                  alt={`user-img-${idx}`}
                  className="max-w-[200px] max-h-[200px] object-cover rounded-lg"
                  style={{ border: `1px solid ${colorBorderSecondary}` }}
                  classNames={{ cover: 'rounded-lg' }}
                />
              ))}
            </div>
          </Image.PreviewGroup>
        )}
        {documentBlocks.length > 0 && (
          <div className="flex gap-2 mt-2 justify-end flex-wrap">
            {documentBlocks.map((b, idx) => (
              <Tag
                key={idx}
                color="blue"
                className="px-3 py-1 text-sm rounded-lg"
                style={{ maxWidth: '100%' }}
              >
                <div className="inline-flex items-center py-1 gap-1 min-w-0">
                  <RiAttachment2 size={14} className="shrink-0" />
                  <span style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                    {b.fileName}
                  </span>
                </div>
              </Tag>
            ))}
          </div>
        )}

        {/* Only for orphan questions (no reply): status text + edit / delete; while editing it
            turns into the keyboard convention hint */}
        {orphan && !readOnly ? (
          <div
            className="flex items-center justify-end gap-2 mt-1.5"
            style={{ fontSize: 11.5, color: token.colorTextTertiary }}
          >
            {editing ? (
              <span>{t('harness.userMessage.editHint')}</span>
            ) : (
              <>
                <span>{t('harness.userMessage.noReply')}</span>
                {actionButton(
                  'edit',
                  <RiPencilLine size={14} />,
                  t('harness.userMessage.edit'),
                  () => onEdit?.()
                )}
                {actionButton(
                  'delete',
                  <RiDeleteBin6Line size={14} />,
                  t('harness.userMessage.deleteOrphan'),
                  () =>
                    modal.confirm({
                      title: t('harness.userMessage.deleteOrphanTitle'),
                      content: t('harness.userMessage.deleteOrphanContent'),
                      okText: t('common.action.delete'),
                      cancelText: t('common.action.cancel'),
                      okButtonProps: { danger: true },
                      onOk: () => onDelete?.()
                    })
                )}
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default UserMessage
