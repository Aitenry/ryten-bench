import React from 'react'

/**
 * Thruster design variants for review.
 *
 * Every module keeps the rules agreed so far:
 * - a short, fully opaque white machine nozzle (one unit, y = 0 … -24);
 * - a blue exhaust that is about three times as long (y = -24 … -96);
 * - an overall smooth elliptical-cone silhouette;
 * - the module floats detached from the shell (the parent supplies the energy-link gap).
 *
 * The variants differ only in the machine housing and the character of the flame.
 */

export type ThrusterVariant = 'cup' | 'smooth' | 'bell' | 'ion' | 'swept' | 'segmented' | 'magnetic'

const INK = '#0f2533'

interface ThrusterProps {
  /** CSS class for the flame group (`pet-jet-top` / `pet-jet-side`). */
  jetClass: string
}

/** A: smooth teardrop flame with a simple tapered white nozzle. */
const SmoothThruster: React.FC<ThrusterProps> = ({ jetClass }) => (
  <>
    <g className={`pet-jet ${jetClass}`} fill="none">
      <path
        d="M -13 -24 C -17 -44 -15 -72 0 -96 C 15 -72 17 -44 13 -24 Z"
        fill="url(#pet-flame-halo)"
        opacity="0.55"
        filter="url(#pet-soft-blur)"
      />
      <path d="M -9 -24 C -11 -44 -9 -68 0 -92 C 9 -68 11 -44 9 -24 Z" fill="url(#pet-flame)" />
      <path
        d="M -5 -24 C -6 -44 -5 -66 0 -84 C 5 -66 6 -44 5 -24 Z"
        fill="url(#pet-plasma)"
        opacity="0.75"
      />
      <path
        d="M -2 -24 C -2 -46 -1 -64 0 -76 C 1 -64 2 -46 2 -24 Z"
        fill="#eaffff"
        opacity="0.95"
      />
      <g className="pet-jet-particles" fill="#d9ffff">
        <circle cx="-10" cy="-80" r="1.6" />
        <circle cx="4" cy="-88" r="1.3" />
        <circle cx="-2" cy="-94" r="1" />
      </g>
    </g>
    <path
      d="M -13 0 C -14 -8 -11 -18 -7 -24 L 7 -24 C 11 -18 14 -8 13 0 C 7 4 -7 4 -13 0 Z"
      fill="url(#pet-pod)"
      stroke={INK}
      strokeWidth="3"
      strokeLinejoin="round"
    />
    <path
      d="M -13 0 C -14 -8 -11 -18 -7 -24 C -7 -16 -6 -8 -4 0 C -8 2 -11 1 -13 0 Z"
      fill="url(#pet-pod-shade)"
      opacity="0.55"
    />
    <path
      d="M 10 -6 C 11 -13 9 -20 6 -23"
      fill="none"
      stroke="#ffffff"
      strokeWidth="2.4"
      strokeLinecap="round"
      opacity="0.85"
    />
    <ellipse cx="0" cy="1" rx="14" ry="5" fill="url(#pet-metal)" stroke={INK} strokeWidth="2.2" />
    <ellipse cx="0" cy="-24" rx="8" ry="3.6" fill="url(#pet-metal)" stroke={INK} strokeWidth="2" />
    <ellipse className="pet-nozzle" cx="0" cy="-24" rx="5.5" ry="2.4" fill="url(#pet-plasma)" />
    <circle cx="0" cy="-24" r="1.5" fill="#ffffff" />
  </>
)

