import React from 'react'
import type { PetExpression } from '@shared/pet'

/**
 * The robot's face, drawn as SVG paths on the dark visor.
 *
 * Every expression is code: no images, no icon font. Coordinates are relative to the visor
 * center (the parent group translates/rotates), with the left eye around x=-36 and the right eye
 * around x=+36. The glow comes from CSS (`filter: drop-shadow`) so the cyan reads as emissive
 * against the near-black screen.
 */

interface PetFaceProps {
  expression: PetExpression
}

/** Round stroke defaults shared by the line-based expressions. */
const lineProps = {
  fill: 'none',
  stroke: 'url(#pet-eye)',
  strokeWidth: 8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const
}

/** Four-point star used by the sparkle eyes. */
function starPath(): string {
  return 'M 0 -22 L 5 -5 L 22 0 L 5 5 L 0 22 L -5 5 L -22 0 L -5 -5 Z'
}

/** A heart centered on the origin, used by the heart eyes. */
function heartPath(): string {
  return 'M 0 13 C -19 2 -24 -12 -12 -18 C -5 -21 0 -16 0 -12 C 0 -16 5 -21 12 -18 C 24 -12 19 2 0 13 Z'
}

export const PetFace: React.FC<PetFaceProps> = ({ expression }) => {
  switch (expression) {
    case 'happy':
      return (
        <g className="pet-face-expression">
          <path d="M -53 7 Q -36 -19 -19 7" {...lineProps} />
          <path d="M 19 7 Q 36 -19 53 7" {...lineProps} />
        </g>
      )

    case 'laugh':
      return (
        <g className="pet-face-expression">
          <path d="M -54 4 Q -36 -24 -18 4" {...lineProps} strokeWidth={9} />
          <path d="M 18 4 Q 36 -24 54 4" {...lineProps} strokeWidth={9} />
          <path
            d="M -20 30 Q 0 42 20 30"
            fill="none"
            stroke="url(#pet-eye)"
            strokeWidth={5}
            strokeLinecap="round"
          />
        </g>
      )

    case 'wink':
      return (
        <g className="pet-face-expression">
          <path d="M -53 7 Q -36 -19 -19 7" {...lineProps} />
          <path d="M 22 0 H 50" {...lineProps} />
        </g>
      )

    case 'angry':
      return (
        <g className="pet-face-expression">
          <path d="M -54 -10 L -36 0 L -54 10" {...lineProps} />
          <path d="M 54 -10 L 36 0 L 54 10" {...lineProps} />
          <path
            d="M -56 -23 L -27 -14"
            fill="none"
            stroke="url(#pet-eye)"
            strokeWidth={4.5}
            strokeLinecap="round"
            opacity={0.75}
          />
          <path
            d="M 56 -23 L 27 -14"
            fill="none"
            stroke="url(#pet-eye)"
            strokeWidth={4.5}
            strokeLinecap="round"
            opacity={0.75}
          />
        </g>
      )

    case 'surprised':
      return (
        <g className="pet-face-expression">
          <circle cx={-36} cy={0} r={14} fill="none" stroke="url(#pet-eye)" strokeWidth={7} />
          <circle cx={36} cy={0} r={14} fill="none" stroke="url(#pet-eye)" strokeWidth={7} />
          <circle cx={-36} cy={1} r={3.5} fill="#eaffff" />
          <circle cx={36} cy={1} r={3.5} fill="#eaffff" />
        </g>
      )

    case 'love':
      return (
        <g className="pet-face-expression">
          <g transform="translate(-36 0) scale(1.03)">
            <path d={heartPath()} fill="url(#pet-eye)" />
          </g>
          <g transform="translate(36 0) scale(1.03)">
            <path d={heartPath()} fill="url(#pet-eye)" />
          </g>
        </g>
      )

    case 'dizzy':
      return (
        <g className="pet-face-expression">
          <g transform="translate(-36 0)">
            <path
              d="M 0 -2 C 3 -12 16 -13 18 -2 C 20 8 5 14 -4 6 C -13 -2 -6 -14 5 -16"
              fill="none"
              stroke="url(#pet-eye)"
              strokeWidth={5}
              strokeLinecap="round"
            />
          </g>
          <g transform="translate(36 0)">
            <path
              d="M 0 -2 C 3 -12 16 -13 18 -2 C 20 8 5 14 -4 6 C -13 -2 -6 -14 5 -16"
              fill="none"
              stroke="url(#pet-eye)"
              strokeWidth={5}
              strokeLinecap="round"
            />
          </g>
        </g>
      )

    case 'sleepy':
      return (
        <g className="pet-face-expression">
          <path d="M -53 -2 Q -36 13 -19 -2" {...lineProps} strokeWidth={7} />
          <path d="M 19 -2 Q 36 13 53 -2" {...lineProps} strokeWidth={7} />
        </g>
      )

    case 'shy':
      return (
        <g className="pet-face-expression">
          <path d="M -50 5 Q -36 -13 -22 5" {...lineProps} strokeWidth={7} />
          <path d="M 22 5 Q 36 -13 50 5" {...lineProps} strokeWidth={7} />
        </g>
      )

    case 'sad':
      return (
        <g className="pet-face-expression">
          <path d="M -52 -7 Q -36 11 -20 -7" {...lineProps} strokeWidth={7} />
          <path d="M 20 -7 Q 36 11 52 -7" {...lineProps} strokeWidth={7} />
        </g>
      )

    case 'cry':
      return (
        <g className="pet-face-expression">
          <path d="M -52 -10 Q -36 3 -20 -10" {...lineProps} strokeWidth={7} />
          <path d="M 20 -10 Q 36 3 52 -10" {...lineProps} strokeWidth={7} />
          <path
            d="M -36 13 C -36 24 -30 30 -26 30 C -22 30 -16 24 -16 13 Z"
            fill="url(#pet-eye)"
            opacity={0.9}
          />
          <path
            d="M 16 13 C 16 24 22 30 26 30 C 30 30 36 24 36 13 Z"
            fill="url(#pet-eye)"
            opacity={0.9}
          />
        </g>
      )

    case 'curious':
      return (
        <g className="pet-face-expression">
          <ellipse cx={-36} cy={2} rx={13} ry={15} fill="url(#pet-eye)" />
          <circle cx={-40} cy={-4} r={3} fill="#ffffff" opacity={0.8} />
          <circle cx={38} cy={4} r={9} fill="url(#pet-eye)" />
          <circle cx={35} cy={0} r={2.4} fill="#ffffff" opacity={0.8} />
          <path
            d="M 24 -18 Q 38 -26 50 -17"
            fill="none"
            stroke="url(#pet-eye)"
            strokeWidth={3.4}
            strokeLinecap="round"
            opacity={0.65}
          />
        </g>
      )

    case 'sparkle':
      return (
        <g className="pet-face-expression">
          <g transform="translate(-36 0)">
            <path d={starPath()} fill="url(#pet-eye)" />
          </g>
          <g transform="translate(36 0) scale(0.82)">
            <path d={starPath()} fill="url(#pet-eye)" />
          </g>
        </g>
      )

    case 'neutral':
    default:
      return (
        <g className="pet-face-expression">
          <ellipse cx={-36} cy={0} rx={12.5} ry={16.5} fill="url(#pet-eye)" />
          <ellipse cx={36} cy={0} rx={12.5} ry={16.5} fill="url(#pet-eye)" />
          <circle cx={-40} cy={-7} r={3.2} fill="#ffffff" opacity={0.7} />
          <circle cx={32} cy={-7} r={3.2} fill="#ffffff" opacity={0.7} />
        </g>
      )
  }
}
