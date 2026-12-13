import React from 'react'

/**
 * Single-hue comet that runs around the 1px border of a running top-bar entry.
 *
 * SVG stroke dashes with `pathLength="100"` keep the speed constant in arc length. The tail is a
 * stack of same-hue dashes whose opacity adds up near the head and fades out towards the end:
 * one colour, a smooth fade, no separate colour bands (user decision 2026-12-13: "one colour, the
 * gradient has to blend; right now it looks broken apart").
 *
 * Every dash is phase-shifted by its own length, so all of them end on the same point and read as
 * one comet instead of separate segments.
 */
const TAIL_STEPS = 14
const TAIL_MIN_LENGTH = 3
const TAIL_MAX_LENGTH = 34
const TAIL_OPACITY = 0.07

const TAIL_LAYERS = Array.from({ length: TAIL_STEPS }, (_, index) => {
  const length = TAIL_MIN_LENGTH + (index * (TAIL_MAX_LENGTH - TAIL_MIN_LENGTH)) / (TAIL_STEPS - 1)
  return (
    <rect
      key={index}
      className="harness-beam-tail"
      pathLength={100}
      style={{
        strokeDasharray: `${length} ${100 - length}`,
        animationDelay: `${(-2.4 * (1 - length / 100)).toFixed(3)}s`,
        opacity: TAIL_OPACITY
      }}
    />
  )
})

const TopBarEntryBeam: React.FC = () => (
  <svg className="harness-topbar-beam" aria-hidden="true" focusable="false">
    <rect className="harness-beam-base" pathLength={100} />
    {TAIL_LAYERS}
    <rect className="harness-beam-bloom" pathLength={100} />
    <rect className="harness-beam-head" pathLength={100} />
  </svg>
)

export default TopBarEntryBeam
