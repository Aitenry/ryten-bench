import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

/**
 * Scroll area with an **inner, floating scrollbar**.
 *
 * Why: the sidebar is a fixed column at the window edge. A native scrollbar on the conversation
 * list sits exactly on that edge, so it reads as a bar "outside" the panel (user feedback
 * 2026-12-10), and it eats 4px of the row width. This component hides the native scrollbar and
 * draws a 3px thumb 5px inside the panel edge instead:
 *
 * - only the conversation area scrolls; the thumb never touches the window edge;
 * - the thumb fades in while the pointer is over the area or for 900ms after a scroll, and fades
 *   out when idle, so the resting UI stays clean;
 * - it does not take layout width (overlay), so rows keep their full width;
 * - an 18px gradient at each overflowing edge hints that there is more content when the thumb is
 *   hidden. *
 * The thumb is draggable; wheel, keyboard and trackpad scrolling are still handled by the native
 * scroll container (this component only draws and drags the thumb).
 */

/** Minimum thumb length (px): stays grabbable even for very long content */
const MIN_THUMB = 28
/** How long the thumb stays visible after the last scroll (ms) */
const HOLD_MS = 900
/** Width of the invisible hit strip (px). The visible thumb is thinner and inset. */
const HIT_WIDTH = 12

interface ThumbBox {
  top: number
  height: number
}

export interface OverlayScrollAreaProps {
  children: React.ReactNode
  /** Class name of the positioning wrapper: flex sizing (flex-1, min-h-0) belongs here */
  className?: string
  /** Class name of the scrolling element: padding belongs here */
  scrollClassName?: string
  /** Inline style of the positioning wrapper (e.g. a max-height for a collapsible section) */
  style?: React.CSSProperties
  /** Ref to the scrolling element, for parents that read scrollTop / scrollHeight */
  scrollRef?: React.RefObject<HTMLDivElement | null>
  onScroll?: React.UIEventHandler<HTMLDivElement>
  /** Surface color behind the content; the top/bottom fade masks blend into it */
  fadeColor?: string
  /** Distance between the visible thumb and the panel's right edge (px) */
  inset?: number
  /** Visible thumb thickness (px) */
  thickness?: number
  /** Stable hook for GUI tests */
  testId?: string
}

