import * as THREE from 'three'

/**
 * Body-integrated thruster modules.
 *
 * Instead of a rocket/torpedo housing, every module is designed as a piece of
 * the pet's own shell: white ceramic volumes with rounded, low-profile forms,
 * the same dark glass, cyan trim and thin panel seams as the body face, small
 * metal-rimmed rivets and the smooth cyan teardrop flame from the classic
 * "A · Smooth" kit. The modules float detached from the shell, linked by the
 * small blue energy ellipse that sits in the gap between body and module.
 *
 * Variants (all share the same four-module layout and smooth flame):
 * - shell:    elongated low white ceramic shell with long dark body-panel
 *             seams, two transverse ribs, a raised white spine, a cyan accent
 *             line and a recessed oval mouth (no lens/porthole). Its flame is
 *             longer and slimmer and carries stylised Mach shock-diamond bands.
 * - crescent: low crescent/U shell cradling the flame base, flush panel feel
 *             with a cyan inner lip, mounted on a small white pad.
 * - visor:    white collar carrying a shallow dark glass visor over a cyan core,
 *             echoing the pet's face; the flame leaves through the visor.
 * - halo:     minimal white collar with a thin spinning cyan halo ring, dark
 *             seams and rivets; the flame passes straight through the middle.
 *
 * Everything is procedural volumetric geometry (lofts, tori, ellipsoids,
 * domed patches); there are no flat cards, sprites, textures or external
 * assets. Local +X always points outward. Geometries and materials are created
 * once per factory call and shared by the four modules.
 *
 * Motion: the whole module body floats on its own slow idle drift (per-module
 * phase/frequency), trails the pet's real movement with an under-damped
 * position/rotation spring driven by setMotion(), and vector-cants its exhaust
 * with a differential flare driven by setDrive() for the idle-hover wander.
 * The flame keeps its own bend/flutter spring on top of that. setDeploy(0)
 * eases the modules toward the pet centre at a fraction of their scale so the
 * opaque body hides them for sleep, without any visibility flips.
 */

export const INTEGRATED_STYLES = Object.freeze(['shell', 'crescent', 'visor', 'halo'])

export const INTEGRATED_STYLE_LABELS = Object.freeze({
  shell: 'I1 · Shell pod',
  crescent: 'I2 · Crescent pod',
  visor: 'I3 · Visor pod',
  halo: 'I4 · Halo collar'
})

const Z_AXIS = new THREE.Vector3(0, 0, 1)
const DEG = Math.PI / 180

const PALETTE = Object.freeze({
  white: 0xf7fcff,
  whiteDim: 0xe9f5fc,
  ink: 0x0e2633,
  glass: 0x040c13,
  cyan: 0x06b2cf,
  cyanEmissive: 0x0a9fc0,
  cyanHighlight: 0x9ffcff,
  metal: 0x8fa2ad,
  rivetHead: 0x243842,
  energy: 0x2fc8ff,
  energyGlow: 0x4fdcff
})

// Four-module detached layout used by the pet.
const LAYOUT = Object.freeze([
  Object.freeze({
    id: 'top-left',
    position: Object.freeze([-1.0, 1.15, 0]),
    angle: 125,
    baseScale: 1
  }),
  Object.freeze({
    id: 'top-right',
    position: Object.freeze([1.0, 1.15, 0]),
    angle: 55,
    baseScale: 1
  }),
  Object.freeze({
    id: 'bottom-left',
    position: Object.freeze([-1.15, -0.95, 0]),
    angle: 220,
    baseScale: 0.82
  }),
  Object.freeze({
    id: 'bottom-right',
    position: Object.freeze([1.15, -0.95, 0]),
    angle: 320,
    baseScale: 0.82
  })
])

/** Every thruster is swept 45 degrees toward the back of the pet. */
const BACK_CANT_Y = THREE.MathUtils.degToRad(45)

// Smooth cyan teardrop flame.
// Kept slender on purpose: the housings are short and low so the flame still
// reads as the main volume without a rocket silhouette.
const FLAME = Object.freeze({
  length: 0.9,
  baseRadius: 0.104,
  maxRadius: 0.15,
  profileSegments: 22,
  radialSegments: 24,
  coreLengthFactor: 0.84,
  coreRadiusFactor: 0.48,
  coreProfileSegments: 12,
  coreRadialSegments: 14
})

// Small tilted blue ellipse floating in the gap between body and module.
const ENERGY_LINK = Object.freeze({
  radius: 0.075,
  tube: 0.007,
  glowTube: 0.02,
  tiltY: 0.14,
  tiltZ: 0.12,
  scaleY: 1.06,
  scaleZ: 0.8
})

// Transparent parts need a stable draw order: energy behind the flame, then
// the flame shell, the hot core, details and finally the visor glass.
const RENDER_ORDER = Object.freeze({
  energy: 2,
  flame: 3,
  core: 4,
  spark: 5,
  glass: 6
})

const DEFAULT_GLOW = 0.45

// Motion-reactive flame spring. Slightly under-damped so quick moves leave a
// soft trailing wobble behind the flame.
const MOTION = Object.freeze({
  stiffness: 72,
  damping: 12.5,
  bendPerSpeedZ: 0.14,
  bendPerSpeedY: 0.12,
  bendLimitZ: 0.32,
  bendLimitY: 0.28,
  rollPerAngular: 0.05,
  rollLimit: 0.26,
  stretchPerSpeed: 0.06,
  stretchLimit: 0.15,
  flutterPerSpeed: 0.008,
  flutterLimit: 0.045,
  flutterSpeed: 9,
  flutterSmoothRate: 6,
  maxSpeed: 8,
  minDt: 1 / 240,
  maxDt: 1 / 20,
  defaultDt: 1 / 60
})

// Whole-module idle floating. Every module gets its own phase and slightly
// different frequency per axis, so the four never move in lockstep. Each term
// starts at zero at t=0 (sin(w t + p) - sin(p)) so the modules sit exactly on
// their layout pose on load and then drift into the float without a pop.
const IDLE = Object.freeze({
  posAmpX: 0.015,
  posAmpY: 0.014,
  posAmpZ: 0.012,
  posFreqX: Math.PI * 2 * 0.62,
  posFreqY: Math.PI * 2 * 0.83,
  posFreqZ: Math.PI * 2 * 0.71,
  rotAmpX: 0.029,
  rotAmpY: 0.023,
  rotAmpZ: 0.019,
  rotFreqX: Math.PI * 2 * 0.58,
  rotFreqY: Math.PI * 2 * 0.77,
  rotFreqZ: Math.PI * 2 * 0.61
})

// Whole-module secondary motion lag. The module body trails the pet's real
// movement with an under-damped spring (stiffness 34, damping 8 => damping
// ratio ~0.69), so starts/stops leave a soft follow-through wobble that settles
// back into the idle float. All limits are local to the module.
const LAG = Object.freeze({
  posVelocityGain: 0.012,
  posAccelerationGain: 0.0022,
  posAxisLimit: 0.06,
  posLimit: 0.08,
  rotVelocityGain: 0.033,
  rotAccelerationGain: 0.0032,
  rotAxisLimit: 0.14,
  rotLimit: 0.18,
  stiffness: 34,
  damping: 8,
  maxAcceleration: 40,
  maxAngularAcceleration: 60,
  maxDt: 1 / 20
})

// Idle-hover drive: the four modules vector their exhaust opposite the world
// travel direction and flare differentially, so they visibly steer the pet
// instead of just wobbling. Blends over idle sway and motion lag.
const DRIVE = Object.freeze({
  maxAngle: 0.27,
  influenceBase: 0.95,
  influenceVariation: 0.12,
  flareGain: 0.13,
  globalGlowGain: 0.15,
  stiffness: 30,
  damping: 9,
  throttleSmoothRate: 6,
  directionSmoothRate: 5,
  flareSmoothRate: 8,
  directionEpsilon: 1e-4
})

// Retract / deploy for the sleep sequence. The stored factor eases from 0
// (modules tucked inside the opaque body sphere) to 1 (normal deployed pose):
// root position collapses toward the pet centre, root scale shrinks, and the
// idle/lag/drive offsets are gated by the same factor so hidden modules do not
// jitter. Timing: ~95% of the move in about a second.
const DEPLOY = Object.freeze({
  minScale: 0.12,
  minPosition: 0.24,
  energyMin: 0.2,
  easeRate: 3.4,
  snapEpsilon: 0.0004
})

// ---------------------------------------------------------------------------
// Style constants
// ---------------------------------------------------------------------------

// I1 · Shell pod: elongated, wider low rounded white ceramic shell with dark
// panel seams running along its length, a raised white spine, two transverse
// ribs and a recessed oval mouth. No lens/porthole; the smooth flame leaves the
// mouth and carries bright Mach shock-diamond bands.
const SHELL_POD = Object.freeze({
  rearX: -0.16,
  length: 0.38,
  maxRadius: 0.166,
  scaleY: 0.62,
  scaleZ: 1,
  profileSegments: 34,
  radialSegments: 40,
  frontRimRadius: 0.096,
  throatStartX: 0.12,
  throatEndX: 0.218,
  throatRadius: 0.0827,
  mouthSeamX: 0.2192,
  mouthSeamRadius: 0.0975,
  mouthSeamTube: 0.0032,
  throatRingX: 0.208,
  throatRingRadius: 0.076,
  throatRingTube: 0.0032,
  seamX: -0.058,
  ribX: 0.105,
  seamTube: 0.0024,
  longSeamAngle: 0.55,
  longSeamX: [-0.145, 0.205],
  longSeamTube: 0.0022,
  cyanSeamAngle: -1.05,
  cyanSeamX: [-0.04, 0.205],
  cyanSeamTube: 0.0022,
  spineTube: 0.0085,
  spineX: [-0.15, 0.205],
  rivetRimRadius: 0.0095,
  rivetRimTube: 0.0022,
  rivetHeadRadius: 0.0068,
  flameStartX: 0.222,
  energyLinkX: -0.315
})

// Shell flame scaling: longer than the shared smooth teardrop, and now wider
// again so the plume matches the broader body-matched shell.
const SHELL_FLAME = Object.freeze({
  lengthScale: 1.16,
  radiusScale: 0.924
})

// I2 · Crescent pod: a tapered swept crescent cradling the flame base, with a
// thin white mounting pad behind it.
const CRESCENT = Object.freeze({
  centerX: 0.1,
  radius: 0.175,
  startAngle: 100 * DEG,
  endAngle: 260 * DEG,
  halfWidth: 0.048,
  halfDepth: 0.072,
  taperPower: 0.6,
  minTaper: 0.16,
  segments: 56,
  radialSegments: 14,
  lipTube: 0.0045,
  seamTube: 0.0026,
  mountX: -0.13,
  mountScaleX: 0.095,
  mountScaleY: 0.12,
  mountScaleZ: 0.145,
  sensorX: -0.14,
  flameStartX: 0.055,
  energyLinkX: -0.31
})

// I3 · Visor pod: rounded white collar with a shallow oval glass visor and a
// cyan core behind it, framed like the pet's face.
const VISOR = Object.freeze({
  rearX: -0.21,
  length: 0.27,
  maxRadius: 0.185,
  frontRadius: 0.17,
  scaleY: 0.82,
  profileSegments: 26,
  radialSegments: 34,
  frontFaceX: 0.06,
  backPlateHalfWidth: 0.128,
  backPlateHalfHeight: 0.098,
  backPlateRise: 0.003,
  glassHalfWidth: 0.135,
  glassHalfHeight: 0.115,
  glassRise: 0.026,
  rimHalfWidth: 0.135,
  rimHalfHeight: 0.115,
  rimTube: 0.0045,
  seamHalfWidth: 0.141,
  seamHalfHeight: 0.121,
  bezelHalfWidth: 0.147,
  bezelHalfHeight: 0.127,
  bezelTube: 0.01,
  coreX: 0.068,
  coreScaleX: 0.018,
  coreScaleY: 0.08,
  coreScaleZ: 0.1,
  seamX: -0.06,
  seamTube: 0.0032,
  flameStartX: 0.095,
  energyLinkX: -0.33
})

