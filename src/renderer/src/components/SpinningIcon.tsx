import React, { type ReactNode } from 'react'

interface SpinningIconProps {
  /** Box size in px; keeps the rotation centred and reserves space for the icon */
  size: number
  children: ReactNode
  className?: string
  style?: React.CSSProperties
}

/**
 * Rotates an icon inside a fixed square box, on its own centre.
 *
 * Do not put `animate-spin` (or any rotate animation) directly on an inline `<svg>`: SVG
 * transforms use the SVG user-space origin, so the glyph visibly orbits/drifts instead of
 * spinning in place (user report 2026-11-29). The HTML wrapper has the default centre origin.
 */
const SpinningIcon: React.FC<SpinningIconProps> = ({ size, children, className, style }) => (
  <span
    className={className ? `animate-spin ${className}` : 'animate-spin'}
    style={{
      width: size,
      height: size,
      flex: `0 0 ${size}px`,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      transformOrigin: 'center',
      willChange: 'transform',
      ...style
    }}
  >
    {children}
  </span>
)

export default SpinningIcon
