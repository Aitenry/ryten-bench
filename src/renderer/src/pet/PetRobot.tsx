import React from 'react'
import type { PetAction, PetExpression } from '@shared/pet'
import { PetFace } from './PetFace'
import { ThrusterModule, type ThrusterVariant } from './Thrusters'

/**
 * The desktop-pet robot, drawn entirely with SVG primitives and gradients.
 *
 * Art direction:
 * - a glossy, slightly egg-shaped white shell with layered ambient occlusion, rim light and a
 *   cool cyan bounce, so it reads as a solid object instead of a flat sticker;
 * - a recessed visor: metal bezel, cyan light gasket, dark inner well and a glass reflection;
 * - **four mechanical thrusters** — two large vector pods on the upper shoulders and two small
 *   reaction-control pods at the sides. Every pod has a metal housing, a visible plasma window,
 *   a dark nozzle ring and an animated exhaust plume. There are no ears and no feet;
 * - the robot hovers: a soft detached shadow plus a cyan underglow sit below the shell.
 *
 * The component is purely presentational: motion state (blink, gaze, action, drag) comes from the
 * behavior layer in `PetApp`, and CSS keyframes live in `pet.css`.
 */

const INK = '#0f2533'

export interface PetRobotProps {
  expression: PetExpression
  /** Gaze offset in SVG user units (the eyes follow the pointer). */
  lookX: number
  lookY: number
  blink: boolean
  action: PetAction | null
  /** Retrigger key for the thruster gimbal shiver when the pet is poked. */
  thrusterTwitch: number
  pressed: boolean
  dragging: boolean
  sleeping: boolean
  /** Thruster design selected from the comparison lab; production uses the confirmed default. */
  thrusterVariant?: ThrusterVariant
}