/** B: short flared rocket bell with a shock-diamond flame. */
const BellThruster: React.FC<ThrusterProps> = ({ jetClass }) => (
  <>
    <g className={`pet-jet ${jetClass}`} fill="none">
      <path
        d="M -12 -22 C -16 -44 -14 -72 0 -96 C 14 -72 16 -44 12 -22 Z"
        fill="url(#pet-flame-halo)"
        opacity="0.6"
        filter="url(#pet-soft-blur)"
      />
      <path d="M -8 -22 C -10 -44 -8 -68 0 -92 C 8 -68 10 -44 8 -22 Z" fill="url(#pet-flame)" />
      <path
        d="M -4 -22 C -5 -44 -4 -66 0 -84 C 4 -66 5 -44 4 -22 Z"
        fill="url(#pet-plasma)"
        opacity="0.7"
      />
      <g fill="#eaffff" opacity="0.85">
        <path d="M 0 -44 L 3.4 -40 L 0 -36 L -3.4 -40 Z" />
        <path d="M 0 -60 L 4.4 -55 L 0 -50 L -4.4 -55 Z" />
        <path d="M 0 -76 L 3 -72.5 L 0 -69 L -3 -72.5 Z" />
      </g>
      <g className="pet-jet-particles" fill="#d9ffff">
        <circle cx="-12" cy="-78" r="1.5" />
        <circle cx="5" cy="-88" r="1.2" />
      </g>
    </g>
    <path
      d="M -9 0 C -10 -7 -12 -14 -16 -21 L 16 -21 C 12 -14 10 -7 9 0 C 4 4 -4 4 -9 0 Z"
      fill="url(#pet-pod)"
      stroke={INK}
      strokeWidth="3"
      strokeLinejoin="round"
    />
    <path
      d="M -9 0 C -10 -7 -12 -14 -16 -21 C -13 -16 -10 -8 -7 0 C -8 1 -8.5 1 -9 0 Z"
      fill="url(#pet-pod-shade)"
      opacity="0.55"
    />
    <path
      d="M -13 -14 C -5 -11 5 -11 13 -14"
      fill="none"
      stroke="#17323f"
      strokeWidth="1.8"
      strokeLinecap="round"
      opacity="0.35"
    />
    <path
      d="M -16 -21 L 16 -21"
      stroke="#ffffff"
      strokeWidth="1.4"
      strokeLinecap="round"
      opacity="0.5"
    />
    <ellipse
      cx="0"
      cy="-21"
      rx="17"
      ry="5.5"
      fill="url(#pet-metal)"
      stroke={INK}
      strokeWidth="2.2"
    />
    <ellipse className="pet-nozzle" cx="0" cy="-21" rx="11" ry="3.2" fill="url(#pet-plasma)" />
    <ellipse cx="0" cy="-21" rx="5" ry="1.4" fill="#ffffff" opacity="0.95" />
    <ellipse cx="0" cy="1" rx="11" ry="4" fill="url(#pet-metal)" stroke={INK} strokeWidth="2" />
  </>
)

/** C: compact ring/cylinder housing with a straight ion beam. */
const IonThruster: React.FC<ThrusterProps> = ({ jetClass }) => (
  <>
    <g className={`pet-jet ${jetClass}`} fill="none">
      <path
        d="M -14 -22 C -17 -44 -11 -72 0 -96 C 11 -72 17 -44 14 -22 Z"
        fill="url(#pet-flame-halo)"
        opacity="0.5"
        filter="url(#pet-soft-blur)"
      />
      <path d="M -4 -22 L -2 -78 L 0 -92 L 2 -78 L 4 -22 Z" fill="url(#pet-flame)" />
      <path d="M -1.6 -22 L -0.8 -78 L 0 -88 L 0.8 -78 L 1.6 -22 Z" fill="#eaffff" opacity="0.95" />
      <g stroke="#bffcff" fill="none" opacity="0.5">
        <ellipse cx="0" cy="-40" rx="6" ry="2" />
        <ellipse cx="0" cy="-58" rx="8" ry="2.4" />
        <ellipse cx="0" cy="-74" rx="6" ry="2" />
      </g>
      <g className="pet-jet-particles" fill="#d9ffff">
        <circle cx="-5" cy="-84" r="1.2" />
        <circle cx="5" cy="-90" r="1" />
      </g>
    </g>
    <path
      d="M -12 0 L -11 -20 C -11 -24 11 -24 11 -20 L 12 0 C 6 4 -6 4 -12 0 Z"
      fill="url(#pet-pod)"
      stroke={INK}
      strokeWidth="3"
      strokeLinejoin="round"
    />
    <path
      d="M -12 0 L -11 -20 C -11 -22 -8 -23 -6 -24 C -6 -16 -5 -8 -3 0 C -7 2 -10 1 -12 0 Z"
      fill="url(#pet-pod-shade)"
      opacity="0.5"
    />
    <path
      d="M -11 -7 H 11 M -11 -14 H 11"
      stroke="#17323f"
      strokeWidth="1.6"
      strokeLinecap="round"
      opacity="0.35"
    />
    <path
      d="M 9 -6 C 10 -12 9 -18 7 -21"
      fill="none"
      stroke="#ffffff"
      strokeWidth="2"
      strokeLinecap="round"
      opacity="0.85"
    />
    <ellipse cx="0" cy="-21" rx="12" ry="4.2" fill="url(#pet-metal)" stroke={INK} strokeWidth="2" />
    <ellipse
      className="pet-nozzle"
      cx="0"
      cy="-21"
      rx="9"
      ry="3"
      fill="none"
      stroke="#5ff0ff"
      strokeWidth="2.2"
    />
    <circle cx="0" cy="-21" r="2" fill="#eaffff" />
    <ellipse cx="0" cy="1" rx="12" ry="4" fill="url(#pet-metal)" stroke={INK} strokeWidth="2" />
  </>
)

