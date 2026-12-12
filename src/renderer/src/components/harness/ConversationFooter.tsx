import React, { useCallback, useEffect, useRef } from 'react'

/**
 * Footer shell for the input area of the conversation main region (shared by the main agent
 * and subagents).
 *
 * Per the 2026-11-26 requirement ("reuse everything"), the input area of the main conversation
 * and of subagent sessions must be one and the same shell: the same horizontal padding, max
 * width, background, top divider and fade mask, and the same centered width in welcome state.
 * Only the inner control differs (full HarnessInput for the main conversation, simpleMode
 * HarnessInput for subagents), plus the topic cards above it (goal/tasks/queue belong only to
 * the main conversation and are passed through the `top` slot).
 */
interface ConversationFooterProps {
  /** Empty-conversation (welcome page) layout: no top divider, narrower max width, more vertical padding */
  welcome?: boolean
  /** Topic cards above the input box (main conversation: task progress / goal / queue; subagents have none) */
  top?: React.ReactNode
  /**
   * The stacked cards above the input appeared or disappeared.
   *
   * The slot is measured instead of asking every card for its own visibility: a card may be
   * mounted yet render nothing (goal / plan / task / queue all stay mounted while they fetch), and
   * new cards should keep this working without another prop. The page uses it to keep the welcome
   * mascot from being drawn on top of a card (reported 2026-11-30).
   */
  onTopContentChange?: (hasContent: boolean) => void
  colorBgContainer: string
  colorBorderSecondary: string
  children: React.ReactNode
}

/**
 * Open/close duration of the card slot (ms) and its easing.
 *
 * The cards themselves are mounted/unmounted by their own state, so the slot's height is animated
 * here instead: the input used to jump down/up the instant a goal / plan / task card came or went,
 * which read as a hard cut (user request 2026-11-30: "the content flashes by, can it be more natural"). Animating the
 * box the cards live in makes the welcome block glide instead of snapping.
 */
const TOP_SLOT_ANIM_MS = 220
const TOP_SLOT_EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

/** Windows "Animation effects" off / prefers-reduced-motion: skip the transition entirely */
const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

const ConversationFooter: React.FC<ConversationFooterProps> = ({
  welcome = false,
  top,
  onTopContentChange,
  colorBgContainer,
  colorBorderSecondary,
  children
}) => {
  /** Outer box that receives the animated height (never the measured one) */
  const topRef = useRef<HTMLDivElement | null>(null)
  /** Inner box whose natural height is measured; it is never given an explicit height */
  const topContentRef = useRef<HTMLDivElement | null>(null)
  /** Last measured height: null until the first measurement, which must not animate */
  const topHeightRef = useRef<number | null>(null)
  /** Last measured width: a width change reflows the cards (resize / panel toggle) and must not animate */
  const topWidthRef = useRef<number | null>(null)
  /** In-flight height animation, cancelled when another change lands mid-flight */
  const topAnimRef = useRef<Animation | null>(null)

  /**
   * Measure the rendered slot and animate the height between the previous and the new value.
   *
   * Height (rather than "is a card mounted") is the only truthful signal: the cards keep their own
   * async state (plan mode, todos, goal) and render `null` until they have something to show.
   * ResizeObserver catches a card appearing without a parent re-render.
   */
  const reportTop = useCallback((): void => {
    const content = topContentRef.current
    const box = topRef.current
    if (!content || !box) return
    const next = content.offsetHeight
    onTopContentChange?.(next > 0)

    const width = content.offsetWidth
    const widthChanged = topWidthRef.current != null && topWidthRef.current !== width
    topWidthRef.current = width

    const previous = topHeightRef.current
    topHeightRef.current = next
    // First paint (or no change): nothing to animate
    if (previous == null || previous === next) return
    // A width change re-wrapped the cards (window resize / panel toggle): follow the reflow at once
    // instead of animating every intermediate height
    if (widthChanged) {
      topAnimRef.current?.cancel()
      topAnimRef.current = null
      box.style.overflow = ''
      return
    }
    if (prefersReducedMotion() || typeof box.animate !== 'function') return

    topAnimRef.current?.cancel()
    // Clip while the box is shorter than its content; released once the height settles into `auto`
    box.style.overflow = 'hidden'
    const animation = box.animate([{ height: `${previous}px` }, { height: `${next}px` }], {
      duration: TOP_SLOT_ANIM_MS,
      easing: TOP_SLOT_EASING
    })
    const finish = (): void => {
      // A newer change may have taken over already: let *its* animation own the clipping, otherwise
      // a late cancel callback would release the clip mid-flight
      if (topAnimRef.current !== animation) return
      topAnimRef.current = null
      box.style.overflow = ''
    }
    animation.onfinish = finish
    animation.oncancel = finish
    topAnimRef.current = animation
  }, [onTopContentChange])

  useEffect(() => {
    const content = topContentRef.current
    const box = topRef.current
    if (!content || !box) return
    reportTop()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reportTop)
    observer.observe(content)
    return () => {
      observer.disconnect()
      topAnimRef.current?.cancel()
      topAnimRef.current = null
      box.style.overflow = ''
    }
  }, [reportTop])

  return (
    <div
      className={`relative px-8 pb-6 ${welcome ? 'pt-4' : 'pt-2'}`}
      style={{
        background: colorBgContainer,
        borderTop: welcome ? 'none' : `1px solid ${colorBorderSecondary}`
      }}
    >
      {/* Fade mask above the input area: messages fade out at the scroll boundary instead of
          looking cut off by the input box. The welcome layout has no messages to fade, so the
          mask only applies in the regular layout. */}
      {!welcome ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: -28,
            left: 0,
            right: 0,
            height: 28,
            zIndex: 2,
            pointerEvents: 'none',
            background: `linear-gradient(to bottom, transparent, ${colorBgContainer})`
          }}
        />
      ) : null}
      <div className={`${welcome ? 'max-w-2xl' : 'max-w-4xl'} mx-auto`}>
        {top ? (
          <div ref={topRef}>
            {/* flow-root keeps the cards' bottom margins inside the measured box, so the height we
                animate is exactly the space the slot takes above the input (and the 8px gap between
                the last card and the input does not jump at the end of the transition). */}
            <div ref={topContentRef} style={{ display: 'flow-root' }}>
              {top}
            </div>
          </div>
        ) : null}
        {children}
      </div>
    </div>
  )
}

export default ConversationFooter