export const PetRobot: React.FC<PetRobotProps> = ({
  expression,
  lookX,
  lookY,
  blink,
  action,
  thrusterTwitch,
  thrusterVariant = 'cup',
  pressed,
  dragging,
  sleeping
}) => {
  const showHearts = expression === 'love' || expression === 'shy'
  const showSparkles = expression === 'sparkle' || expression === 'laugh' || expression === 'happy'
  const showAnger = expression === 'angry'
  const showQuestion = expression === 'curious'
  const showTears = expression === 'cry' || expression === 'sad'
  const showSweat = expression === 'surprised' || expression === 'angry'
  const showZzz = sleeping || expression === 'sleepy'
  const showSpeed = action === 'spin' || action === 'dash'
  const showBlush = expression === 'shy' || expression === 'love' || expression === 'happy'
  const showBoost =
    dragging ||
    action === 'jump' ||
    action === 'bounce' ||
    action === 'spin' ||
    action === 'dash' ||
    action === 'flare'

  const actionClass = action ? ` pet-action-${action}` : ''
  const rootClass = [
    'pet-root',
    dragging ? 'is-dragging' : '',
    sleeping ? 'is-sleeping' : '',
    pressed ? 'is-pressed' : '',
    showBoost ? 'is-boosting' : '',
    action === 'flare' ? 'is-flaring' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <svg
      className={rootClass}
      viewBox="0 0 360 360"
      role="img"
      aria-label="Desktop pet robot"
      data-part="body"
      data-expression={expression}
      data-action={action ?? 'idle'}
    >
      <defs>
        <linearGradient id="pet-jet-stream" x1="50%" y1="100%" x2="50%" y2="0%">
          <stop offset="0%" stopColor="#16c9e8" stopOpacity="0" />
          <stop offset="35%" stopColor="#4fe6ff" stopOpacity="0.25" />
          <stop offset="62%" stopColor="#eaffff" stopOpacity="0.95" />
          <stop offset="80%" stopColor="#8ff8ff" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#16c9e8" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="pet-body" cx="34%" cy="20%" r="84%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="72%" stopColor="#ffffff" />
          <stop offset="88%" stopColor="#f7fdff" />
          <stop offset="97%" stopColor="#e8f4fa" />
          <stop offset="100%" stopColor="#d6e8f1" />
        </radialGradient>
        <linearGradient id="pet-pod" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#b9d1df" />
          <stop offset="34%" stopColor="#eaf6fc" />
          <stop offset="70%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#f2faff" />
        </linearGradient>
        <linearGradient id="pet-pod-shade" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#86a7ba" />
          <stop offset="55%" stopColor="#b8cfdd" />
          <stop offset="100%" stopColor="#e8f4fa" />
        </linearGradient>
        <linearGradient id="pet-metal" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#f8fdff" />
          <stop offset="46%" stopColor="#d1e3ed" />
          <stop offset="100%" stopColor="#93b0c1" />
        </linearGradient>
        <linearGradient id="pet-plasma" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#f2ffff" />
          <stop offset="40%" stopColor="#9afbff" />
          <stop offset="100%" stopColor="#18c9e8" />
        </linearGradient>
        <linearGradient id="pet-flame" x1="50%" y1="100%" x2="50%" y2="0%">
          <stop offset="0%" stopColor="#eaffff" />
          <stop offset="22%" stopColor="#9dfbff" />
          <stop offset="52%" stopColor="#29e0f7" />
          <stop offset="82%" stopColor="#0bb6d4" />
          <stop offset="100%" stopColor="#0891b2" />
        </linearGradient>
        <linearGradient id="pet-flame-halo" x1="50%" y1="100%" x2="50%" y2="0%">
          <stop offset="0%" stopColor="#eaffff" stopOpacity="0.9" />
          <stop offset="60%" stopColor="#45e6ff" stopOpacity="0.5" />
          <stop offset="100%" stopColor="#0a9fbf" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="pet-bezel" x1="14%" y1="0%" x2="86%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="38%" stopColor="#eef9fd" />
          <stop offset="72%" stopColor="#c3d9e6" />
          <stop offset="100%" stopColor="#f0faff" />
        </linearGradient>
        <linearGradient id="pet-rim" x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stopColor="#d6ffff" />
          <stop offset="32%" stopColor="#55efff" />
          <stop offset="70%" stopColor="#16c9e6" />
          <stop offset="100%" stopColor="#0b9cbb" />
        </linearGradient>
        <linearGradient id="pet-visor" x1="18%" y1="0%" x2="76%" y2="100%">
          <stop offset="0%" stopColor="#31465d" />
          <stop offset="30%" stopColor="#162233" />
          <stop offset="70%" stopColor="#080d16" />
          <stop offset="100%" stopColor="#03060b" />
        </linearGradient>
        <linearGradient id="pet-eye" x1="20%" y1="0%" x2="40%" y2="100%">
          <stop offset="0%" stopColor="#e6ffff" />
          <stop offset="38%" stopColor="#8ef8ff" />
          <stop offset="100%" stopColor="#2bd4ee" />
        </linearGradient>
        <linearGradient id="pet-heart" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffc2d2" />
          <stop offset="60%" stopColor="#ff85a8" />
          <stop offset="100%" stopColor="#ff5d8c" />
        </linearGradient>
        <radialGradient id="pet-button" cx="35%" cy="30%" r="75%">
          <stop offset="0%" stopColor="#ffe8a8" />
          <stop offset="38%" stopColor="#ffc857" />
          <stop offset="100%" stopColor="#e08a12" />
        </radialGradient>
        <filter id="pet-soft-blur" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <filter id="pet-shadow-blur" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="8" />
        </filter>
        <clipPath id="pet-body-clip">
          <circle cx="180" cy="216" r="98" />
        </clipPath>
        <clipPath id="pet-visor-clip">
          <ellipse cx="168" cy="204" rx="70" ry="63" transform="rotate(-7 168 204)" />
        </clipPath>
      </defs>

      {/* Hover shadow and cyan underglow: no landing gear, no feet. */}
      <ellipse
        className="pet-hover-glow"
        cx="180"
        cy="326"
        rx="62"
        ry="12"
        fill="#38e6ff"
        opacity="0.22"
        filter="url(#pet-soft-blur)"
      />
      <ellipse
        className="pet-ground-shadow"
        cx="180"
        cy="337"
        rx="70"
        ry="9"
        fill="#071e2b"
        opacity="0.2"
        filter="url(#pet-shadow-blur)"
      />

      <g className="pet-bob">
        <g className="pet-drag-tilt">
          <g className={`pet-action${actionClass}`}>
            <g
              className="pet-squash"
              style={{ transform: pressed ? 'scale(1.04, 0.96)' : 'scale(1, 1)' }}
            >
              {/* Four detached thruster modules, behind the shell. Each one floats a visible gap
                  away from the body and is held by a thin cyan energy link. */}
              <g transform="translate(146 136) rotate(-55)" data-part="thruster">
                <line
                  className="pet-link"
                  x1="0"
                  y1="-4"
                  x2="0"
                  y2="-24"
                  stroke="#5ff0ff"
                  strokeWidth="2.4"
                />
                <circle cx="0" cy="-4" r="2.6" fill="#9ffbff" />
                <circle cx="0" cy="-24" r="2.6" fill="#9ffbff" />
                <g transform="translate(0 -24)">
                  <g
                    key={`thruster-left-${thrusterTwitch}`}
                    className="pet-thruster-top pet-thruster-top-left"
                  >
                    <ThrusterModule variant={thrusterVariant} jetClass="pet-jet-top" />
                  </g>
                </g>
              </g>
              <g transform="translate(214 136) rotate(55) scale(-1 1)" data-part="thruster">
                <line
                  className="pet-link"
                  x1="0"
                  y1="-4"
                  x2="0"
                  y2="-24"
                  stroke="#5ff0ff"
                  strokeWidth="2.4"
                />
                <circle cx="0" cy="-4" r="2.6" fill="#9ffbff" />
                <circle cx="0" cy="-24" r="2.6" fill="#9ffbff" />
                <g transform="translate(0 -24)">
                  <g
                    key={`thruster-right-${thrusterTwitch}`}
                    className="pet-thruster-top pet-thruster-top-right"
                  >
                    <ThrusterModule variant={thrusterVariant} jetClass="pet-jet-top" />
                  </g>
                </g>
              </g>

              <g transform="translate(96 240) rotate(-135) scale(0.5)" data-part="thruster">
                <line
                  className="pet-link"
                  x1="0"
                  y1="-4"
                  x2="0"
                  y2="-20"
                  stroke="#5ff0ff"
                  strokeWidth="2.4"
                />
                <circle cx="0" cy="-4" r="2.4" fill="#9ffbff" />
                <circle cx="0" cy="-20" r="2.4" fill="#9ffbff" />
                <g transform="translate(0 -20)">
                  <g className="pet-thruster-side pet-thruster-side-left">
                    <ThrusterModule variant={thrusterVariant} jetClass="pet-jet-side" />
                  </g>
                </g>
              </g>
              <g transform="translate(264 240) rotate(135) scale(-0.5 0.5)" data-part="thruster">
                <line
                  className="pet-link"
                  x1="0"
                  y1="-4"
                  x2="0"
                  y2="-20"
                  stroke="#5ff0ff"
                  strokeWidth="2.4"
                />
                <circle cx="0" cy="-4" r="2.4" fill="#9ffbff" />
                <circle cx="0" cy="-20" r="2.4" fill="#9ffbff" />
                <g transform="translate(0 -20)">
                  <g className="pet-thruster-side pet-thruster-side-right">
                    <ThrusterModule variant={thrusterVariant} jetClass="pet-jet-side" />
                  </g>
                </g>
              </g>

              {/* Main shell */}
              <circle
                cx="180"
                cy="216"
                r="98"
                fill="url(#pet-body)"
                stroke={INK}
                strokeWidth="3.4"
              />

              {/* Shell depth: ambient occlusion, rim light, panel seams, cast shadows. */}
              <g clipPath="url(#pet-body-clip)">
                <ellipse
                  cx="180"
                  cy="314"
                  rx="82"
                  ry="18"
                  fill="#6d94b0"
                  opacity="0.19"
                  filter="url(#pet-soft-blur)"
                />
                <ellipse
                  cx="270"
                  cy="232"
                  rx="16"
                  ry="58"
                  fill="#6d94b0"
                  opacity="0.09"
                  filter="url(#pet-soft-blur)"
                />
                <ellipse
                  cx="136"
                  cy="152"
                  rx="66"
                  ry="50"
                  fill="#ffffff"
                  opacity="0.7"
                  filter="url(#pet-soft-blur)"
                />
                <path
                  d="M 100 196 C 98 156 124 128 158 118"
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth="6"
                  strokeLinecap="round"
                  opacity="0.85"
                />
                <path
                  d="M 96 236 C 102 272 132 300 172 310"
                  fill="none"
                  stroke="#8fe9ff"
                  strokeWidth="7"
                  strokeLinecap="round"
                  opacity="0.22"
                  filter="url(#pet-soft-blur)"
                />
                <path
                  d="M 96 250 C 116 288 154 310 200 310"
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth="5"
                  strokeLinecap="round"
                  opacity="0.75"
                />
                <path
                  d="M 88 240 C 94 276 122 302 160 312"
                  fill="none"
                  stroke="#6fe6ff"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  opacity="0.38"
                />
                <path
                  d="M 138 304 C 160 311 200 311 222 304"
                  fill="none"
                  stroke="#b9d3e1"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  opacity="0.85"
                />
                <path
                  d="M 150 310 C 168 314 192 314 210 310"
                  fill="none"
                  stroke="#cfe4ee"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  opacity="0.6"
                />
                <path
                  d="M 238 148 C 256 178 260 212 251 244"
                  fill="none"
                  stroke="#9ebccd"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                />
                <path
                  d="M 244 140 C 262 172 266 208 256 242"
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  opacity="0.7"
                />
                <path
                  d="M 222 298 C 238 292 249 282 256 269"
                  fill="none"
                  stroke="#b6d0df"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
                <g stroke="#a9c5d6" strokeWidth="2.2" strokeLinecap="round" opacity="0.7">
                  <path d="M 232 284 H 248" />
                  <path d="M 229 292 H 247" />
                </g>
                <circle
                  cx="254"
                  cy="262"
                  r="3.6"
                  fill="#e9f6fc"
                  stroke="#8eafc1"
                  strokeWidth="1.4"
                />
                {/* Pods cast soft shadows onto the shell. */}
                <ellipse
                  cx="148"
                  cy="156"
                  rx="16"
                  ry="10"
                  transform="rotate(-55 148 156)"
                  fill="#4f7388"
                  opacity="0.2"
                  filter="url(#pet-soft-blur)"
                />
                <ellipse
                  cx="212"
                  cy="156"
                  rx="16"
                  ry="10"
                  transform="rotate(55 212 156)"
                  fill="#4f7388"
                  opacity="0.2"
                  filter="url(#pet-soft-blur)"
                />
                <ellipse
                  cx="104"
                  cy="246"
                  rx="12"
                  ry="9"
                  fill="#54788c"
                  opacity="0.16"
                  filter="url(#pet-soft-blur)"
                />
                <ellipse
                  cx="256"
                  cy="246"
                  rx="12"
                  ry="9"
                  fill="#54788c"
                  opacity="0.16"
                  filter="url(#pet-soft-blur)"
                />
              </g>

              {/* Small mounting pads where the energy links meet the shell. */}
              <g transform="translate(146 136)">
                <circle r="6.5" fill="url(#pet-metal)" stroke={INK} strokeWidth="2" />
                <circle r="2.4" fill="#35505f" />
              </g>
              <g transform="translate(214 136)">
                <circle r="6.5" fill="url(#pet-metal)" stroke={INK} strokeWidth="2" />
                <circle r="2.4" fill="#35505f" />
              </g>
              <g transform="translate(96 240)">
                <circle r="5.5" fill="url(#pet-metal)" stroke={INK} strokeWidth="1.8" />
                <circle r="2" fill="#35505f" />
              </g>
              <g transform="translate(264 240)">
                <circle r="5.5" fill="url(#pet-metal)" stroke={INK} strokeWidth="1.8" />
                <circle r="2" fill="#35505f" />
              </g>

              {/* Visor recess shadow, then the bezel stack. */}
              <ellipse
                cx="174"
                cy="221"
                rx="87"
                ry="78"
                fill="#3f657a"
                opacity="0.18"
                filter="url(#pet-shadow-blur)"
              />
              <g transform="rotate(-7 168 204)">
                <ellipse
                  cx="168"
                  cy="204"
                  rx="82"
                  ry="75"
                  fill="url(#pet-bezel)"
                  stroke={INK}
                  strokeWidth="3.2"
                />
                <path
                  d="M 103 208 C 108 166 134 140 166 131"
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth="3.4"
                  strokeLinecap="round"
                  opacity="0.8"
                />
                <ellipse
                  cx="168"
                  cy="204"
                  rx="77"
                  ry="70"
                  fill="none"
                  stroke="#6d8b9d"
                  strokeWidth="3"
                  opacity="0.55"
                />
                <ellipse
                  cx="168"
                  cy="204"
                  rx="75"
                  ry="68"
                  fill="none"
                  stroke="url(#pet-rim)"
                  strokeWidth="6"
                  className="pet-rim"
                />
                <ellipse cx="168" cy="204" rx="71.5" ry="64.5" fill="#07121a" />
                <ellipse cx="168" cy="204" rx="70" ry="63" fill="url(#pet-visor)" />

                <g clipPath="url(#pet-visor-clip)">
                  {/* Top inner shadow and bottom cyan bounce. */}
                  <ellipse
                    cx="168"
                    cy="146"
                    rx="70"
                    ry="24"
                    fill="#000000"
                    opacity="0.35"
                    filter="url(#pet-soft-blur)"
                  />
                  <ellipse
                    cx="206"
                    cy="258"
                    rx="46"
                    ry="18"
                    fill="#3fe6ff"
                    opacity="0.16"
                    filter="url(#pet-soft-blur)"
                  />
                  <ellipse
                    cx="130"
                    cy="176"
                    rx="34"
                    ry="20"
                    transform="rotate(-28 130 176)"
                    fill="#ffffff"
                    opacity="0.16"
                    filter="url(#pet-soft-blur)"
                  />
                  <path
                    d="M 112 208 C 116 184 136 168 160 162"
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth="8"
                    strokeLinecap="round"
                    opacity="0.48"
                  />
                  <path
                    d="M 148 158 C 162 153 178 153 192 157"
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth="4"
                    strokeLinecap="round"
                    opacity="0.28"
                  />
                  <path
                    d="M 110 246 C 134 268 168 276 204 266"
                    fill="none"
                    stroke="#43e6fb"
                    strokeWidth="5"
                    strokeLinecap="round"
                    opacity="0.18"
                  />
                  <rect
                    className="pet-visor-sheen"
                    x="-40"
                    y="122"
                    width="24"
                    height="180"
                    fill="#d8ffff"
                    opacity="0.08"
                    transform="rotate(18 168 204)"
                  />
                </g>

                {/* Soft eye reflection on the glass, then the face itself. */}
                <g
                  transform="translate(168 204) translate(0 5)"
                  opacity="0.22"
                  filter="url(#pet-soft-blur)"
                  aria-hidden="true"
                >
                  <PetFace expression={expression} />
                </g>
                <g transform="translate(168 204)">
                  <g
                    className="pet-gaze"
                    style={{ transform: `translate(${lookX}px, ${lookY}px)` }}
                  >
                    <g className={`pet-face${blink ? ' is-blinking' : ''}`} key={expression}>
                      <PetFace expression={expression} />
                    </g>
                  </g>
                </g>
              </g>

              {/* Amber status port on the lower-left of the shell. */}
              <g className="pet-status-button">
                <circle
                  cx="110"
                  cy="288"
                  r="12"
                  fill="url(#pet-metal)"
                  stroke={INK}
                  strokeWidth="2.4"
                />
                <circle
                  cx="110"
                  cy="288"
                  r="8.8"
                  fill="#13262f"
                  stroke="#08141b"
                  strokeWidth="1.6"
                />
                <circle cx="110" cy="288" r="6.8" fill="url(#pet-button)" />
                <circle cx="107.4" cy="285.4" r="2.2" fill="#fff8e1" opacity="0.85" />
                <circle
                  cx="110"
                  cy="288"
                  r="10.5"
                  fill="none"
                  stroke="#64eeff"
                  strokeWidth="1"
                  opacity="0.3"
                />
              </g>

              {/* Cheek blush, on the white shell just under the visor corners. */}
              {showBlush && (
                <g className="pet-blush">
                  <g transform="translate(98 262) rotate(-10)">
                    <ellipse cx="0" cy="0" rx="17" ry="9" fill="#ff8aa6" opacity="0.42" />
                    <g stroke="#f4567a" strokeWidth="2.2" strokeLinecap="round" opacity="0.55">
                      <path d="M -8 -4 L -4 4" />
                      <path d="M 0 -4 L 4 4" />
                      <path d="M 8 -4 L 12 4" />
                    </g>
                  </g>
                  <g transform="translate(240 262) rotate(10)">
                    <ellipse cx="0" cy="0" rx="17" ry="9" fill="#ff8aa6" opacity="0.42" />
                    <g stroke="#f4567a" strokeWidth="2.2" strokeLinecap="round" opacity="0.55">
                      <path d="M -12 -4 L -8 4" />
                      <path d="M -4 -4 L 0 4" />
                      <path d="M 4 -4 L 8 4" />
                    </g>
                  </g>
                </g>
              )}
            </g>
          </g>
        </g>

        {/* Expression effects float around the robot and never inherit the action transform. */}
        <g className="pet-effects" aria-hidden="true">
          {showHearts && (
            <g className="fx-hearts">
              <g transform="translate(292 150) scale(0.72)">
                <path
                  className="fx-heart"
                  d="M 0 13 C -19 2 -24 -12 -12 -18 C -5 -21 0 -16 0 -12 C 0 -16 5 -21 12 -18 C 24 -12 19 2 0 13 Z"
                  fill="url(#pet-heart)"
                />
              </g>
              <g transform="translate(320 108) scale(0.48)">
                <path
                  className="fx-heart fx-delay-1"
                  d="M 0 13 C -19 2 -24 -12 -12 -18 C -5 -21 0 -16 0 -12 C 0 -16 5 -21 12 -18 C 24 -12 19 2 0 13 Z"
                  fill="url(#pet-heart)"
                />
              </g>
              <g transform="translate(322 204) scale(0.4)">
                <path
                  className="fx-heart fx-delay-2"
                  d="M 0 13 C -19 2 -24 -12 -12 -18 C -5 -21 0 -16 0 -12 C 0 -16 5 -21 12 -18 C 24 -12 19 2 0 13 Z"
                  fill="url(#pet-heart)"
                />
              </g>
            </g>
          )}

          {showSparkles && (
            <g className="fx-sparkles">
              <g transform="translate(300 132)">
                <path
                  className="fx-spark"
                  d="M 0 -14 L 3 -3 L 14 0 L 3 3 L 0 14 L -3 3 L -14 0 L -3 -3 Z"
                  fill="#ffe9a8"
                />
              </g>
              <g transform="translate(72 166) scale(0.66)">
                <path
                  className="fx-spark fx-delay-1"
                  d="M 0 -14 L 3 -3 L 14 0 L 3 3 L 0 14 L -3 3 L -14 0 L -3 -3 Z"
                  fill="#a9fbff"
                />
              </g>
              <g transform="translate(320 224) scale(0.52)">
                <path
                  className="fx-spark fx-delay-2"
                  d="M 0 -14 L 3 -3 L 14 0 L 3 3 L 0 14 L -3 3 L -14 0 L -3 -3 Z"
                  fill="#ffe9a8"
                />
              </g>
            </g>
          )}

          {showAnger && (
            <g transform="translate(304 116)">
              <g className="fx-anger">
                <path
                  d="M -13 0 C -7 -5 -5 -8 0 -14 C 5 -8 7 -5 13 0 C 7 5 5 8 0 14 C -5 8 -7 5 -13 0 Z"
                  fill="none"
                  stroke="#ff5f7e"
                  strokeWidth="4.4"
                  strokeLinejoin="round"
                />
                <path
                  d="M 0 -14 C 4 -8 4 8 0 14 M -13 0 C -7 -4 7 -4 13 0"
                  fill="none"
                  stroke="#ff5f7e"
                  strokeWidth="2.6"
                  opacity="0.85"
                />
              </g>
            </g>
          )}

          {showQuestion && (
            <g transform="translate(310 94)">
              <g className="fx-question">
                <text
                  x="0"
                  y="0"
                  textAnchor="middle"
                  fontFamily="'Segoe UI', system-ui, sans-serif"
                  fontSize="36"
                  fontWeight="700"
                  fill="#ffe08a"
                  stroke="#8a5a12"
                  strokeWidth="1.2"
                >
                  ?
                </text>
              </g>
            </g>
          )}

          {showTears && (
            <g className="fx-tears">
              <ellipse className="fx-tear" cx="132" cy="288" rx="5.5" ry="9" fill="#7defff" />
              <ellipse
                className="fx-tear fx-delay-1"
                cx="204"
                cy="288"
                rx="5.5"
                ry="9"
                fill="#7defff"
              />
            </g>
          )}

          {showSweat && (
            <g transform="translate(300 180)">
              <g className="fx-sweat">
                <path
                  d="M 0 -12 C 5 -4 10 2 10 7 C 10 13 5 17 0 17 C -5 17 -10 13 -10 7 C -10 2 -5 -4 0 -12 Z"
                  fill="#9ff6ff"
                  opacity="0.9"
                />
                <path
                  d="M -4 7 C -4 11 -2 13 1 13"
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth="2"
                  strokeLinecap="round"
                  opacity="0.8"
                />
              </g>
            </g>
          )}

          {showZzz && (
            <g className="fx-zzz" fontFamily="'Segoe UI', system-ui, sans-serif" fontWeight="800">
              <text
                className="fx-z fx-z1"
                x="290"
                y="138"
                fontSize="25"
                fill="#d6feff"
                stroke="#0a3444"
                strokeWidth="2"
                paintOrder="stroke"
              >
                Z
              </text>
              <text
                className="fx-z fx-z2"
                x="310"
                y="110"
                fontSize="19"
                fill="#a9fbff"
                stroke="#0a3444"
                strokeWidth="1.8"
                paintOrder="stroke"
              >
                Z
              </text>
              <text
                className="fx-z fx-z3"
                x="326"
                y="84"
                fontSize="14"
                fill="#7defff"
                stroke="#0a3444"
                strokeWidth="1.6"
                paintOrder="stroke"
              >
                Z
              </text>
            </g>
          )}

          {showSpeed && (
            <g className="fx-speed" stroke="#63edff" strokeLinecap="round" fill="none">
              <path className="fx-speed-line" d="M 30 180 H 58" strokeWidth="4" opacity="0.75" />
              <path
                className="fx-speed-line fx-delay-1"
                d="M 22 202 H 50"
                strokeWidth="3"
                opacity="0.55"
              />
              <path
                className="fx-speed-line fx-delay-2"
                d="M 34 224 H 60"
                strokeWidth="3.5"
                opacity="0.65"
              />
              <path className="fx-speed-line" d="M 302 180 H 330" strokeWidth="4" opacity="0.75" />
              <path
                className="fx-speed-line fx-delay-1"
                d="M 310 202 H 338"
                strokeWidth="3"
                opacity="0.55"
              />
              <path
                className="fx-speed-line fx-delay-2"
                d="M 300 224 H 326"
                strokeWidth="3.5"
                opacity="0.65"
              />
            </g>
          )}
        </g>
      </g>
    </svg>
  )
}