/** D: short swept nacelle with an intake slot and a curved flame. */
const SweptThruster: React.FC<ThrusterProps> = ({ jetClass }) => (
  <>
    <g className={`pet-jet ${jetClass}`} fill="none">
      <path
        d="M -11 -22 C -19 -40 -17 -64 -2 -84 C 9 -72 13 -46 10 -22 Z"
        fill="url(#pet-flame-halo)"
        opacity="0.55"
        filter="url(#pet-soft-blur)"
      />
      <path d="M -7 -22 C -13 -40 -12 -60 0 -78 C 8 -66 10 -44 7 -22 Z" fill="url(#pet-flame)" />
      <path
        d="M -3 -22 C -7 -40 -6 -56 0 -70 C 4 -60 5 -42 3 -22 Z"
        fill="url(#pet-plasma)"
        opacity="0.75"
      />
      <path
        d="M -1 -78 C 3 -85 7 -91 11 -96"
        stroke="#bffcff"
        strokeWidth="2"
        strokeLinecap="round"
        opacity="0.7"
      />
      <g className="pet-jet-particles" fill="#d9ffff">
        <circle cx="4" cy="-82" r="1.4" />
        <circle cx="9" cy="-90" r="1.1" />
      </g>
    </g>
    <path
      d="M -13 0 C -16 -7 -15 -17 -9 -23 L 10 -21 C 15 -15 15 -5 12 0 C 6 4 -6 4 -13 0 Z"
      fill="url(#pet-pod)"
      stroke={INK}
      strokeWidth="3"
      strokeLinejoin="round"
    />
    <path
      d="M -13 0 C -15 -6 -14 -14 -10 -20 C -9 -12 -6 -5 -3 0 C -6 2 -10 1 -13 0 Z"
      fill="url(#pet-pod-shade)"
      opacity="0.55"
    />
    <path
      d="M -11 -6 C -7 -9 -2 -9 2 -7"
      fill="none"
      stroke="#17323f"
      strokeWidth="2.4"
      strokeLinecap="round"
      opacity="0.45"
    />
    <path
      d="M -9 -23 L 10 -21"
      stroke="#ffffff"
      strokeWidth="1.4"
      strokeLinecap="round"
      opacity="0.55"
    />
    <ellipse
      cx="0.5"
      cy="-22"
      rx="10"
      ry="4.2"
      fill="url(#pet-metal)"
      stroke={INK}
      strokeWidth="2"
      transform="rotate(-4 0.5 -22)"
    />
    <ellipse
      className="pet-nozzle"
      cx="0.5"
      cy="-22"
      rx="6"
      ry="2.4"
      fill="url(#pet-plasma)"
      transform="rotate(-4 0.5 -22)"
    />
    <ellipse cx="0" cy="1" rx="13" ry="4.4" fill="url(#pet-metal)" stroke={INK} strokeWidth="2" />
  </>
)