// I4 · Halo collar: minimal white donut collar on a slim neck, with one thin
// spinning cyan halo ring and a small back cap.
const HALO = Object.freeze({
  collarX: 0.1,
  collarRadius: 0.17,
  collarTube: 0.045,
  collarScaleY: 0.88,
  innerSeamRadius: 0.127,
  innerSeamTube: 0.0035,
  innerLipRadius: 0.129,
  innerLipTube: 0.004,
  innerLipX: 0.112,
  neckStartX: -0.1,
  neckEndX: 0.07,
  neckRadiusBack: 0.058,
  neckRadiusFront: 0.07,
  neckSeamX: 0.066,
  neckSeamRadius: 0.0715,
  neckSeamTube: 0.003,
  mountX: -0.155,
  mountScaleX: 0.055,
  mountScaleY: 0.095,
  mountScaleZ: 0.095,
  backCapX: -0.208,
  backCapScaleX: 0.016,
  backCapScaleY: 0.055,
  backCapScaleZ: 0.055,
  backDotX: -0.222,
  backDotRadius: 0.01,
  haloX: 0.215,
  haloRadius: 0.215,
  haloTube: 0.0045,
  haloGlowTube: 0.013,
  haloNodeRadius: 0.0095,
  haloNodeCount: 3,
  flameStartX: 0.09,
  energyLinkX: -0.3
})

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

function smoothStep(value) {
  const t = THREE.MathUtils.clamp(value, 0, 1)
  return t * t * (3 - 2 * t)
}

/**
 * Volumetric loft around +X. Rings are wrapped (not duplicated) so the seam
 * stays smooth-shaded. The cross-section can be elliptic and the start/end can
 * be capped or closed to a tip.
 */
