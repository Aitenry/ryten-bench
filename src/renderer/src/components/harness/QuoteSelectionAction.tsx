import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from '@renderer/i18n'
import {
  computeQuoteButtonPosition,
  normalizeQuoteText
} from '../../utils/harness/quote'
import QuoteTextButton, {
  QUOTE_TEXT_BUTTON_HEIGHT,
  QUOTE_TEXT_BUTTON_WIDTH
} from './QuoteTextButton'

interface QuoteSelectionActionProps {
  /**
   * Message area root. The action only appears for a selection whose common ancestor is inside
   * this element, so selections in the composer, the sidebar or the right-hand panels never show
   * it.
   */
  containerRef: React.RefObject<HTMLElement | null>
  /** The selected text, normalized and bounded, is handed to the page (which owns the composer). */
  onQuote: (text: string) => void
}

interface ActionState {
  text: string
  top: number
  left: number
}

/**
 * Floating "Quote text" pill for a text selection inside the conversation.
 *
 * Behavior:
 * - selecting text (mouse drag, double click, Shift+arrows) shows one rounded-rectangle pill
 *   (icon + visible "Quote text" label) right above the first selected line, clamped inside the
 *   message area;
 * - clicking it hands the selected text to the composer and clears the selection;
 * - scrolling, resizing, pressing Esc or collapsing the selection hides it.
 *
 * The pill is fixed-positioned and mounted outside the scroll container, so it is never clipped
 * by the message list. It is a real `<button>` (keyboard focusable, aria-label) rather than a
 * mouse-only overlay. The same presentational component renders the file editor's quote pill.
 */
const QuoteSelectionAction: React.FC<QuoteSelectionActionProps> = ({ containerRef, onQuote }) => {
  const { t } = useTranslation()
  const [action, setAction] = useState<ActionState | null>(null)
  const actionRef = useRef<ActionState | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const frameRef = useRef<number | null>(null)
  actionRef.current = action

  const hide = useCallback((): void => {
    if (frameRef.current != null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
    setAction((prev) => (prev == null ? prev : null))
  }, [])

  const measure = useCallback((): void => {
    const root = containerRef.current
    const selection = window.getSelection()
    if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) {
      hide()
      return
    }
    const range = selection.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) {
      hide()
      return
    }
    const common =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as Element)
        : range.commonAncestorContainer.parentElement
    // Never quote form controls, the composer editor or UI chrome inside a message (buttons).
    if (
      !common ||
      common.closest('input, textarea, [contenteditable="true"], [data-no-quote], button')
    ) {
      hide()
      return
    }
    const text = normalizeQuoteText(range.toString())
    if (!text) {
      hide()
      return
    }
    const first =
      Array.from(range.getClientRects()).find((rect) => rect.width > 0 || rect.height > 0) ??
      range.getBoundingClientRect()
    const bounds = root.getBoundingClientRect()
    if (!first || bounds.width <= 0 || bounds.height <= 0) {
      hide()
      return
    }
    if (first.width <= 0 && first.height <= 0) {
      hide()
      return
    }
    // The selection scrolled out of view: the fixed-position button would float over unrelated UI.
    if (first.bottom < bounds.top || first.top > bounds.bottom) {
      hide()
      return
    }
    const { top, left } = computeQuoteButtonPosition({
      anchor: { top: first.top, bottom: first.bottom, left: first.left },
      bounds,
      width: QUOTE_TEXT_BUTTON_WIDTH,
      height: QUOTE_TEXT_BUTTON_HEIGHT
    })
    setAction((prev) =>
      prev && prev.text === text && prev.top === top && prev.left === left
        ? prev
        : { text, top, left }
    )
  }, [containerRef, hide])

  /** Coalesce the burst of pointer/key events into one measurement per frame. */
  const schedule = useCallback((): void => {
    if (frameRef.current != null) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      measure()
    })
  }, [measure])

  useEffect(() => {
    const isActionClick = (target: EventTarget | null): boolean =>
      target instanceof Node && !!buttonRef.current?.contains(target)

    const onPointerUp = (event: PointerEvent): void => {
      if (isActionClick(event.target)) return
      schedule()
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        hide()
        return
      }
      // Shift+arrow grows the selection; other keys move the caret and collapse it. Only measure
      // while something is selected, so ordinary typing does not schedule work on every keyup.
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed) schedule()
    }
    const onMouseDown = (event: MouseEvent): void => {
      if (!isActionClick(event.target)) hide()
    }
    const onSelectionChange = (): void => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed) hide()
    }
    const onViewportChange = (): void => hide()

    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('scroll', onViewportChange, true)
    window.addEventListener('resize', onViewportChange)
    return () => {
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('scroll', onViewportChange, true)
      window.removeEventListener('resize', onViewportChange)
      if (frameRef.current != null) cancelAnimationFrame(frameRef.current)
    }
  }, [hide, schedule])

  const handlePick = useCallback((): void => {
    const current = actionRef.current
    if (!current) return
    // Drop the native selection first: the composer is about to take focus, and a lingering
    // selection would immediately re-trigger the action through `selectionchange`.
    window.getSelection()?.removeAllRanges()
    setAction(null)
    onQuote(current.text)
  }, [onQuote])

  if (!action) return null

  return (
    <QuoteTextButton
      ref={buttonRef}
      marker="conversation"
      className="harness-quote-selection-action"
      label={t('harness.messageArea.quoteSelection')}
      onClick={handlePick}
      style={{ top: action.top, left: action.left, zIndex: 40 }}
    />
  )
}

export default QuoteSelectionAction