/** E: stacked white rings and a pulsed, segmented flame. */
const SegmentedThruster: React.FC<ThrusterProps> = ({ jetClass }) => (
  <>
    <g className={`pet-jet ${jetClass}`} fill="none">
      <path
        d="M -10 -24 C -13 -44 -11 -72 0 -96 C 11 -72 13 -44 10 -24 Z"
        fill="url(#pet-flame-halo)"
        opacity="0.45"
        filter="url(#pet-soft-blur)"
      />
      <path d="M -8 -24 L 8 -24 L 6 -44 L -6 -44 Z" fill="url(#pet-flame)" />
      <path d="M -6 -45 L 6 -45 L 4 -64 L -4 -64 Z" fill="url(#pet-flame)" />
      <path d="M -4 -65 L 4 -65 L 0 -90 Z" fill="url(#pet-flame)" />
      <g stroke="#eaffff" strokeWidth="2" strokeLinecap="round" opacity="0.8">
        <path d="M -9 -44 H 9" />
        <path d="M -5 -64 H 5" />
      </g>
      <g className="pet-jet-particles" fill="#d9ffff">
        <circle cx="-6" cy="-82" r="1.3" />
        <circle cx="3" cy="-88" r="1" />
      </g>
    </g>
    <g stroke={INK} strokeWidth="1.8">
      <rect x="-13" y="-6" width="26" height="7" rx="3.5" fill="url(#pet-pod)" />
      <rect x="-12" y="-14" width="24" height="7" rx="3.5" fill="url(#pet-pod)" />
      <rect x="-11" y="-22" width="22" height="7" rx="3.5" fill="url(#pet-pod)" />
      <ellipse cx="0" cy="-24" rx="9" ry="3" fill="url(#pet-metal)" />
    </g>
    <path
      d="M 9 -3 C 10 -10 9 -17 7 -21"
      fill="none"
      stroke="#ffffff"
      strokeWidth="2"
      strokeLinecap="round"
      opacity="0.8"
    />
    <path
      d="M -13 0 C -7 3 7 3 13 0"
      fill="none"
      stroke="#ffffff"
      strokeWidth="1.4"
      strokeLinecap="round"
      opacity="0.5"
    />
    <ellipse className="pet-nozzle" cx="0" cy="-24" rx="7" ry="2.6" fill="url(#pet-plasma)" />
    <circle cx="0" cy="-24" r="1.4" fill="#ffffff" />
    <ellipse cx="0" cy="1" rx="13" ry="4.4" fill="url(#pet-metal)" stroke={INK} strokeWidth="2" />
  </>
)

/** F: smooth nozzle with a floating magnetic containment ring and a spiral flame. */
const MagneticThruster: React.FC<ThrusterProps> = ({ jetClass }) => (
  <>
    <g className={`pet-jet ${jetClass}`} fill="none">
      <path
        d="M -14 -24 C -18 -44 -16 -72 0 -96 C 16 -72 18 -44 14 -24 Z"
        fill="url(#pet-flame-halo)"
        opacity="0.5"
        filter="url(#pet-soft-blur)"
      />
      <path d="M -9 -24 C -11 -44 -9 -68 0 -92 C 9 -68 11 -44 9 -24 Z" fill="url(#pet-flame)" />
      <path
        d="M -5 -24 C -6 -44 -5 -66 0 -84 C 5 -66 6 -44 5 -24 Z"
        fill="url(#pet-plasma)"
        opacity="0.7"
      />
      <path
        d="M -6 -30 C 6 -38 -6 -48 4 -58 C -5 -66 4 -76 -1 -86"
        stroke="#eaffff"
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity="0.75"
      />
      <g className="pet-jet-particles" fill="#d9ffff">
        <circle cx="-8" cy="-50" r="1.3" />
        <circle cx="7" cy="-66" r="1.2" />
        <circle cx="-4" cy="-84" r="1" />
      </g>
    </g>
    <path
      d="M -13 0 C -14 -8 -11 -18 -7 -24 L 7 -24 C 11 -18 14 -8 13 0 C 7 4 -7 4 -13 0 Z"
      fill="url(#pet-pod)"
      stroke={INK}
      strokeWidth="3"
      strokeLinejoin="round"
    />
    <path
      d="M -13 0 C -14 -8 -11 -18 -7 -24 C -7 -16 -6 -8 -4 0 C -8 2 -11 1 -13 0 Z"
      fill="url(#pet-pod-shade)"
      opacity="0.55"
    />
    <ellipse cx="0" cy="1" rx="14" ry="5" fill="url(#pet-metal)" stroke={INK} strokeWidth="2.2" />
    <ellipse cx="0" cy="-24" rx="8" ry="3.6" fill="url(#pet-metal)" stroke={INK} strokeWidth="2" />
    <ellipse className="pet-nozzle" cx="0" cy="-24" rx="5.5" ry="2.4" fill="url(#pet-plasma)" />
    <g className="pet-magnetic-ring">
      <ellipse
        cx="0"
        cy="-12"
        rx="17"
        ry="5.5"
        fill="none"
        stroke="url(#pet-metal)"
        strokeWidth="3"
      />
      <ellipse
        cx="0"
        cy="-12"
        rx="17"
        ry="5.5"
        fill="none"
        stroke="#5ff0ff"
        strokeWidth="1"
        opacity="0.8"
      />
      <circle cx="-16" cy="-12" r="2" fill="#eaffff" />
      <circle cx="16" cy="-12" r="2" fill="#eaffff" />
    </g>
  </>
)