const OverlayScrollArea: React.FC<OverlayScrollAreaProps> = ({
  children,
  className,
  scrollClassName,
  style,
  scrollRef,
  onScroll,
  fadeColor = 'transparent',
  inset = 5,
  thickness = 3,
  testId
}) => {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [thumb, setThumb] = useState<ThumbBox | null>(null)
  const [atTop, setAtTop] = useState(true)
  const [atBottom, setAtBottom] = useState(true)
  const [hovered, setHovered] = useState(false)
  /** Kept visible for a moment after scrolling, so the thumb is visible even with the pointer elsewhere */
  const [held, setHeld] = useState(false)
  const [dragging, setDragging] = useState(false)
  const holdTimer = useRef<number | null>(null)
  const dragRef = useRef<{ startY: number; startScroll: number; ratio: number } | null>(null)

  /** Attach the internal ref and the optional parent ref to the same scrolling element */
  const setScroller = useCallback(
    (node: HTMLDivElement | null): void => {
      scrollerRef.current = node
      if (scrollRef) {
        ;(scrollRef as React.MutableRefObject<HTMLDivElement | null>).current = node
      }
    },
    [scrollRef]
  )

  /** Read the scroll geometry and update the thumb + edge masks */
  const sync = useCallback((): void => {
    const el = scrollerRef.current
    if (!el) return
    const { scrollTop, scrollHeight, clientHeight } = el
    const maxScroll = scrollHeight - clientHeight
    if (maxScroll <= 1) {
      setThumb(null)
      setAtTop(true)
      setAtBottom(true)
      return
    }
    const height = Math.max(MIN_THUMB, (clientHeight / scrollHeight) * clientHeight)
    const top = (scrollTop / maxScroll) * (clientHeight - height)
    const nextTop = Math.round(top)
    const nextHeight = Math.round(height)
    setThumb((prev) =>
      prev && prev.top === nextTop && prev.height === nextHeight
        ? prev
        : { top: nextTop, height: nextHeight }
    )
    setAtTop(scrollTop <= 2)
    setAtBottom(scrollTop + clientHeight >= scrollHeight - 2)
  }, [])

  /** Show the thumb while scrolling and keep it visible for HOLD_MS afterwards */
  const flash = useCallback((): void => {
    setHeld(true)
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current)
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = null
      if (!dragRef.current) setHeld(false)
    }, HOLD_MS)
  }, [])

  // Recompute after every render: the content (topics, drafts, search hits) changes through props
  useLayoutEffect(() => {
    sync()
  })

  // Container resizes (window resize, sidebar resize, expanding a section) change the geometry
  useEffect(() => {
    const el = scrollerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => sync())
    observer.observe(el)
    return () => observer.disconnect()
  }, [sync])

  useEffect(() => {
    return () => {
      if (holdTimer.current !== null) window.clearTimeout(holdTimer.current)
    }
  }, [])

  const handleScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>): void => {
      sync()
      flash()
      onScroll?.(event)
    },
    [flash, onScroll, sync]
  )

  const handleThumbPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      const el = scrollerRef.current
      if (!el || !thumb) return
      event.preventDefault()
      event.stopPropagation()
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // Pointer capture is best-effort: without it the drag still follows pointermove events
      }
      dragRef.current = {
        startY: event.clientY,
        startScroll: el.scrollTop,
        ratio: (el.scrollHeight - el.clientHeight) / Math.max(1, el.clientHeight - thumb.height)
      }
      setDragging(true)
    },
    [thumb]
  )

  const handleThumbPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>): void => {
    const el = scrollerRef.current
    const drag = dragRef.current
    if (!el || !drag) return
    el.scrollTop = drag.startScroll + (event.clientY - drag.startY) * drag.ratio
  }, [])

  const endDrag = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      if (!dragRef.current) return
      dragRef.current = null
      setDragging(false)
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // Already released by the browser
      }
      flash()
    },
    [flash]
  )

  /**
   * The thumb is a sibling overlay with pointer-events on: forward the wheel to the scroller so
   * the 12px strip does not swallow a wheel gesture aimed at the list's edge.
   */
  const handleThumbWheel = useCallback((event: React.WheelEvent<HTMLDivElement>): void => {
    const el = scrollerRef.current
    if (!el) return
    el.scrollTop += event.deltaY
  }, [])

  const showThumb = Boolean(thumb) && (hovered || held || dragging)

  return (
    <div
      className={`osa-root${className ? ` ${className}` : ''}`}
      style={style}
      data-osa-root={testId}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div
        ref={setScroller}
        className={`osa-scroll${scrollClassName ? ` ${scrollClassName}` : ''}`}
        onScroll={handleScroll}
      >
        {children}
      </div>

      {/* Soft edges: only the side that still has hidden content is faded in */}
      <div
        aria-hidden
        className={`osa-fade osa-fade-top${atTop ? '' : ' osa-fade-on'}`}
        style={{ background: `linear-gradient(to bottom, ${fadeColor}, transparent)` }}
      />
      <div
        aria-hidden
        className={`osa-fade osa-fade-bottom${atBottom ? '' : ' osa-fade-on'}`}
        style={{ background: `linear-gradient(to top, ${fadeColor}, transparent)` }}
      />

      {thumb && (
        <div
          aria-hidden
          className={`osa-thumb${dragging ? ' osa-thumb-drag' : ''}`}
          style={
            {
              top: thumb.top,
              height: thumb.height,
              width: HIT_WIDTH,
              opacity: showThumb ? 1 : 0,
              pointerEvents: showThumb ? 'auto' : 'none',
              '--osa-inset': `${inset}px`,
              '--osa-thickness': `${thickness}px`
            } as React.CSSProperties
          }
          onPointerDown={handleThumbPointerDown}
          onPointerMove={handleThumbPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onWheel={handleThumbWheel}
        />
      )}
    </div>
  )
}

export default OverlayScrollArea
