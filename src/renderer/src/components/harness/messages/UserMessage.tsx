import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { App, Image, Tooltip, theme } from '@renderer/ui'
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
import { useWorkspaceBridge } from '../../../contexts/harness/workspace-bridge'
import {
  formatQuoteLineRange,
  splitMessageSections,
  type QuoteDraft
} from '../../../utils/harness/quote'
import { splitMessageReferences } from '../../../utils/harness/message-refs'
import { fileRefLabel } from '../../../utils/harness/file-ref'
import { uploadStorageName, uploadVirtualPath } from '../../../../../shared/harness/upload-path'
import type { Message } from '../../../types/harness/types'
import type { MessageBlock } from '../../../../../shared/harness/types'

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
  /** Workspace panel bridge: attachment chips open the uploaded copy in the right-hand viewer */
  const bridge = useWorkspaceBridge()
  const [hovered, setHovered] = useState<'edit' | 'delete' | null>(null)
  /**
   * A message carries text and quote sections **in document order** (quotes can sit anywhere
   * between typed text). Split it once per content change: the bubble renders each section in
   * place, so the sent message keeps the order the user had in the composer.
   */
  const sections = useMemo(() => splitMessageSections(message.content), [message.content])
  /**
   * Inline file / folder chips per text section: the composer serializes `@` mentions, so the
   * bubble recognizes the mention / path shapes and gives them the same chip visual as the input
   * box (the label is the file name; the full path stays in the tooltip).
   */
  const sectionParts = useMemo(
    () =>
      sections.map((section) =>
        section.type === 'text' ? splitMessageReferences(section.text) : null
      ),
    [sections]
  )
  /** Draft for in-bubble editing (raw content: quotes are edited as their `>` blocks, so order survives) */
  const [draft, setDraft] = useState(message.content)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  /** Whether the long body is expanded (only meaningful when the body actually overflows) */
  const [expanded, setExpanded] = useState(false)
  /** Whether the body is taller than the collapse cap; measured from the uncapped text itself */
  const [overflowing, setOverflowing] = useState(false)
  /** The uncapped inline body (text + chips + quote tags), measured for the fold cap */
  const contentRef = useRef<HTMLParagraphElement>(null)
  const contentId = useId()

  // Enter edit mode: the draft starts from the raw content (quote blocks included) and focus lands
  // at the end. Editing the raw shape is what preserves the exact order the user wrote.
  useEffect(() => {
    if (!editing) return
    setDraft(message.content)
  }, [editing, message.content])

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
   * Measure the **uncapped** content container (all text and quote sections), not the clipped
   * wrapper: it keeps its full layout height inside the capped box, so resizing the window can
   * add or remove the fold without first expanding it. A ResizeObserver also covers width changes
   * and later font swaps.
   */
  useLayoutEffect(() => {
    if (editing) return
    const el = contentRef.current
    if (!el) return
    const measure = (): void => {
      const height = el.getBoundingClientRect().height
      const next = height > USER_MESSAGE_FOLD_MAX_HEIGHT + 1
      setOverflowing((prev) => (prev === next ? prev : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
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
    onEditSubmit?.(text)
  }

  const imageBlocks = message.blocks.filter((b) => b.type === 'image' && b.image_url)
  const documentBlocks = message.blocks.filter(
    (b): b is MessageBlock & { fileName: string } =>
      b.type === 'document' && typeof b.fileName === 'string' && b.fileName.length > 0
  )
  /**
   * Whether the text bubble is worth rendering.
   *
   * A message that only carries attachments has no words to show, so the empty bubble above them
   * was pure chrome (user report 2026-12-12: "do not show a user bubble when the file is uploaded
   * on its own"). In-bubble editing still needs the bubble because the textarea lives inside it;
   * an abnormal empty message with no attachment keeps the old bubble so it never becomes invisible.
   */
  const hasBodyText = sections.length > 0
  const hasAttachments = imageBlocks.length > 0 || documentBlocks.length > 0
  const showBubble = editing || hasBodyText || !hasAttachments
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
  /** Chip colors for inline file references, matched to the composer chip scale */
  const fileRefChipStyle = {
    '--urf-bg': isDarkMode ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.05)',
    '--urf-border': isDarkMode ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.10)',
    '--urf-text': colorText
  } as React.CSSProperties
  /** Theme values for the clickable document chip; the CSS stays theme-agnostic */
  const attachmentChipStyle = {
    '--ura-bg': token.colorPrimaryBg,
    '--ura-border': token.colorPrimaryBorder,
    '--ura-text': token.colorPrimaryText,
    '--ura-bg-hover': token.colorPrimaryBgHover,
    '--ura-border-hover': token.colorPrimaryBorderHover,
    '--ura-focus': token.colorPrimary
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

  /** Inline file/folder chip, identical to the composer chip's shape and label. */
  const renderFileRefPart = (
    part: Extract<ReturnType<typeof splitMessageReferences>[number], { type: 'fileRef' }>,
    key: React.Key
  ): React.ReactNode => (
    <span
      key={key}
      className="harness-user-fileref"
      data-user-message-fileref
      data-user-message-fileref-directory={part.isDirectory ? 'true' : 'false'}
      title={part.path}
      style={fileRefChipStyle}
    >
      <FileRefIcon isDirectory={part.isDirectory} />
      <span className="harness-user-fileref-label">
        {fileRefLabel(part.path, part.isDirectory)}
      </span>
    </span>
  )

  /**
   * One quote section, rendered as the **same tag style as the composer chip** (user report
   * 2026-12-12: the sent message used large quote cards, which did not match the draft). The tag
   * shows a short label (file name or excerpt) and keeps the full text/source in its tooltip; the
   * quote text itself is still in the stored message/prompt.
   */
  const renderQuoteTag = (quote: QuoteDraft, key: React.Key): React.ReactNode => {
    const source = quote.source
    const fileName =
      source?.kind === 'file' && source.path ? fileRefLabel(source.path, false) : null
    const range = formatQuoteLineRange(source?.startLine, source?.endLine)
    const snippet = quote.text.replace(/\s+/g, ' ').trim()
    const label = fileName || snippet.slice(0, 18) || t('harness.input.quoteTagMessage')
    const title =
      source?.kind === 'file' && source.path
        ? `${source.path}${range ? ` · ${range}` : ''}\n${snippet.slice(0, 300)}`
        : snippet.slice(0, 300)
    return (
      <span
        key={key}
        className="harness-user-fileref harness-user-quote-tag"
        data-user-message-quote
        data-user-message-quote-source={source?.kind ?? 'message'}
        title={title}
        style={fileRefChipStyle}
      >
        <RiDoubleQuotesL size={11} aria-hidden="true" style={{ flex: '0 0 auto', opacity: 0.8 }} />
        <span className="harness-user-fileref-label">{label}</span>
        {range ? <span className="harness-user-quote-range">{range}</span> : null}
      </span>
    )
  }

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
    <div className="flex justify-end harness-message-body" data-user-message>
      {/* min-w-0: flex children default to min-width:auto, so long unbreakable tokens such as
          hashes/URLs push the bubble past the 80% limit */}
      <div className="max-w-[80%] min-w-0">
        {showBubble ? (
          <div
            data-user-message-bubble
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
              /* In-place editing: the raw content lives in the bubble (quotes keep their `>` blocks
                 so their order and placement survive), Enter sends. */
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
                  {/* One inline flow, like the composer: text, file chips and quote tags in the
                      exact order the user had them (the stored blank-line separators are only a
                      transport shape, not content). */}
                  <p
                    ref={contentRef}
                    data-user-message-body
                    className="whitespace-pre-wrap"
                    style={{ margin: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                  >
                    {sections.map((section, index) =>
                      section.type === 'quote'
                        ? renderQuoteTag(section.quote, `quote-${index}`)
                        : (sectionParts[index] ?? []).map((part, partIndex) =>
                            part.type === 'text' ? (
                              <React.Fragment key={`text-${index}-${partIndex}`}>
                                {part.text}
                              </React.Fragment>
                            ) : (
                              renderFileRefPart(part, `fileref-${index}-${partIndex}`)
                            )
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
        ) : null}
        {imageBlocks.length > 0 && (
          <Image.PreviewGroup items={imageBlocks.map((b) => b.image_url!)}>
            <div
              className="flex gap-2 justify-end flex-wrap"
              style={{ marginTop: showBubble ? 8 : 0 }}
            >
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
          <div
            className="flex gap-2 justify-end flex-wrap"
            // Without a bubble the first attachment row sits at the top; a preceding image row
            // still needs the usual gap between rows
            style={{ marginTop: showBubble || imageBlocks.length > 0 ? 8 : 0 }}
          >
            {documentBlocks.map((b, idx) => {
              const fileName = b.fileName
              // Same mapping the main process uses when copying the upload into `/uploads/`, so
              // the chip opens the very file the agent was told to read
              const storageName = uploadStorageName(fileName)
              const virtualPath = storageName ? uploadVirtualPath(storageName) : null
              const openable = Boolean(bridge && virtualPath)
              const openAttachment = (): void => {
                if (!bridge || !virtualPath) return
                bridge.openFile(virtualPath)
              }
              const attachmentLabel = openable
                ? t('harness.userMessage.openAttachment', { name: fileName })
                : fileName
              return (
                <button
                  key={idx}
                  type="button"
                  className="harness-user-attachment"
                  data-user-message-attachment
                  data-user-message-attachment-name={fileName}
                  data-openable={openable ? 'true' : 'false'}
                  aria-label={attachmentLabel}
                  aria-disabled={openable ? undefined : true}
                  title={attachmentLabel}
                  style={attachmentChipStyle}
                  onClick={openable ? openAttachment : undefined}
                >
                  <RiAttachment2 size={14} aria-hidden="true" className="shrink-0" />
                  <span className="harness-user-attachment__label">{fileName}</span>
                </button>
              )
            })}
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