/** G: reference-matched curved horn — a white cup carrying a neon-cyan flame. */
const CupThruster: React.FC<ThrusterProps> = ({ jetClass }) => (
  <g transform="scale(1.2 1)">
    {/* Curved neon-cyan flame, upper layer */}
    <g className={`pet-jet ${jetClass}`} fill="none">
      <path
        d="M -14 -26 C -18 -50 -8 -76 16 -100 C 24 -72 21 -42 12 -26 C 4 -21 -6 -21 -14 -26 Z"
        fill="url(#pet-flame)"
      />
      <path
        d="M -11 -30 C -13 -50 -4 -72 10 -88"
        stroke="#eaffff"
        strokeWidth="3"
        strokeLinecap="round"
        opacity="0.75"
      />
      <path
        d="M 8 -32 C 12 -48 16 -64 18 -78"
        stroke="#bffcff"
        strokeWidth="2"
        strokeLinecap="round"
        opacity="0.45"
      />
      <path
        d="M -6 -28 C -6 -46 0 -64 8 -80 C 12 -64 10 -44 6 -28 Z"
        fill="#d9ffff"
        opacity="0.5"
      />
      <g className="pet-jet-particles" fill="#d9ffff">
        <circle cx="-4" cy="-72" r="1.4" />
        <circle cx="7" cy="-86" r="1.1" />
      </g>
    </g>

    {/* White cup at the base, wrapping beneath the flame */}
    <path
      d="M -14 0 C -18 -8 -18 -20 -14 -26 C -6 -21 4 -21 12 -26 C 13 -14 12 -6 10 0 C 4 4 -6 4 -14 0 Z"
      fill="url(#pet-pod)"
      stroke={INK}
      strokeWidth="3"
      strokeLinejoin="round"
    />
    <path
      d="M -14 0 C -16 -7 -16 -16 -14 -22 C -8 -18 -3 -8 0 0 C 5 2 -8 2 -14 0 Z"
      fill="url(#pet-pod-shade)"
      opacity="0.55"
    />
    <path
      d="M -14 -26 C -6 -21 4 -21 12 -26"
      fill="none"
      stroke="#dceaf2"
      strokeWidth="4"
      strokeLinecap="round"
      opacity="0.95"
    />
    <path
      d="M -14 -26 C -6 -21 4 -21 12 -26"
      fill="none"
      stroke="#ffffff"
      strokeWidth="1.6"
      strokeLinecap="round"
      opacity="0.7"
    />
    <path
      d="M -14 -26 C -6 -21 4 -21 12 -26"
      fill="none"
      stroke="#17323f"
      strokeWidth="1"
      strokeLinecap="round"
      opacity="0.3"
    />
    <path
      d="M -9 -8 C -6 -4 -2 0 2 1"
      fill="none"
      stroke="#ffffff"
      strokeWidth="1.6"
      strokeLinecap="round"
      opacity="0.6"
    />

    {/* Dark outline of the complete streamlined form */}
    <path
      d="M -14 0 C -26 -30 -12 -70 16 -100 C 24 -72 21 -42 12 -26 C 13 -14 12 -6 10 0 C 4 4 -6 4 -14 0 Z"
      fill="none"
      stroke={INK}
      strokeWidth="3.2"
      strokeLinejoin="round"
    />
  </g>
)

export const ThrusterModule: React.FC<{ variant: ThrusterVariant; jetClass: string }> = ({
  variant,
  jetClass
}) => {
  switch (variant) {
    case 'cup':
      return <CupThruster jetClass={jetClass} />
    case 'bell':
      return <BellThruster jetClass={jetClass} />
    case 'ion':
      return <IonThruster jetClass={jetClass} />
    case 'swept':
      return <SweptThruster jetClass={jetClass} />
    case 'segmented':
      return <SegmentedThruster jetClass={jetClass} />
    case 'magnetic':
      return <MagneticThruster jetClass={jetClass} />
    case 'smooth':
    default:
      return <SmoothThruster jetClass={jetClass} />
  }
}