function createLoftGeometry(options) {
  const {
    length,
    profileSegments = 24,
    radialSegments = 28,
    radiusAt,
    scaleY = 1,
    scaleZ = 1,
    capStart = false,
    capEnd = false,
    pointedEnd = false
  } = options

  const ringCount = pointedEnd ? profileSegments : profileSegments + 1
  const positions = []
  const indices = []

  for (let i = 0; i < ringCount; i += 1) {
    const t = i / profileSegments
    const x = length * t
    const radius = Math.max(0, radiusAt(t))
    for (let j = 0; j < radialSegments; j += 1) {
      const angle = (Math.PI * 2 * j) / radialSegments
      positions.push(
        x,
        Math.cos(angle) * radius * scaleY,
        Math.sin(angle) * radius * scaleZ
      )
    }
  }

  for (let i = 0; i < ringCount - 1; i += 1) {
    for (let j = 0; j < radialSegments; j += 1) {
      const next = (j + 1) % radialSegments
      const a = i * radialSegments + j
      const b = i * radialSegments + next
      const c = (i + 1) * radialSegments + j
      const d = (i + 1) * radialSegments + next
      indices.push(a, b, c, b, d, c)
    }
  }

  if (pointedEnd) {
    const tipIndex = positions.length / 3
    positions.push(length, 0, 0)
    const lastRingStart = (ringCount - 1) * radialSegments
    for (let j = 0; j < radialSegments; j += 1) {
      const next = (j + 1) % radialSegments
      indices.push(lastRingStart + j, lastRingStart + next, tipIndex)
    }
  } else if (capEnd) {
    const lastRingStart = (ringCount - 1) * radialSegments
    const centerIndex = positions.length / 3
    positions.push(length, 0, 0)
    for (let j = 0; j < radialSegments; j += 1) {
      const next = (j + 1) % radialSegments
      indices.push(centerIndex, lastRingStart + j, lastRingStart + next)
    }
  }

  if (capStart) {
    const centerIndex = positions.length / 3
    positions.push(0, 0, 0)
    for (let j = 0; j < radialSegments; j += 1) {
      const next = (j + 1) % radialSegments
      indices.push(centerIndex, next, j)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/** Torus with its ring axis along +X (lies in the YZ plane). */
function createTorusXGeometry(radius, tube, radialSegments = 8, tubularSegments = 36) {
  const geometry = new THREE.TorusGeometry(radius, tube, radialSegments, tubularSegments)
  geometry.rotateY(Math.PI / 2)
  geometry.computeBoundingSphere()
  return geometry
}

/** Cylinder with its axis along +X; radiusTop ends up on the +X side. */
function createCylinderXGeometry(
  radiusTop,
  radiusBottom,
  height,
  radialSegments = 22,
  openEnded = false
) {
  const geometry = new THREE.CylinderGeometry(
    radiusTop,
    radiusBottom,
    height,
    radialSegments,
    1,
    openEnded
  )
  geometry.rotateZ(-Math.PI / 2)
  geometry.computeBoundingSphere()
  return geometry
}

/** Closed tube following an ellipse centred on the origin in the XY plane. */
function createOvalRingGeometry(halfWidth, halfHeight, tube, radialSegments = 6, steps = 48) {
  const points = []
  for (let i = 0; i < steps; i += 1) {
    const angle = (i / steps) * Math.PI * 2
    points.push(
      new THREE.Vector3(Math.cos(angle) * halfWidth, Math.sin(angle) * halfHeight, 0)
    )
  }
  const curve = new THREE.CatmullRomCurve3(points, true, 'centripetal')
  const geometry = new THREE.TubeGeometry(curve, steps * 2, tube, radialSegments, true)
  geometry.computeBoundingSphere()
  return geometry
}

/**
 * Domed oval patch in the XY plane, bulging towards +Z. An optional base
 * height function lets the patch follow a curved host surface (used for the
 * shell pod visor slit) instead of floating above it.
 */
function createDomePatchGeometry(options) {
  const {
    halfWidth,
    halfHeight,
    rise,
    radialSegments = 44,
    ringCount = 8,
    centerX = 0,
    centerY = 0,
    baseAt = null
  } = options

  const positions = []
  const indices = []

  const push = (x, y) => {
    const base = baseAt ? baseAt(x, y) : 0
    const u2 = (x - centerX) / halfWidth
    const v2 = (y - centerY) / halfHeight
    const lift = rise * Math.pow(Math.max(0, 1 - (u2 * u2 + v2 * v2)), 1.5)
    positions.push(x, y, base + lift)
  }

  push(centerX, centerY)
  for (let ring = 1; ring <= ringCount; ring += 1) {
    const t = ring / ringCount
    for (let j = 0; j < radialSegments; j += 1) {
      const angle = (j / radialSegments) * Math.PI * 2
      push(
        centerX + halfWidth * t * Math.cos(angle),
        centerY + halfHeight * t * Math.sin(angle)
      )
    }
  }

  for (let j = 0; j < radialSegments; j += 1) {
    indices.push(0, 1 + j, 1 + ((j + 1) % radialSegments))
  }
  for (let ring = 1; ring < ringCount; ring += 1) {
    const inner = 1 + (ring - 1) * radialSegments
    const outer = inner + radialSegments
    for (let j = 0; j < radialSegments; j += 1) {
      const next = (j + 1) % radialSegments
      indices.push(inner + j, outer + j, outer + next)
      indices.push(inner + j, outer + next, inner + next)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/** Oval trim ring laid on a curved host surface (non-planar closed tube). */
function createSurfaceOvalRingGeometry(options) {
  const {
    halfWidth,
    halfHeight,
    centerX = 0,
    centerY = 0,
    baseAt,
    lift = 0,
    tube,
    radialSegments = 6,
    steps = 48
  } = options
  const points = []
  for (let i = 0; i < steps; i += 1) {
    const angle = (i / steps) * Math.PI * 2
    const x = centerX + Math.cos(angle) * halfWidth
    const y = centerY + Math.sin(angle) * halfHeight
    points.push(new THREE.Vector3(x, y, baseAt(x, y) + lift))
  }
  const curve = new THREE.CatmullRomCurve3(points, true, 'centripetal')
  const geometry = new THREE.TubeGeometry(curve, steps * 2, tube, radialSegments, true)
  geometry.computeBoundingSphere()
  return geometry
}

/** Closed blunt-ended tube from a list of points. */
function createTubeFromPoints(points, tube, radialSegments = 6, tubularSegments = 64) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal')
  const geometry = new THREE.TubeGeometry(curve, tubularSegments, tube, radialSegments, false)
  geometry.computeBoundingSphere()
  return geometry
}

function crescentTaper(t) {
  const wave = Math.max(0, Math.sin(Math.PI * t))
  return CRESCENT.minTaper + (1 - CRESCENT.minTaper) * Math.pow(wave, CRESCENT.taperPower)
}

function crescentArcAngle(t) {
  return CRESCENT.startAngle + (CRESCENT.endAngle - CRESCENT.startAngle) * t
}

function crescentArcPoint(t, radialOffset = 0, zOffset = 0) {
  const angle = crescentArcAngle(t)
  const radius = CRESCENT.radius + radialOffset
  return new THREE.Vector3(
    CRESCENT.centerX + radius * Math.cos(angle),
    radius * Math.sin(angle),
    zOffset
  )
}

/** Tapered crescent volume swept along a circular arc in the XY plane. */
function createCrescentGeometry() {
  const positions = []
  const indices = []
  const { segments, radialSegments, centerX, radius, halfWidth, halfDepth } = CRESCENT

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments
    const angle = crescentArcAngle(t)
    const taper = crescentTaper(t)
    const width = halfWidth * taper
    const depth = halfDepth * taper
    const nx = Math.cos(angle)
    const ny = Math.sin(angle)
    const cx = centerX + radius * nx
    const cy = radius * ny
    for (let j = 0; j < radialSegments; j += 1) {
      const phi = (Math.PI * 2 * j) / radialSegments
      const radial = Math.cos(phi) * width
      positions.push(cx + nx * radial, cy + ny * radial, Math.sin(phi) * depth)
    }
  }

  const row = radialSegments
  // Reversed winding (a, c, b) because the sweep runs in the XY plane: this
  // keeps the computed normals pointing out of the crescent.
  for (let i = 0; i < segments; i += 1) {
    for (let j = 0; j < radialSegments; j += 1) {
      const next = (j + 1) % radialSegments
      const a = i * row + j
      const b = i * row + next
      const c = (i + 1) * row + j
      const d = (i + 1) * row + next
      indices.push(a, c, b, b, c, d)
    }
  }

  const startCenter = positions.length / 3
  const startPoint = crescentArcPoint(0)
  positions.push(startPoint.x, startPoint.y, startPoint.z)
  for (let j = 0; j < radialSegments; j += 1) {
    const next = (j + 1) % radialSegments
    indices.push(startCenter, j, next)
  }

  const endCenter = positions.length / 3
  const endPoint = crescentArcPoint(1)
  positions.push(endPoint.x, endPoint.y, endPoint.z)
  const endStart = segments * row
  for (let j = 0; j < radialSegments; j += 1) {
    const next = (j + 1) % radialSegments
    indices.push(endCenter, endStart + next, endStart + j)
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/** Trim/glow tube following the crescent arc at a given radial offset. */
function createCrescentTubeGeometry(options) {
  const {
    tube,
    radialOffsetAt,
    startT = 0.04,
    endT = 0.96,
    count = 36,
    radialSegments = 6,
    zOffset = 0
  } = options
  const points = []
  for (let i = 0; i <= count; i += 1) {
    const t = startT + (endT - startT) * (i / count)
    points.push(crescentArcPoint(t, radialOffsetAt(t), zOffset))
  }
  return createTubeFromPoints(points, tube, radialSegments, count * 2)
}

// ---- shell pod surface helpers -------------------------------------------

/** Radius of the shell pod at normalised axial position t (0 = rear). */
function shellPodRadius(t) {
  if (t <= 0) return SHELL_POD.maxRadius * 0.1
  if (t < 0.26) {
    const s = t / 0.26
    return (
      SHELL_POD.maxRadius * 0.1 +
      (SHELL_POD.maxRadius - SHELL_POD.maxRadius * 0.1) *
        Math.pow(Math.sin((s * Math.PI) / 2), 0.82)
    )
  }
  if (t < 0.72) return SHELL_POD.maxRadius - 0.01 * ((t - 0.26) / 0.46)
  return (
    SHELL_POD.maxRadius -
    0.01 -
    (SHELL_POD.maxRadius - 0.01 - SHELL_POD.frontRimRadius) *
      Math.pow((t - 0.72) / 0.28, 1.35)
  )
}

function shellPodRadiusAtX(x) {
  return shellPodRadius((x - SHELL_POD.rearX) / SHELL_POD.length)
}

/** Height of the pod shell on its +Z side at a local (x, y) position. */
function shellPodSurfaceZ(x, y) {
  const radius = shellPodRadiusAtX(x)
  const semiY = radius * SHELL_POD.scaleY
  const semiZ = radius * SHELL_POD.scaleZ
  const ratio = semiY > 1e-6 ? y / semiY : 0
  return semiZ * Math.sqrt(Math.max(0, 1 - ratio * ratio))
}

/** Outward normal of the shell pod at a local (x, y) position. */
function shellPodNormalAt(x, y) {
  const step = 0.002
  const dzdx =
    (shellPodSurfaceZ(x + step, y) - shellPodSurfaceZ(x - step, y)) / (2 * step)
  const dzdy =
    (shellPodSurfaceZ(x, y + step) - shellPodSurfaceZ(x, y - step)) / (2 * step)
  return new THREE.Vector3(-dzdx, -dzdy, 1).normalize()
}

/**
 * Points of a longitudinal seam on the shell: a line running along +X on the
 * pod surface at a fixed angle around the cross-section (0 = +Z side, positive
 * towards +Y). Used for the long body-panel lines and the cyan accent line.
 */
function shellPodLongitudinalPoints(angle, xRange, steps = 30, lift = 0.0012) {
  const points = []
  const scaleY = SHELL_POD.scaleY
  const sin = Math.sin(angle)
  const cos = Math.cos(angle)
  for (let i = 0; i <= steps; i += 1) {
    const x = xRange[0] + ((xRange[1] - xRange[0]) * i) / steps
    const radius = shellPodRadiusAtX(x)
    points.push(
      new THREE.Vector3(
        x,
        sin * radius * scaleY + sin * lift,
        cos * radius + cos * lift
      )
    )
  }
  return points
}

/** Radius of the visor housing at normalised axial position t (0 = rear). */
function visorHousingRadius(t) {
  if (t <= 0) return VISOR.maxRadius * 0.1
  if (t < 0.28) {
    const s = t / 0.28
    return (
      VISOR.maxRadius * 0.1 +
      (VISOR.maxRadius - VISOR.maxRadius * 0.1) *
        Math.pow(Math.sin((s * Math.PI) / 2), 0.72)
    )
  }
  if (t < 0.8) return VISOR.maxRadius - 0.012 * ((t - 0.28) / 0.52)
  return 0.173 - 0.003 * ((t - 0.8) / 0.2)
}

// ---- shared part builders -------------------------------------------------

function buildFlameParts(track, options = {}) {
  const lengthScale = Number.isFinite(options.lengthScale) ? options.lengthScale : 1
  const radiusScale = Number.isFinite(options.radiusScale) ? options.radiusScale : 1
  const flameLength = FLAME.length * lengthScale

  return [
    {
      name: 'flame-outer',
      geometry: track(
        createLoftGeometry({
          length: flameLength,
          profileSegments: FLAME.profileSegments,
          radialSegments: FLAME.radialSegments,
          capStart: true,
          pointedEnd: true,
          radiusAt: (t) => teardropFlameRadius(t) * radiusScale
        })
      ),
      material: 'flame',
      renderOrder: RENDER_ORDER.flame
    },
    {
      name: 'flame-core',
      geometry: track(
        createLoftGeometry({
          length: flameLength * FLAME.coreLengthFactor,
          profileSegments: FLAME.coreProfileSegments,
          radialSegments: FLAME.coreRadialSegments,
          capStart: true,
          pointedEnd: true,
          radiusAt: (t) => teardropFlameRadius(t) * FLAME.coreRadiusFactor * radiusScale
        })
      ),
      material: 'core',
      position: [-0.012, 0, 0],
      renderOrder: RENDER_ORDER.core
    }
  ]
}

/**
 * Add two relative morph targets to a flame part: one bends the tip in +Y,
 * one in +Z, using a quadratic curve so the plume actually curves instead of
 * just rotating like a rigid cone. Mach-ring geometries get the same targets,
 * so they inherit the curve and stay embedded in the flame.
 */
function addBendMorph(geometry, length) {
  const position = geometry.attributes?.position
  if (!position || geometry.morphAttributes?.position?.length) return
  const count = position.count
  const bendY = new Float32Array(count * 3)
  const bendZ = new Float32Array(count * 3)
  for (let i = 0; i < count; i += 1) {
    const t = THREE.MathUtils.clamp(position.getX(i) / Math.max(length, 1e-5), 0, 1)
    const curve = t * t
    bendY[i * 3 + 1] = curve
    bendZ[i * 3 + 2] = curve
  }
  geometry.morphAttributes.position = [
    new THREE.Float32BufferAttribute(bendY, 3),
    new THREE.Float32BufferAttribute(bendZ, 3)
  ]
  geometry.morphTargetsRelative = true
  geometry.computeBoundingSphere()
  if (geometry.boundingSphere) geometry.boundingSphere.radius *= 1.6
}

/**
 * Smooth teardrop flame for the shell variant, scaled longer and slimmer, plus
 * stylised Mach shock-diamond ring bands: three additive cyan/white rings
 * inside the plume. Kept inside the teardrop silhouette so the outline stays
 * clean; additive + bloom-safe.
 */
function buildShellFlameParts(track) {
  const parts = buildFlameParts(track, SHELL_FLAME)
  const flameLength = FLAME.length * SHELL_FLAME.lengthScale
  const radiusScale = SHELL_FLAME.radiusScale

  const ringPositions = [0.22, 0.44, 0.66]
  for (const t of ringPositions) {
    const ringRadius = teardropFlameRadius(t) * radiusScale * 0.82
    const ringGeometry = track(
      createTorusXGeometry(ringRadius, 0.0055, 6, 28)
    )
    ringGeometry.translate(t * flameLength, 0, 0)
    ringGeometry.computeBoundingSphere()
    parts.push({
      name: 'shell-mach-ring',
      geometry: ringGeometry,
      material: 'mach',
      machT: t,
      machRadius: ringRadius,
      renderOrder: RENDER_ORDER.spark
    })
  }

  for (const part of parts) addBendMorph(part.geometry, flameLength)

  return parts
}

function buildEnergyLinkParts(track) {
  const rotation = [0, ENERGY_LINK.tiltY, ENERGY_LINK.tiltZ]
  const scale = [1, ENERGY_LINK.scaleY, ENERGY_LINK.scaleZ]
  return {
    x: 0,
    parts: [
      {
        name: 'energy-link',
        geometry: track(createTorusXGeometry(ENERGY_LINK.radius, ENERGY_LINK.tube, 8, 32)),
        material: 'energy',
        rotation,
        scale,
        renderOrder: RENDER_ORDER.energy
      },
      {
        name: 'energy-link-glow',
        geometry: track(
          createTorusXGeometry(ENERGY_LINK.radius, ENERGY_LINK.glowTube, 6, 24)
        ),
        material: 'energyGlow',
        rotation,
        scale,
        renderOrder: RENDER_ORDER.energy
      }
    ]
  }
}

/**
 * Tiny metal-rimmed rivet with a flattened dark head, matching the body
 * rivets. The normal maps the rivet's local +Z onto the host surface.
 */
function buildRivetParts(rimGeometry, headGeometry, position, normal, scale = 1) {
  const quaternion = new THREE.Quaternion().setFromUnitVectors(Z_AXIS, normal.clone().normalize())
  const quaternionArray = [quaternion.x, quaternion.y, quaternion.z, quaternion.w]
  return [
    {
      name: 'rivet-rim',
      geometry: rimGeometry,
      material: 'metal',
      position: [position.x, position.y, position.z],
      quaternion: quaternionArray,
      scale: [scale, scale, scale]
    },
    {
      name: 'rivet-head',
      geometry: headGeometry,
      material: 'rivetHead',
      position: [position.x, position.y, position.z],
      quaternion: quaternionArray,
      scale: [scale, scale, scale * 0.5]
    }
  ]
}

// ---------------------------------------------------------------------------
// Kits
// ---------------------------------------------------------------------------

/** Flame radius profile of the smooth teardrop (0 base .. 1 tip). */
function teardropFlameRadius(t) {
  if (t < 0.16) {
    return FLAME.baseRadius + (FLAME.maxRadius - FLAME.baseRadius) * smoothStep(t / 0.16)
  }
  const s = (t - 0.16) / 0.84
  return FLAME.maxRadius * Math.pow(1 - s, 1.35)
}

/**
 * I1 · Shell pod. An elongated, low white ceramic shell with long dark panel
 * seams, two transverse ribs, a raised white spine and a recessed oval mouth;
 * the smooth, slimmer flame grows out of it. There is no lens or porthole: the
 * shell reads as a white body panel. The flame carries Mach shock-diamond
 * bands.
 */
function buildShellKit(track) {
  const rivetRim = track(
    new THREE.TorusGeometry(
      SHELL_POD.rivetRimRadius,
      SHELL_POD.rivetRimTube,
      8,
      18
    )
  )
  const rivetHead = track(
    new THREE.SphereGeometry(SHELL_POD.rivetHeadRadius, 10, 8)
  )

  const podGeometry = track(
    createLoftGeometry({
      length: SHELL_POD.length,
      profileSegments: SHELL_POD.profileSegments,
      radialSegments: SHELL_POD.radialSegments,
      scaleY: SHELL_POD.scaleY,
      scaleZ: SHELL_POD.scaleZ,
      capStart: true,
      radiusAt: shellPodRadius
    })
  )
  podGeometry.translate(SHELL_POD.rearX, 0, 0)
  podGeometry.computeBoundingSphere()

  // Thin dark socket seam at the mouth rim; no white collar or lip.
  const mouthSeamGeometry = track(
    createTorusXGeometry(
      SHELL_POD.mouthSeamRadius,
      SHELL_POD.mouthSeamTube,
      6,
      44
    )
  )
  mouthSeamGeometry.scale(1, SHELL_POD.scaleY, SHELL_POD.scaleZ)
  mouthSeamGeometry.translate(SHELL_POD.mouthSeamX, 0, 0)
  mouthSeamGeometry.computeBoundingSphere()

  const throatGeometry = track(
    createLoftGeometry({
      length: SHELL_POD.throatEndX - SHELL_POD.throatStartX,
      profileSegments: 14,
      radialSegments: 28,
      scaleY: SHELL_POD.scaleY,
      scaleZ: SHELL_POD.scaleZ,
      capStart: true,
      radiusAt: (t) =>
        SHELL_POD.throatRadius *
        Math.pow(smoothStep(0.14 + 0.86 * t), 0.7)
    })
  )
  throatGeometry.translate(SHELL_POD.throatStartX, 0, 0)
  throatGeometry.computeBoundingSphere()

  const throatRingGeometry = track(
    createTorusXGeometry(SHELL_POD.throatRingRadius, SHELL_POD.throatRingTube, 8, 36)
  )
  throatRingGeometry.scale(1, SHELL_POD.scaleY, SHELL_POD.scaleZ)
  throatRingGeometry.translate(SHELL_POD.throatRingX, 0, 0)
  throatRingGeometry.computeBoundingSphere()

  // Two transverse body-panel ribs and two long seams down the flanks.
  const ribGeometries = []
  for (const x of [SHELL_POD.seamX, SHELL_POD.ribX]) {
    const rib = track(
      createTorusXGeometry(
        shellPodRadiusAtX(x) + 0.0012,
        SHELL_POD.seamTube,
        6,
        40
      )
    )
    rib.scale(1, SHELL_POD.scaleY, SHELL_POD.scaleZ)
    rib.translate(x, 0, 0)
    rib.computeBoundingSphere()
    ribGeometries.push(rib)
  }

  const longSeamGeometries = [
    track(
      createTubeFromPoints(
        shellPodLongitudinalPoints(SHELL_POD.longSeamAngle, SHELL_POD.longSeamX),
        SHELL_POD.longSeamTube,
        5,
        44
      )
    ),
    track(
      createTubeFromPoints(
        shellPodLongitudinalPoints(-SHELL_POD.longSeamAngle, SHELL_POD.longSeamX),
        SHELL_POD.longSeamTube,
        5,
        44
      )
    )
  ]

  // Subtle raised white spine along the crown, so the shell reads as one
  // continuous ceramic body panel instead of a socket or a machine collar.
  const spineGeometry = track(
    createTubeFromPoints(
      shellPodLongitudinalPoints(0, SHELL_POD.spineX, 30, 0.001),
      SHELL_POD.spineTube,
      8,
      48
    )
  )

  // Thin cyan accent line on the lower flank.
  const cyanSeamGeometry = track(
    createTubeFromPoints(
      shellPodLongitudinalPoints(
        SHELL_POD.cyanSeamAngle,
        SHELL_POD.cyanSeamX,
        24,
        0.0012
      ),
      SHELL_POD.cyanSeamTube,
      5,
      32
    )
  )

  const parts = [
    { name: 'shell-pod', geometry: podGeometry, material: 'white' },
    { name: 'shell-mouth-seam', geometry: mouthSeamGeometry, material: 'ink' },
    { name: 'shell-throat', geometry: throatGeometry, material: 'ink' },
    { name: 'shell-throat-ring', geometry: throatRingGeometry, material: 'accent' },
    { name: 'shell-panel-seam', geometry: ribGeometries[0], material: 'ink' },
    { name: 'shell-panel-rib', geometry: ribGeometries[1], material: 'ink' },
    { name: 'shell-long-seam', geometry: longSeamGeometries[0], material: 'ink' },
    { name: 'shell-long-seam', geometry: longSeamGeometries[1], material: 'ink' },
    { name: 'shell-spine', geometry: spineGeometry, material: 'white' },
    { name: 'shell-cyan-seam', geometry: cyanSeamGeometry, material: 'accent' }
  ]

  // Small metal rivets along the lower flank, matching the body details.
  const rivetAnchors = [
    { x: -0.099, yFactor: -0.55, mirror: false },
    { x: -0.004, yFactor: -0.55, mirror: false },
    { x: -0.045, yFactor: 0, mirror: true }
  ]
  for (const anchor of rivetAnchors) {
    const radius = shellPodRadiusAtX(anchor.x)
    const semiY = radius * SHELL_POD.scaleY
    const y = anchor.yFactor * semiY
    const surfaceZ = shellPodSurfaceZ(anchor.x, y)
    const normal = shellPodNormalAt(anchor.x, y)
    if (anchor.mirror) normal.z = -normal.z
    const position = new THREE.Vector3(
      anchor.x,
      y,
      anchor.mirror ? -surfaceZ - 0.001 : surfaceZ + 0.001
    )
    parts.push(...buildRivetParts(rivetRim, rivetHead, position, normal))
  }

  return {
    flameStartX: SHELL_POD.flameStartX,
    energyLinkX: SHELL_POD.energyLinkX,
    parts
  }
}

/**
 * I2 · Crescent pod. A low white crescent cradles the flame base like a flush
 * body-panel scoop; a cyan inner lip glows along its concave edge. A small
 * white pad with a dark glass sensor anchors it towards the body.
 */
function buildCrescentKit(track) {
  const rivetRim = track(new THREE.TorusGeometry(0.0135, 0.003, 8, 16))
  const rivetHead = track(new THREE.SphereGeometry(0.0095, 10, 8))

  const crescentGeometry = track(createCrescentGeometry())

  const lipGeometry = track(
    createCrescentTubeGeometry({
      tube: CRESCENT.lipTube,
      radialOffsetAt: (t) =>
        -(CRESCENT.halfWidth * crescentTaper(t)) + 0.0015,
      startT: 0.05,
      endT: 0.95,
      count: 34
    })
  )

  const outerSeamGeometry = track(
    createCrescentTubeGeometry({
      tube: CRESCENT.seamTube,
      radialOffsetAt: (t) =>
        CRESCENT.halfWidth * crescentTaper(t) - 0.0008,
      startT: 0.06,
      endT: 0.94,
      count: 34
    })
  )

  const mountGeometry = track(new THREE.SphereGeometry(1, 24, 18))
  mountGeometry.scale(
    CRESCENT.mountScaleX,
    CRESCENT.mountScaleY,
    CRESCENT.mountScaleZ
  )
  mountGeometry.translate(CRESCENT.mountX, 0, 0)
  mountGeometry.computeBoundingSphere()

  const backCapGeometry = track(new THREE.SphereGeometry(1, 18, 14))
  backCapGeometry.scale(0.02, 0.055, 0.06)
  backCapGeometry.translate(CRESCENT.mountX - CRESCENT.mountScaleX + 0.012, 0, 0)
  backCapGeometry.computeBoundingSphere()

  const backDotGeometry = track(new THREE.SphereGeometry(0.012, 14, 10))
  backDotGeometry.translate(CRESCENT.mountX - CRESCENT.mountScaleX - 0.008, 0, 0)
  backDotGeometry.computeBoundingSphere()

  // Small dark glass sensor nested on the pad; a dark backing keeps it glossy
  // dark instead of showing the white shell through the glass.
  const sensorRatio =
    (CRESCENT.sensorX - CRESCENT.mountX) / CRESCENT.mountScaleX
  const sensorSurfaceZ =
    CRESCENT.mountScaleZ * Math.sqrt(Math.max(0, 1 - sensorRatio * sensorRatio))
  const sensorBackGeometry = track(new THREE.SphereGeometry(1, 16, 12))
  sensorBackGeometry.scale(0.008, 0.022, 0.016)
  sensorBackGeometry.translate(
    CRESCENT.sensorX,
    0,
    sensorSurfaceZ - 0.006
  )
  sensorBackGeometry.computeBoundingSphere()
  const sensorGlassGeometry = track(new THREE.SphereGeometry(1, 18, 14))
  sensorGlassGeometry.scale(0.012, 0.028, 0.02)
  sensorGlassGeometry.translate(CRESCENT.sensorX, 0, sensorSurfaceZ - 0.004)
  sensorGlassGeometry.computeBoundingSphere()

  const parts = [
    { name: 'crescent-arc', geometry: crescentGeometry, material: 'white' },
    { name: 'crescent-inner-lip', geometry: lipGeometry, material: 'accent' },
    { name: 'crescent-outer-seam', geometry: outerSeamGeometry, material: 'ink' },
    { name: 'crescent-mount', geometry: mountGeometry, material: 'white' },
    { name: 'crescent-back-cap', geometry: backCapGeometry, material: 'ink' },
    {
      name: 'crescent-back-dot',
      geometry: backDotGeometry,
      material: 'spark',
      renderOrder: RENDER_ORDER.spark
    },
    { name: 'crescent-sensor-back', geometry: sensorBackGeometry, material: 'ink' },
    {
      name: 'crescent-sensor',
      geometry: sensorGlassGeometry,
      material: 'glass',
      renderOrder: RENDER_ORDER.glass
    }
  ]

  // Two rivets on the outward-facing shoulder of the crescent.
  for (const t of [0.3, 0.7]) {
    const angle = crescentArcAngle(t)
    const taper = crescentTaper(t)
    const radial = CRESCENT.radius + CRESCENT.halfWidth * taper * 0.62
    const position = new THREE.Vector3(
      CRESCENT.centerX + Math.cos(angle) * radial,
      Math.sin(angle) * radial,
      CRESCENT.halfDepth * taper * 0.62
    )
    const normal = new THREE.Vector3(
      Math.cos(angle) * 0.707,
      Math.sin(angle) * 0.707,
      0.707
    ).normalize()
    parts.push(...buildRivetParts(rivetRim, rivetHead, position, normal))
  }

  return {
    flameStartX: CRESCENT.flameStartX,
    energyLinkX: CRESCENT.energyLinkX,
    parts
  }
}

/**
 * I3 · Visor pod. A rounded white collar with a shallow dark glass visor over a
 * cyan core, framed by a raised white bezel, cyan rim and dark seam exactly
 * like the pet's face. The smooth flame leaves through the visor.
 */
function buildVisorKit(track) {
  const rivetRim = track(new THREE.TorusGeometry(0.0145, 0.0032, 8, 18))
  const rivetHead = track(new THREE.SphereGeometry(0.01, 10, 8))

  const housingGeometry = track(
    createLoftGeometry({
      length: VISOR.length,
      profileSegments: VISOR.profileSegments,
      radialSegments: VISOR.radialSegments,
      scaleY: VISOR.scaleY,
      capStart: true,
      capEnd: true,
      radiusAt: visorHousingRadius
    })
  )
  housingGeometry.translate(VISOR.rearX, 0, 0)
  housingGeometry.computeBoundingSphere()

  // The face stack is built in the XY plane facing +Z, then rotated to face
  // the outward +X axis.
  const backPlateGeometry = track(
    createDomePatchGeometry({
      halfWidth: VISOR.backPlateHalfWidth,
      halfHeight: VISOR.backPlateHalfHeight,
      rise: VISOR.backPlateRise,
      radialSegments: 44,
      ringCount: 6
    })
  )
  backPlateGeometry.rotateY(Math.PI / 2)
  backPlateGeometry.translate(VISOR.frontFaceX + 0.0005, 0, 0)
  backPlateGeometry.computeBoundingSphere()

  const glassGeometry = track(
    createDomePatchGeometry({
      halfWidth: VISOR.glassHalfWidth,
      halfHeight: VISOR.glassHalfHeight,
      rise: VISOR.glassRise,
      radialSegments: 48,
      ringCount: 8
    })
  )
  glassGeometry.rotateY(Math.PI / 2)
  glassGeometry.translate(VISOR.frontFaceX + 0.001, 0, 0)
  glassGeometry.computeBoundingSphere()

  const rimGeometry = track(
    createOvalRingGeometry(
      VISOR.rimHalfWidth,
      VISOR.rimHalfHeight,
      VISOR.rimTube,
      6,
      48
    )
  )
  rimGeometry.rotateY(Math.PI / 2)
  rimGeometry.translate(VISOR.frontFaceX + 0.002, 0, 0)
  rimGeometry.computeBoundingSphere()

  const seamGeometry = track(
    createOvalRingGeometry(
      VISOR.seamHalfWidth,
      VISOR.seamHalfHeight,
      VISOR.seamTube,
      6,
      48
    )
  )
  seamGeometry.rotateY(Math.PI / 2)
  seamGeometry.translate(VISOR.frontFaceX + 0.0015, 0, 0)
  seamGeometry.computeBoundingSphere()

  const bezelGeometry = track(
    createOvalRingGeometry(
      VISOR.bezelHalfWidth,
      VISOR.bezelHalfHeight,
      VISOR.bezelTube,
      10,
      48
    )
  )
  bezelGeometry.rotateY(Math.PI / 2)
  bezelGeometry.translate(VISOR.frontFaceX + 0.002, 0, 0)
  bezelGeometry.computeBoundingSphere()

  const coreGeometry = track(new THREE.SphereGeometry(1, 24, 18))
  coreGeometry.scale(VISOR.coreScaleX, VISOR.coreScaleY, VISOR.coreScaleZ)
  coreGeometry.translate(VISOR.coreX, 0, 0)
  coreGeometry.computeBoundingSphere()

  const seamRadius = visorHousingRadius(
    (VISOR.seamX - VISOR.rearX) / VISOR.length
  )
  const panelSeamGeometry = track(
    createTorusXGeometry(seamRadius + 0.0015, VISOR.seamTube, 6, 40)
  )
  panelSeamGeometry.scale(1, VISOR.scaleY, 1)
  panelSeamGeometry.translate(VISOR.seamX, 0, 0)
  panelSeamGeometry.computeBoundingSphere()

  const parts = [
    { name: 'visor-housing', geometry: housingGeometry, material: 'white' },
    { name: 'visor-back-plate', geometry: backPlateGeometry, material: 'ink' },
    {
      name: 'visor-glass-dome',
      geometry: glassGeometry,
      material: 'glass',
      renderOrder: RENDER_ORDER.glass
    },
    { name: 'visor-rim', geometry: rimGeometry, material: 'accent' },
    { name: 'visor-seam', geometry: seamGeometry, material: 'ink' },
    { name: 'visor-bezel', geometry: bezelGeometry, material: 'whiteDim' },
    { name: 'visor-core', geometry: coreGeometry, material: 'accent' },
    { name: 'visor-panel-seam', geometry: panelSeamGeometry, material: 'ink' }
  ]

  // Two rivets on the collar sides, matching the body rivets.
  for (const side of [-1, 1]) {
    const t = (VISOR.seamX - VISOR.rearX) / VISOR.length
    const radius = visorHousingRadius(t) * VISOR.scaleY
    const position = new THREE.Vector3(-0.11, 0, side * (radius + 0.0008))
    parts.push(
      ...buildRivetParts(rivetRim, rivetHead, position, new THREE.Vector3(0, 0, side))
    )
  }

  return {
    flameStartX: VISOR.flameStartX,
    energyLinkX: VISOR.energyLinkX,
    parts
  }
}

/**
 * I4 · Halo collar. A minimal white donut collar threaded on a slim neck, with
 * a dark inner seam, small rivets and a thin cyan halo ring that spins around
 * the flame. No bulky housing: the flame simply passes through the collar.
 */
function buildHaloKit(track) {
  const rivetRim = track(new THREE.TorusGeometry(0.012, 0.0028, 8, 16))
  const rivetHead = track(new THREE.SphereGeometry(0.0085, 10, 8))

  const collarGeometry = track(
    new THREE.TorusGeometry(HALO.collarRadius, HALO.collarTube, 14, 44)
  )
  collarGeometry.rotateY(Math.PI / 2)
  collarGeometry.scale(1, HALO.collarScaleY, 1)
  collarGeometry.translate(HALO.collarX, 0, 0)
  collarGeometry.computeBoundingSphere()

  const innerSeamGeometry = track(
    createTorusXGeometry(HALO.innerSeamRadius, HALO.innerSeamTube, 6, 40)
  )
  innerSeamGeometry.scale(1, HALO.collarScaleY, 1)
  innerSeamGeometry.translate(HALO.collarX, 0, 0)
  innerSeamGeometry.computeBoundingSphere()

  const innerLipGeometry = track(
    createTorusXGeometry(HALO.innerLipRadius, HALO.innerLipTube, 6, 40)
  )
  innerLipGeometry.scale(1, HALO.collarScaleY, 1)
  innerLipGeometry.translate(HALO.innerLipX, 0, 0)
  innerLipGeometry.computeBoundingSphere()

  const neckGeometry = track(
    createCylinderXGeometry(
      HALO.neckRadiusFront,
      HALO.neckRadiusBack,
      HALO.neckEndX - HALO.neckStartX,
      24
    )
  )
  neckGeometry.translate((HALO.neckStartX + HALO.neckEndX) / 2, 0, 0)
  neckGeometry.computeBoundingSphere()

  const neckSeamGeometry = track(
    createTorusXGeometry(HALO.neckSeamRadius, HALO.neckSeamTube, 6, 32)
  )
  neckSeamGeometry.translate(HALO.neckSeamX, 0, 0)
  neckSeamGeometry.computeBoundingSphere()

  const mountGeometry = track(new THREE.SphereGeometry(1, 20, 16))
  mountGeometry.scale(HALO.mountScaleX, HALO.mountScaleY, HALO.mountScaleZ)
  mountGeometry.translate(HALO.mountX, 0, 0)
  mountGeometry.computeBoundingSphere()

  const backCapGeometry = track(new THREE.SphereGeometry(1, 18, 14))
  backCapGeometry.scale(
    HALO.backCapScaleX,
    HALO.backCapScaleY,
    HALO.backCapScaleZ
  )
  backCapGeometry.translate(HALO.backCapX, 0, 0)
  backCapGeometry.computeBoundingSphere()

  const backDotGeometry = track(new THREE.SphereGeometry(HALO.backDotRadius, 14, 10))
  backDotGeometry.translate(HALO.backDotX, 0, 0)
  backDotGeometry.computeBoundingSphere()

  const haloRingGeometry = track(
    createTorusXGeometry(HALO.haloRadius, HALO.haloTube, 8, 52)
  )
  const haloGlowGeometry = track(
    createTorusXGeometry(HALO.haloRadius, HALO.haloGlowTube, 6, 40)
  )
  const haloNodeGeometry = track(
    new THREE.SphereGeometry(HALO.haloNodeRadius, 12, 10)
  )

  const parts = [
    { name: 'halo-collar', geometry: collarGeometry, material: 'white' },
    { name: 'halo-inner-seam', geometry: innerSeamGeometry, material: 'ink' },
    { name: 'halo-inner-lip', geometry: innerLipGeometry, material: 'accent' },
    { name: 'halo-neck', geometry: neckGeometry, material: 'white' },
    { name: 'halo-neck-seam', geometry: neckSeamGeometry, material: 'ink' },
    { name: 'halo-mount', geometry: mountGeometry, material: 'white' },
    { name: 'halo-back-cap', geometry: backCapGeometry, material: 'ink' },
    {
      name: 'halo-back-dot',
      geometry: backDotGeometry,
      material: 'spark',
      renderOrder: RENDER_ORDER.spark
    }
  ]

  // Three rivets on the front face of the collar.
  for (let i = 0; i < 3; i += 1) {
    const angle = (i / 3) * Math.PI * 2 + Math.PI / 2
    const radius = HALO.collarRadius
    const position = new THREE.Vector3(
      HALO.collarX + HALO.collarTube - 0.001,
      radius * HALO.collarScaleY * Math.cos(angle),
      radius * Math.sin(angle)
    )
    parts.push(
      ...buildRivetParts(rivetRim, rivetHead, position, new THREE.Vector3(1, 0, 0))
    )
  }

  const haloParts = [
    { name: 'halo-ring', geometry: haloRingGeometry, material: 'accent' },
    {
      name: 'halo-ring-glow',
      geometry: haloGlowGeometry,
      material: 'energyGlow',
      renderOrder: RENDER_ORDER.energy
    }
  ]
  for (let i = 0; i < HALO.haloNodeCount; i += 1) {
    const angle = (i / HALO.haloNodeCount) * Math.PI * 2
    haloParts.push({
      name: 'halo-node',
      geometry: haloNodeGeometry,
      material: 'spark',
      position: [0, HALO.haloRadius * Math.cos(angle), HALO.haloRadius * Math.sin(angle)],
      renderOrder: RENDER_ORDER.spark
    })
  }

  return {
    flameStartX: HALO.flameStartX,
    energyLinkX: HALO.energyLinkX,
    parts,
    pivots: [
      {
        name: 'halo-ring-pivot',
        position: [HALO.haloX, 0, 0],
        rotation: [0.06, 0.1, 0.05],
        spinSpeed: 0.85,
        parts: haloParts
      }
    ]
  }
}

const KIT_BUILDERS = Object.freeze({
  shell: buildShellKit,
  crescent: buildCrescentKit,
  visor: buildVisorKit,
  halo: buildHaloKit
})

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

function createMaterials() {
  const white = new THREE.MeshPhysicalMaterial({
    color: PALETTE.white,
    roughness: 0.36,
    metalness: 0,
    clearcoat: 0.78,
    clearcoatRoughness: 0.24
  })

  const whiteDim = new THREE.MeshPhysicalMaterial({
    color: PALETTE.whiteDim,
    roughness: 0.34,
    metalness: 0,
    clearcoat: 0.6,
    clearcoatRoughness: 0.16,
    ior: 1.45
  })

  const ink = new THREE.MeshStandardMaterial({
    color: PALETTE.ink,
    roughness: 0.52,
    metalness: 0.25,
    side: THREE.DoubleSide
  })

  const glass = new THREE.MeshPhysicalMaterial({
    color: PALETTE.glass,
    transparent: true,
    opacity: 0.52,
    roughness: 0.12,
    metalness: 0.1,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    depthWrite: false,
    ior: 1.5
  })

  const metal = new THREE.MeshStandardMaterial({
    color: PALETTE.metal,
    roughness: 0.3,
    metalness: 0.85
  })

  const rivetHead = new THREE.MeshStandardMaterial({
    color: PALETTE.rivetHead,
    metalness: 0.4,
    roughness: 0.45
  })

  // Cyan trim: recessed rims, lips and the visor frame.
  const accent = new THREE.MeshStandardMaterial({
    color: PALETTE.cyan,
    emissive: PALETTE.cyanEmissive,
    emissiveIntensity: 1.4,
    roughness: 0.3,
    metalness: 0.15
  })

  const flame = new THREE.MeshStandardMaterial({
    color: PALETTE.cyan,
    emissive: PALETTE.cyanEmissive,
    emissiveIntensity: 2.2,
    roughness: 0.45,
    metalness: 0,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    side: THREE.DoubleSide
  })

  const core = new THREE.MeshStandardMaterial({
    color: PALETTE.cyanHighlight,
    emissive: PALETTE.cyanHighlight,
    emissiveIntensity: 2.6,
    roughness: 0.3,
    metalness: 0,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    side: THREE.DoubleSide
  })

  const spark = new THREE.MeshBasicMaterial({
    color: PALETTE.cyanHighlight,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  })

  // Mach shock-diamond bands inside the shell flame: bright cyan/white
  // additive geometry, slightly overdriven so bloom catches it cleanly.
  const mach = new THREE.MeshBasicMaterial({
    color: PALETTE.cyanHighlight,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  })
  mach.color.setRGB(0.85, 2.1, 2.3)

  const energy = new THREE.MeshStandardMaterial({
    color: PALETTE.energy,
    emissive: PALETTE.cyanEmissive,
    emissiveIntensity: 1.2,
    roughness: 0.35,
    metalness: 0,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    side: THREE.DoubleSide
  })

  const energyGlow = new THREE.MeshBasicMaterial({
    color: PALETTE.energyGlow,
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  })

  return {
    white,
    whiteDim,
    ink,
    glass,
    metal,
    rivetHead,
    accent,
    flame,
    core,
    spark,
    mach,
    energy,
    energyGlow
  }
}

// ---------------------------------------------------------------------------
// Motion helpers
// ---------------------------------------------------------------------------

function readVector(target, source) {
  if (!source || typeof source !== 'object') return target.set(0, 0, 0)
  const x = Number.isFinite(source.x) ? source.x : 0
  const y = Number.isFinite(source.y) ? source.y : 0
  const z = Number.isFinite(source.z) ? source.z : 0
  return target.set(x, y, z)
}

/**
 * World -> local rotation for one module. A degenerate parent transform (for
 * example a scale of exactly zero) can make three decompose return a
 * non-finite quaternion; fall back to identity so motion never poisons the
 * flame spring state.
 */
function readInverseWorldQuaternion(module, target) {
  module.root.getWorldQuaternion(target)
  const finite =
    Number.isFinite(target.x) &&
    Number.isFinite(target.y) &&
    Number.isFinite(target.z) &&
    Number.isFinite(target.w) &&
    target.lengthSq() > 1e-8
  if (!finite) target.identity()
  return target.invert()
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create the four body-integrated thrusters for one style.
 *
 * @param {string} style One of INTEGRATED_STYLES; unknown values fall back to
 *   'shell'.
 * @returns {{
 *   group: THREE.Group,
 *   style: string,
 *   setScale: (value: number) => void,
 *   setSpread: (value: number) => void,
 *   setLeafLength: (value: number) => void,
 *   setGlow: (value: number) => void,
 *   setMotion: (motion: object | null) => void,
 *   setDrive: (payload: object | null) => void,
 *   setDeploy: (value: number) => void,
 *   update: (time: number) => void,
 *   dispose: () => void
 * }}
 */
export function createIntegratedThrusters(style) {
  const requestedStyle = INTEGRATED_STYLES.includes(style) ? style : 'shell'

  const geometries = new Set()
  const materials = createMaterials()
  const materialSet = new Set(Object.values(materials))
  const track = (geometry) => {
    geometries.add(geometry)
    return geometry
  }

  const kit = KIT_BUILDERS[requestedStyle](track)
  kit.flameParts =
    requestedStyle === 'shell' ? buildShellFlameParts(track) : buildFlameParts(track)
  kit.energyParts = buildEnergyLinkParts(track)

  const group = new THREE.Group()
  group.name = `integrated-thrusters-${requestedStyle}`

  const modules = []
  const tmpQuaternion = new THREE.Quaternion()
  const tmpVelocity = new THREE.Vector3()
  const tmpAngularVelocity = new THREE.Vector3()
  const tmpLocalVelocity = new THREE.Vector3()
  const tmpLocalAngularVelocity = new THREE.Vector3()
  const tmpLocalAcceleration = new THREE.Vector3()
  const tmpLocalAngularAcceleration = new THREE.Vector3()
  const tmpDriveDirection = new THREE.Vector3()
  const tmpDriveDirectionGroup = new THREE.Vector3()

  const driveState = {
    targetThrottle: 0,
    throttle: 0,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    dirX: 0,
    dirY: 0,
    dirZ: 0,
    dirLength: 0
  }

  let glowLevel = DEFAULT_GLOW
  let leafLength = 1
  let globalScale = 1
  let deploy = 1
  let deployTarget = 1
  let clock = 0
  let lastClock = 0
  let disposed = false

  function addPart(parent, part) {
    const material = materials[part.material]
    if (!material) return null
    const mesh = new THREE.Mesh(part.geometry, material)
    mesh.name = part.name
    if (part.position) mesh.position.fromArray(part.position)
    if (part.rotation) {
      mesh.rotation.set(part.rotation[0], part.rotation[1], part.rotation[2])
    }
    if (part.quaternion) {
      mesh.quaternion.set(
        part.quaternion[0],
        part.quaternion[1],
        part.quaternion[2],
        part.quaternion[3]
      )
    }
    if (part.scale) mesh.scale.fromArray(part.scale)
    if (part.renderOrder !== undefined) mesh.renderOrder = part.renderOrder
    if (!material.transparent) {
      mesh.castShadow = true
      mesh.receiveShadow = true
    }
    parent.add(mesh)
    return mesh
  }

  for (let index = 0; index < LAYOUT.length; index += 1) {
    const layout = LAYOUT[index]
    const root = new THREE.Group()
    root.name = `thruster-${layout.id}`
    root.position.fromArray(layout.position)
    root.rotation.order = 'YXZ'
    root.rotation.z = THREE.MathUtils.degToRad(layout.angle)
    root.scale.setScalar(layout.baseScale)

    // Floating blue energy link in the gap towards the body.
    const energyPivot = new THREE.Group()
    energyPivot.name = 'energy-link-pivot'
    energyPivot.position.x = kit.energyLinkX
    for (const part of kit.energyParts.parts) addPart(energyPivot, part)
    root.add(energyPivot)

    // White body-integrated housing.
    for (const part of kit.parts) addPart(root, part)

    // Style-specific animated ring pivots (halo ring).
    const rings = []
    if (kit.pivots) {
      for (const pivotDefinition of kit.pivots) {
        const pivot = new THREE.Group()
        pivot.name = pivotDefinition.name
        pivot.position.fromArray(pivotDefinition.position)
        pivot.rotation.set(
          pivotDefinition.rotation[0],
          pivotDefinition.rotation[1],
          pivotDefinition.rotation[2]
        )
        for (const part of pivotDefinition.parts) addPart(pivot, part)
        root.add(pivot)
        rings.push({
          pivot,
          baseRotation: pivotDefinition.rotation.slice(),
          spinSpeed: pivotDefinition.spinSpeed || 0,
          phase: index * 1.3
        })
      }
    }

    // Smooth volumetric teardrop flame, anchored at the nozzle exit so
    // setLeafLength() stretches it outward from the base.
    const lagPivot = new THREE.Group()
    lagPivot.name = 'flame-lag'
    lagPivot.position.x = kit.flameStartX
    root.add(lagPivot)

    const flameGroup = new THREE.Group()
    flameGroup.name = 'flame-scale'
    // A shear pivot between the lag pivot and the flame lets the plume deform
    // instead of only rotating as a rigid cone. Mach rings are children of the
    // same pivot, so they inherit the exact deformation and cannot escape.
    const deformPivot = new THREE.Group()
    deformPivot.name = 'flame-deform'
    deformPivot.matrixAutoUpdate = false
    lagPivot.add(deformPivot)
    deformPivot.add(flameGroup)
    const machRings = []
    const flameMeshes = []
    for (const part of kit.flameParts) {
      const mesh = addPart(flameGroup, part)
      if (!mesh) continue
      flameMeshes.push(mesh)
      if (part.machT !== undefined) {
        machRings.push({
          mesh,
          baseX: mesh.position.x,
          baseT: part.machT,
          radius: part.machRadius,
          phase: index * 2.1 + part.machT * 9.4
        })
      }
    }

    const baseAngle = THREE.MathUtils.degToRad(layout.angle)
    modules.push({
      root,
      lagPivot,
      deformPivot,
      flameGroup,
      energyPivot,
      rings,
      machRings,
      flameMeshes,
      basePosition: new THREE.Vector3().fromArray(layout.position),
      spreadPosition: new THREE.Vector3().fromArray(layout.position),
      baseScale: layout.baseScale,
      baseAngle,
      baseYaw:
        BACK_CANT_Y * (layout.position[0] < 0 ? -1 : 1),
      cosAngle: Math.cos(baseAngle),
      sinAngle: Math.sin(baseAngle),
      phase: index * 1.7,
      idle: {
        phaseX: index * 1.7 + 0.35,
        phaseY: index * 2.3 + 1.2,
        phaseZ: index * 1.1 + 2.6,
        phaseRX: index * 2.7 + 0.8,
        phaseRY: index * 1.3 + 1.9,
        phaseRZ: index * 2.1 + 2.9,
        freqX: IDLE.posFreqX * (0.88 + index * 0.075),
        freqY: IDLE.posFreqY * (0.86 + index * 0.08),
        freqZ: IDLE.posFreqZ * (0.9 + index * 0.07),
        freqRX: IDLE.rotFreqX * (0.88 + index * 0.08),
        freqRY: IDLE.rotFreqY * (0.9 + index * 0.07),
        freqRZ: IDLE.rotFreqZ * (0.86 + index * 0.09)
      },
      lag: {
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        rvx: 0,
        rvy: 0,
        rvz: 0,
        tx: 0,
        ty: 0,
        tz: 0,
        trx: 0,
        try: 0,
        trz: 0,
        prevVX: 0,
        prevVY: 0,
        prevVZ: 0,
        prevWVX: 0,
        prevWVY: 0,
        prevWVZ: 0,
        hasSample: false
      },
      drive: {
        rotY: 0,
        rotZ: 0,
        rotVY: 0,
        rotVZ: 0,
        flare: 1,
        phase: index * 1.7 + 0.4
      },
      motion: {
        bendZ: 0,
        bendY: 0,
        roll: 0,
        stretch: 0,
        flutter: 0,
        bendZVelocity: 0,
        bendYVelocity: 0,
        rollVelocity: 0,
        stretchVelocity: 0
      }
    })
    group.add(root)
  }

  /**
   * Zero-starting idle oscillation: amplitude * (sin(w t + p) - sin(p)). The
   * offset is exactly zero at t=0, so the layout pose is unchanged on load, and
   * then eases into a slow float with per-module phase and frequency.
   */
  function idleOscillation(time, frequency, phase, amplitude) {
    return amplitude * (Math.sin(time * frequency + phase) - Math.sin(phase))
  }

  /**
   * Whole-module pose: idle float plus spring-damped secondary lag. The lag is
   * computed in the module-local frame and rotated back into the group frame
   * through the fixed layout angle, so a module trails the pet's real motion.
   */
  function applyModuleBodyPose(module, time) {
    const idle = module.idle
    const idleX = idleOscillation(time, idle.freqX, idle.phaseX, IDLE.posAmpX)
    const idleY = idleOscillation(time, idle.freqY, idle.phaseY, IDLE.posAmpY)
    const idleZ = idleOscillation(time, idle.freqZ, idle.phaseZ, IDLE.posAmpZ)
    const idleRotX = idleOscillation(
      time,
      idle.freqRX,
      idle.phaseRX,
      IDLE.rotAmpX
    )
    const idleRotY = idleOscillation(
      time,
      idle.freqRY,
      idle.phaseRY,
      IDLE.rotAmpY
    )
    const idleRotZ = idleOscillation(
      time,
      idle.freqRZ,
      idle.phaseRZ,
      IDLE.rotAmpZ
    )

    const lag = module.lag
    const lagX = lag.x * module.cosAngle - lag.y * module.sinAngle
    const lagY = lag.x * module.sinAngle + lag.y * module.cosAngle

    // Retract/deploy gates the whole pose: position collapses toward the pet
    // centre and the scale shrinks so the module hides inside the white body.
    const deployPosition = DEPLOY.minPosition + (1 - DEPLOY.minPosition) * deploy
    const deployScale = DEPLOY.minScale + (1 - DEPLOY.minScale) * deploy

    module.root.position.set(
      module.spreadPosition.x * deployPosition + (idleX + lagX) * deploy,
      module.spreadPosition.y * deployPosition + (idleY + lagY) * deploy,
      module.spreadPosition.z * deployPosition + (idleZ + lag.z) * deploy
    )
    module.root.rotation.set(
      (lag.rx + idleRotX) * deploy,
      module.baseYaw + (lag.ry + idleRotY + module.drive.rotY) * deploy,
      module.baseAngle + (lag.rz + idleRotZ + module.drive.rotZ) * deploy
    )
    module.root.scale.setScalar(module.baseScale * globalScale * deployScale)
  }

  /** Integrate the under-damped whole-module springs without allocations. */
  function stepLagSprings(dt) {
    const stiffness = LAG.stiffness
    const damping = LAG.damping
    for (const module of modules) {
      const lag = module.lag
      lag.vx += ((lag.tx - lag.x) * stiffness - lag.vx * damping) * dt
      lag.x += lag.vx * dt
      lag.vy += ((lag.ty - lag.y) * stiffness - lag.vy * damping) * dt
      lag.y += lag.vy * dt
      lag.vz += ((lag.tz - lag.z) * stiffness - lag.vz * damping) * dt
      lag.z += lag.vz * dt
      lag.rvx += ((lag.trx - lag.rx) * stiffness - lag.rvx * damping) * dt
      lag.rx += lag.rvx * dt
      lag.rvy += ((lag.try - lag.ry) * stiffness - lag.rvy * damping) * dt
      lag.ry += lag.rvy * dt
      lag.rvz += ((lag.trz - lag.rz) * stiffness - lag.rvz * damping) * dt
      lag.rz += lag.rvz * dt
    }
  }

  /**
   * Smoothly ease the stored deploy factor towards its target. Exponential
   * ease so it never overshoots or snaps: ~95% of the move in about a second.
   */
  function stepDeploy(dt) {
    if (deploy === deployTarget) return
    const smooth = 1 - Math.exp(-DEPLOY.easeRate * dt)
    deploy += (deployTarget - deploy) * smooth
    if (Math.abs(deployTarget - deploy) < DEPLOY.snapEpsilon) {
      deploy = deployTarget
    }
  }

  /** Aim the lag springs at zero without snapping the current offset. */
  function resetLagTargets(module) {    const lag = module.lag
    lag.tx = 0
    lag.ty = 0
    lag.tz = 0
    lag.trx = 0
    lag.try = 0
    lag.trz = 0
    lag.hasSample = false
    lag.prevVX = 0
    lag.prevVY = 0
    lag.prevVZ = 0
    lag.prevWVX = 0
    lag.prevWVY = 0
    lag.prevWVZ = 0
  }

  /**
   * Smooth the drive payload (throttle + world direction) and spring-damp each
   * module towards its exhaust-vectoring cant and differential flare. Called
   * from update() with a clamped dt; all state is numeric, no allocations.
   */
  function stepDrive(dt, time) {
    const throttleSmooth = 1 - Math.exp(-DRIVE.throttleSmoothRate * dt)
    driveState.throttle +=
      (driveState.targetThrottle - driveState.throttle) * throttleSmooth
    if (driveState.throttle < 0.0005) driveState.throttle = 0

    const directionSmooth = 1 - Math.exp(-DRIVE.directionSmoothRate * dt)
    driveState.dirX += (driveState.targetX - driveState.dirX) * directionSmooth
    driveState.dirY += (driveState.targetY - driveState.dirY) * directionSmooth
    driveState.dirZ += (driveState.targetZ - driveState.dirZ) * directionSmooth
    let dirLength = Math.hypot(driveState.dirX, driveState.dirY, driveState.dirZ)
    if (dirLength > DRIVE.directionEpsilon) {
      driveState.dirX /= dirLength
      driveState.dirY /= dirLength
      driveState.dirZ /= dirLength
      driveState.dirLength = 1
    } else {
      driveState.dirX = 0
      driveState.dirY = 0
      driveState.dirZ = 0
      driveState.dirLength = 0
      dirLength = 0
    }

    // Convert the world travel direction into the thruster group frame once
    // per frame (includes the pet's current orientation).
    if (dirLength > 0) {
      group.getWorldQuaternion(tmpQuaternion)
      const finite =
        Number.isFinite(tmpQuaternion.x) &&
        Number.isFinite(tmpQuaternion.y) &&
        Number.isFinite(tmpQuaternion.z) &&
        Number.isFinite(tmpQuaternion.w) &&
        tmpQuaternion.lengthSq() > 1e-8
      if (finite) {
        tmpQuaternion.invert()
        tmpDriveDirectionGroup
          .set(driveState.dirX, driveState.dirY, driveState.dirZ)
          .applyQuaternion(tmpQuaternion)
      } else {
        tmpDriveDirectionGroup.set(0, 0, 0)
      }
    } else {
      tmpDriveDirectionGroup.set(0, 0, 0)
    }

    const groupDirX = tmpDriveDirectionGroup.x
    const groupDirY = tmpDriveDirectionGroup.y
    const groupDirZ = tmpDriveDirectionGroup.z

    for (const module of modules) {
      const drive = module.drive
      // Travel direction in this module's local frame (inverse layout angle).
      const localX = module.cosAngle * groupDirX + module.sinAngle * groupDirY
      const localY = -module.sinAngle * groupDirX + module.cosAngle * groupDirY
      // Exhaust points opposite the travel direction; only the component
      // perpendicular to the flame axis (+X) can be vectored into.
      const perpY = -localY
      const perpZ = -groupDirZ
      const perpLength = Math.hypot(perpY, perpZ)
      let targetRotY = 0
      let targetRotZ = 0
      if (perpLength > 1e-5 && driveState.throttle > 0) {
        const influence = THREE.MathUtils.clamp(
          DRIVE.influenceBase +
            DRIVE.influenceVariation * Math.sin(drive.phase + time * 0.7),
          0.6,
          1.15
        )
        const cant = Math.min(
          DRIVE.maxAngle,
          DRIVE.maxAngle * driveState.throttle * perpLength * influence
        )
        const perpYNorm = perpY / perpLength
        const perpZNorm = perpZ / perpLength
        targetRotY = -cant * perpZNorm
        targetRotZ = cant * perpYNorm
      }

      drive.rotVY +=
        ((targetRotY - drive.rotY) * DRIVE.stiffness -
          drive.rotVY * DRIVE.damping) *
        dt
      drive.rotY += drive.rotVY * dt
      drive.rotVZ +=
        ((targetRotZ - drive.rotZ) * DRIVE.stiffness -
          drive.rotVZ * DRIVE.damping) *
        dt
      drive.rotZ += drive.rotVZ * dt

      // Differential flare: modules on the trailing side (base position
      // opposite the travel direction) pulse slightly stronger than the
      // leading side, so the four read as one steering cluster.
      let targetFlare = 1
      const baseLength = Math.hypot(module.basePosition.x, module.basePosition.y)
      if (baseLength > 1e-6 && driveState.throttle > 0) {
        const travelDot =
          (module.basePosition.x * groupDirX + module.basePosition.y * groupDirY) /
          baseLength
        const pulse = 1 + 0.18 * Math.sin(time * 2.6 + drive.phase * 1.7)
        targetFlare =
          1 - DRIVE.flareGain * driveState.throttle * travelDot * pulse
      }
      const flareSmooth = 1 - Math.exp(-DRIVE.flareSmoothRate * dt)
      drive.flare += (targetFlare - drive.flare) * flareSmooth
    }
  }

  function applyGlow(time) {
    const driveGlow = 1 + driveState.throttle * DRIVE.globalGlowGain
    const flicker = 1 + 0.06 * Math.sin(time * 3.1)
    materials.flame.emissiveIntensity = (1.5 + glowLevel * 1.6) * flicker * driveGlow
    materials.flame.opacity = THREE.MathUtils.clamp(
      0.28 + glowLevel * 0.1,
      0.24,
      0.48
    )
    materials.core.emissiveIntensity =
      (2.0 + glowLevel * 2.2) *
      (1 + 0.07 * Math.sin(time * 4.3 + 1.1)) *
      driveGlow
    materials.core.opacity = THREE.MathUtils.clamp(
      0.46 + glowLevel * 0.14,
      0.4,
      0.82
    )
    materials.accent.emissiveIntensity =
      (0.9 + glowLevel * 0.9) * (1 + driveState.throttle * 0.1)
    materials.spark.opacity = THREE.MathUtils.clamp(0.7 + glowLevel * 0.2, 0.7, 1)
    materials.mach.opacity = THREE.MathUtils.clamp(
      (0.55 + glowLevel * 0.3) *
        (1 + driveState.throttle * 0.1) *
        (0.82 + 0.18 * Math.sin(time * 3.8)),
      0.45,
      1
    )
    materials.energy.emissiveIntensity =
      (0.9 + glowLevel) * (1 + driveState.throttle * 0.12)
    materials.energy.opacity = THREE.MathUtils.clamp(
      (0.5 + glowLevel * 0.18) * (1 + driveState.throttle * 0.1),
      0.46,
      0.9
    )
    materials.energyGlow.opacity = THREE.MathUtils.clamp(
      (0.08 + glowLevel * 0.12) * (1 + driveState.throttle * 0.15),
      0.08,
      0.32
    )
  }

  function applyPose(module, time) {
    applyModuleBodyPose(module, time)

    const state = module.motion
    const phase = module.phase
    const flutterZ = Math.sin(time * MOTION.flutterSpeed + phase) * state.flutter
    const flutterY =
      Math.sin(time * MOTION.flutterSpeed * 0.77 + phase * 1.6) *
      state.flutter *
      0.65

    module.lagPivot.rotation.set(
      state.roll * 0.5,
      (state.bendY + flutterY) * 0.25,
      (state.bendZ + flutterZ) * 0.25
    )

    const lengthPulse = 1 + 0.03 * Math.sin(time * 2.35 + phase)
    const widthPulse = 1 + 0.022 * Math.sin(time * 2.9 + phase * 1.3)
    const driveFlare = module.drive.flare
    const flameScaleY = widthPulse * driveFlare
    module.flameGroup.scale.set(
      leafLength * (1 + state.stretch) * lengthPulse * driveFlare,
      flameScaleY,
      flameScaleY
    )

    // Quadratic morph bend: the base stays anchored while the tip curves and
    // trails. Mach ring geometries carry the same morph targets, so they stay
    // embedded in the curved plume instead of poking out.
    const bendY = THREE.MathUtils.clamp(
      state.bendZ * 3.2 +
        flutterZ * 3 +
        Math.sin(time * 4.1 + phase) * state.flutter * 0.8,
      -0.6,
      0.6
    )
    const bendZ = THREE.MathUtils.clamp(
      state.bendY * 3.2 +
        flutterY * 3 +
        Math.cos(time * 3.7 + phase * 1.3) * state.flutter * 0.7,
      -0.6,
      0.6
    )
    for (const flameMesh of module.flameMeshes) {
      const influences = flameMesh.morphTargetInfluences
      if (influences && influences.length >= 2) {
        influences[0] = bendY
        influences[1] = bendZ
      }
    }
    module.deformPivot.matrix.identity()
    module.deformPivot.matrixWorldNeedsUpdate = true

    if (module.energyPivot) {
      const energyPulse = 1 + 0.055 * Math.sin(time * 1.9 + phase)
      const driveEnergy = 1 + (driveFlare - 1) * 0.6
      const deployEnergy = DEPLOY.energyMin + (1 - DEPLOY.energyMin) * deploy
      module.energyPivot.scale.setScalar(energyPulse * driveEnergy * deployEnergy)
      module.energyPivot.position.y = 0.007 * Math.sin(time * 1.5 + phase * 1.2)
      module.energyPivot.rotation.x = 0.14 * Math.sin(time * 0.9 + phase)
    }

    for (const ring of module.rings) {
      ring.pivot.rotation.x =
        ring.baseRotation[0] + time * ring.spinSpeed
      ring.pivot.rotation.y =
        ring.baseRotation[1] + 0.05 * Math.sin(time * 0.8 + phase)
      ring.pivot.rotation.z =
        ring.baseRotation[2] + 0.05 * Math.cos(time * 0.7 + phase * 1.4)
      const pulse = 1 + 0.035 * Math.sin(time * 2.4 + phase * 1.2)
      ring.pivot.scale.setScalar(pulse)
      ring.pivot.position.y = 0.004 * Math.sin(time * 1.5 + phase)
    }

    // Mach shock bands ripple along the plume. Their size is clamped against
    // the local flame radius so they can never poke out of the teardrop.
    const baseFlameLength = FLAME.length * SHELL_FLAME.lengthScale
    for (const ring of module.machRings) {
      const rp = ring.phase
      const offset =
        0.018 * Math.sin(time * 2.2 + rp) +
        0.006 * Math.sin(time * 4.3 + rp * 1.7)
      const t = THREE.MathUtils.clamp(
        ring.baseT + offset / baseFlameLength,
        0.22,
        0.72
      )
      const localRadius =
        teardropFlameRadius(t) * SHELL_FLAME.radiusScale * 0.82
      // 0.7 leaves a clear margin inside the flame silhouette even with the
      // ring's tilt and the extra tube thickness.
      const targetScale = THREE.MathUtils.clamp(
        (localRadius * 0.7) /
          Math.max((ring.radius + 0.006) * flameScaleY, 1e-5),
        0.45,
        1
      )
      const breathe = 1 + 0.02 * Math.sin(time * 4.2 + rp)
      ring.mesh.position.x = ring.baseX + offset
      ring.mesh.position.y = 0
      ring.mesh.position.z = 0
      ring.mesh.scale.set(1, targetScale * breathe, targetScale * breathe)
      ring.mesh.rotation.y = 0.04 * Math.sin(time * 2.4 + rp * 1.4)
      ring.mesh.rotation.z = 0.02 * Math.cos(time * 2 + rp)
      ring.mesh.rotation.x = time * 0.8 + rp
    }
  }

  function resetMotion(module) {
    const state = module.motion
    state.bendZ = 0
    state.bendY = 0
    state.roll = 0
    state.stretch = 0
    state.flutter = 0
    state.bendZVelocity = 0
    state.bendYVelocity = 0
    state.rollVelocity = 0
    state.stretchVelocity = 0
  }

  function setScale(value) {
    if (disposed) return
    globalScale = Number.isFinite(value) ? THREE.MathUtils.clamp(value, 0, 4) : 1
    for (const module of modules) applyPose(module, clock)
  }

  function setSpread(value) {
    if (disposed) return
    const factor = Number.isFinite(value) ? THREE.MathUtils.clamp(value, 0, 4) : 1
    for (const module of modules) {
      module.spreadPosition.copy(module.basePosition).multiplyScalar(factor)
      applyPose(module, clock)
    }
  }

  function setLeafLength(value) {
    if (disposed) return
    leafLength = Number.isFinite(value) ? THREE.MathUtils.clamp(value, 0, 4) : 1
    for (const module of modules) applyPose(module, clock)
  }

  function setGlow(value) {
    if (disposed) return
    glowLevel = Number.isFinite(value) ? THREE.MathUtils.clamp(value, 0, 2) : 0
    applyGlow(clock)
  }

  function setMotion(payload) {
    if (disposed) return

    if (!payload) {
      for (const module of modules) {
        resetMotion(module)
        resetLagTargets(module)
        applyPose(module, clock)
      }
      return
    }

    const dt = Number.isFinite(payload.dt)
      ? THREE.MathUtils.clamp(payload.dt, MOTION.minDt, MOTION.maxDt)
      : MOTION.defaultDt

    readVector(tmpVelocity, payload.velocity)
    readVector(tmpAngularVelocity, payload.angularVelocity)

    const speed = Math.min(tmpVelocity.length(), MOTION.maxSpeed)
    const flutterSmooth = 1 - Math.exp(-MOTION.flutterSmoothRate * dt)
    const targetFlutter = THREE.MathUtils.clamp(
      speed * MOTION.flutterPerSpeed,
      0,
      MOTION.flutterLimit
    )

    for (const module of modules) {
      const state = module.motion
      readInverseWorldQuaternion(module, tmpQuaternion)
      tmpLocalVelocity.copy(tmpVelocity).applyQuaternion(tmpQuaternion)
      tmpLocalAngularVelocity
        .copy(tmpAngularVelocity)
        .applyQuaternion(tmpQuaternion)

      const targetBendZ = THREE.MathUtils.clamp(
        -tmpLocalVelocity.y * MOTION.bendPerSpeedZ,
        -MOTION.bendLimitZ,
        MOTION.bendLimitZ
      )
      const targetBendY = THREE.MathUtils.clamp(
        tmpLocalVelocity.z * MOTION.bendPerSpeedY,
        -MOTION.bendLimitY,
        MOTION.bendLimitY
      )
      const targetRoll = THREE.MathUtils.clamp(
        tmpLocalAngularVelocity.x * MOTION.rollPerAngular,
        -MOTION.rollLimit,
        MOTION.rollLimit
      )
      const targetStretch = THREE.MathUtils.clamp(
        speed * MOTION.stretchPerSpeed,
        0,
        MOTION.stretchLimit
      )

      state.bendZVelocity +=
        ((targetBendZ - state.bendZ) * MOTION.stiffness -
          state.bendZVelocity * MOTION.damping) *
        dt
      state.bendZ += state.bendZVelocity * dt

      state.bendYVelocity +=
        ((targetBendY - state.bendY) * MOTION.stiffness -
          state.bendYVelocity * MOTION.damping) *
        dt
      state.bendY += state.bendYVelocity * dt

      state.rollVelocity +=
        ((targetRoll - state.roll) * MOTION.stiffness -
          state.rollVelocity * MOTION.damping) *
        dt
      state.roll += state.rollVelocity * dt

      state.stretchVelocity +=
        ((targetStretch - state.stretch) * MOTION.stiffness -
          state.stretchVelocity * MOTION.damping) *
        dt
      state.stretch += state.stretchVelocity * dt

      state.flutter += (targetFlutter - state.flutter) * flutterSmooth

      // Whole-module secondary lag targets, built from the same local velocity
      // and angular velocity used by the flame. Acceleration is derived from
      // the previous local sample and clamped so a big action cannot explode
      // the spring or leave a permanent offset.
      const lag = module.lag
      if (!lag.hasSample) {
        tmpLocalAcceleration.set(0, 0, 0)
        tmpLocalAngularAcceleration.set(0, 0, 0)
        lag.hasSample = true
      } else {
        tmpLocalAcceleration.set(
          (tmpLocalVelocity.x - lag.prevVX) / dt,
          (tmpLocalVelocity.y - lag.prevVY) / dt,
          (tmpLocalVelocity.z - lag.prevVZ) / dt
        )
        tmpLocalAcceleration.clampLength(0, LAG.maxAcceleration)
        tmpLocalAngularAcceleration.set(
          (tmpLocalAngularVelocity.x - lag.prevWVX) / dt,
          (tmpLocalAngularVelocity.y - lag.prevWVY) / dt,
          (tmpLocalAngularVelocity.z - lag.prevWVZ) / dt
        )
        tmpLocalAngularAcceleration.clampLength(0, LAG.maxAngularAcceleration)
      }
      lag.prevVX = tmpLocalVelocity.x
      lag.prevVY = tmpLocalVelocity.y
      lag.prevVZ = tmpLocalVelocity.z
      lag.prevWVX = tmpLocalAngularVelocity.x
      lag.prevWVY = tmpLocalAngularVelocity.y
      lag.prevWVZ = tmpLocalAngularVelocity.z

      let lagTX = -(
        tmpLocalVelocity.x * LAG.posVelocityGain +
        tmpLocalAcceleration.x * LAG.posAccelerationGain
      )
      let lagTY = -(
        tmpLocalVelocity.y * LAG.posVelocityGain +
        tmpLocalAcceleration.y * LAG.posAccelerationGain
      )
      let lagTZ = -(
        tmpLocalVelocity.z * LAG.posVelocityGain +
        tmpLocalAcceleration.z * LAG.posAccelerationGain
      )
      lagTX = THREE.MathUtils.clamp(lagTX, -LAG.posAxisLimit, LAG.posAxisLimit)
      lagTY = THREE.MathUtils.clamp(lagTY, -LAG.posAxisLimit, LAG.posAxisLimit)
      lagTZ = THREE.MathUtils.clamp(lagTZ, -LAG.posAxisLimit, LAG.posAxisLimit)
      let lagLength = Math.hypot(lagTX, lagTY, lagTZ)
      if (lagLength > LAG.posLimit) {
        const scale = LAG.posLimit / lagLength
        lagTX *= scale
        lagTY *= scale
        lagTZ *= scale
      }
      lag.tx = lagTX
      lag.ty = lagTY
      lag.tz = lagTZ

      let tiltTX = -(
        tmpLocalAngularVelocity.x * LAG.rotVelocityGain +
        tmpLocalAngularAcceleration.x * LAG.rotAccelerationGain
      )
      let tiltTY = -(
        tmpLocalAngularVelocity.y * LAG.rotVelocityGain +
        tmpLocalAngularAcceleration.y * LAG.rotAccelerationGain
      )
      let tiltTZ = -(
        tmpLocalAngularVelocity.z * LAG.rotVelocityGain +
        tmpLocalAngularAcceleration.z * LAG.rotAccelerationGain
      )
      tiltTX = THREE.MathUtils.clamp(tiltTX, -LAG.rotAxisLimit, LAG.rotAxisLimit)
      tiltTY = THREE.MathUtils.clamp(tiltTY, -LAG.rotAxisLimit, LAG.rotAxisLimit)
      tiltTZ = THREE.MathUtils.clamp(tiltTZ, -LAG.rotAxisLimit, LAG.rotAxisLimit)
      let tiltLength = Math.hypot(tiltTX, tiltTY, tiltTZ)
      if (tiltLength > LAG.rotLimit) {
        const scale = LAG.rotLimit / tiltLength
        tiltTX *= scale
        tiltTY *= scale
        tiltTZ *= scale
      }
      lag.trx = tiltTX
      lag.try = tiltTY
      lag.trz = tiltTZ

      applyPose(module, clock)
    }
  }

  /**
   * Drive the modules for the idle-hover wander. `direction` is the desired
   * world-space travel direction (THREE.Vector3-like, may be zero) and
   * `throttle` is 0..1. Each module vector-cants its exhaust opposite the
   * travel direction with a spring, and trailing modules flare slightly
   * stronger than leading ones, so the cluster visibly steers the pet.
   * Null or a zero direction eases back to the neutral idle float.
   *
   * @param {{ direction?: object | null, throttle?: number } | null} payload
   */
  function setDrive(payload) {
    if (disposed) return
    if (!payload) {
      driveState.targetThrottle = 0
      driveState.targetX = 0
      driveState.targetY = 0
      driveState.targetZ = 0
      return
    }
    const throttle = Number.isFinite(payload.throttle)
      ? THREE.MathUtils.clamp(payload.throttle, 0, 1)
      : 0
    readVector(tmpDriveDirection, payload.direction)
    const length = tmpDriveDirection.length()
    if (throttle > 0 && length > 1e-6) {
      driveState.targetThrottle = throttle
      driveState.targetX = tmpDriveDirection.x / length
      driveState.targetY = tmpDriveDirection.y / length
      driveState.targetZ = tmpDriveDirection.z / length
    } else {
      driveState.targetThrottle = 0
      driveState.targetX = 0
      driveState.targetY = 0
      driveState.targetZ = 0
    }
  }

  /**
   * Retract (0) or deploy (1) the four modules for the sleep sequence. The
   * stored deploy factor eases over about a second on update(); at 0 the
   * modules collapse towards the pet centre and shrink so the opaque body
   * hides them. Non-finite values fall back to fully deployed (1).
   *
   * @param {number} value 0 = retracted, 1 = normal deployed state.
   */
  function setDeploy(value) {
    if (disposed) return
    deployTarget = Number.isFinite(value)
      ? THREE.MathUtils.clamp(value, 0, 1)
      : 1
  }

  function update(time) {
    if (disposed) return
    if (Number.isFinite(time)) {
      const delta = THREE.MathUtils.clamp(time - lastClock, 0, LAG.maxDt)
      lastClock = time
      clock = time
      if (delta > 0) {
        stepLagSprings(delta)
        stepDrive(delta, clock)
        stepDeploy(delta)
      }
    }
    applyGlow(clock)
    for (const module of modules) applyPose(module, clock)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    for (const module of modules) module.root.removeFromParent()
    group.clear()
    for (const geometry of geometries) geometry.dispose()
    for (const material of materialSet) material.dispose()
    geometries.clear()
    materialSet.clear()
    modules.length = 0
  }

  setGlow(DEFAULT_GLOW)
  update(0)

  return {
    group,
    style: requestedStyle,
    setScale,
    setSpread,
    setLeafLength,
    setGlow,
    setMotion,
    setDrive,
    setDeploy,
    update,
    dispose
  }
}
