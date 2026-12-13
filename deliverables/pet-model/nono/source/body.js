import * as THREE from 'three'

/**
 * Procedural body for the ChaoNeng Nono pet.
 *
 * A white shell with a recessed face screen: an opaque dark back plate, two
 * emissive eyes and a mouth floating in the cavity, and a transparent dark
 * glass dome in front so the eyes glow through the glass and its reflections
 * read on top. The screen is framed by a cyan rim, a thin dark seam and a
 * raised white bezel, and the shell carries panel seams, metal-rimmed rivets,
 * vents, a side hatch and a top cap so it does not read as a plain ball.
 * No feet.
 *
 * Expressions: neutral, happy, sleepy, surprised, wink, love, angry, squint,
 * laugh, dizzy, curious, sparkle, sad, cry and shy. The supported names are
 * exported as EXPRESSION_NAMES so the UI can build its picker from the same
 * list that setExpression() understands.
 *
 * The face is alive while idle: update(dt, t) runs a periodic blink and a
 * subtle gaze shift (random idle looks plus a slight drift towards the
 * pointer), smoothly damped frame to frame. Every animated element still
 * lives behind the visor glass.
 *
 * Everything is generated in code (no textures, no model files).
 */

const PALETTE = {
  shell: 0xf4fbff,
  whiteShadow: 0xc9dce8,
  ink: 0x0e2633,
  cyan: 0x20d8f2,
  cyanHighlight: 0xbffcff,
  glass: 0x02060a,
  visor: 0x040c13,
  gold: 0xf5b042
}

const Z_AXIS = new THREE.Vector3(0, 0, 1)
const DEG = Math.PI / 180

/**
 * Visor stack.
 *
 * Concentric (or near-concentric) layers of the face screen, from the shell
 * outwards: dark back plate -> eyes -> transparent glass dome. Each layer is
 * a patch trimmed to an oval in the XY plane; the glass carries a soft rise in
 * the middle so the cavity around the eyes has depth. The cyan rim sits on the
 * glass border, the dark seam and the raised white bezel frame it.
 */
const VISOR = {
  centerY: 0.02,
  // Opaque back plate, a hair above the shell so the white never shows through.
  backRadius: 1.002,
  backHalfWidth: 0.845,
  backHalfHeight: 0.745,
  // Transparent glass dome.
  glassRadius: 1.006,
  glassHalfWidth: 0.8,
  glassHalfHeight: 0.7,
  glassRise: 0.08,
  // Cyan rim on the glass border.
  rimTube: 0.016,
  // Thin dark seam between rim and bezel.
  seamHalfWidth: 0.818,
  seamHalfHeight: 0.718,
  seamRadius: 1.01,
  seamTube: 0.0065,
  // Raised white bezel just outside the rim.
  bezelHalfWidth: 0.836,
  bezelHalfHeight: 0.736,
  bezelRadius: 1.016,
  bezelTube: 0.026,
  segments: 128
}

/** Eyes: big vertical lenses floating between back plate and glass. */
const EYES = {
  x: 0.27,
  y: 0.05,
  radius: 0.1,
  length: 0.3,
  depthScale: 0.25,
  lift: 0.027
}

/**
 * @typedef {'capsule'|'heart'|'star'|'spiral'|'round'|'arc'|'chevron'} EyeLens
 *
 * @typedef {object} EyePreset
 * @property {number} scaleX - horizontal squash of the eye lens.
 * @property {number} scaleY - vertical squash of the eye lens.
 * @property {number} rotate - roll in the lens plane (sad droop).
 * @property {EyeLens} lens - which eye lens mesh is shown.
 * @property {boolean} highlight - show the white glint.
 */

const EYE_OPEN = Object.freeze({ scaleX: 1, scaleY: 1, rotate: 0, lens: 'capsule', highlight: true })
const EYE_HAPPY = Object.freeze({ scaleX: 1.04, scaleY: 0.55, rotate: 0, lens: 'capsule', highlight: true })
const EYE_SLEEPY = Object.freeze({ scaleX: 1, scaleY: 0.16, rotate: 0, lens: 'capsule', highlight: false })
const EYE_SURPRISED = Object.freeze({ scaleX: 1.15, scaleY: 1.15, rotate: 0, lens: 'capsule', highlight: true })
const EYE_CLOSED = Object.freeze({ scaleX: 1.04, scaleY: 0.16, rotate: 0, lens: 'capsule', highlight: false })
const EYE_LOVE = Object.freeze({ scaleX: 1.15, scaleY: 1.15, rotate: 0, lens: 'heart', highlight: false })
const EYE_ANGRY_LEFT = Object.freeze({ scaleX: 1.15, scaleY: 1.15, rotate: 0, lens: 'chevron', highlight: false })
const EYE_ANGRY_RIGHT = Object.freeze({ scaleX: 1.15, scaleY: 1.15, rotate: 0, lens: 'chevron', highlight: false })
const EYE_SQUINT_LEFT = Object.freeze({ scaleX: 1.1, scaleY: 1.1, rotate: 0, lens: 'chevron', highlight: false })
const EYE_SQUINT_RIGHT = Object.freeze({ scaleX: 1.1, scaleY: 1.1, rotate: 0, lens: 'chevron', highlight: false })
const EYE_LAUGH = Object.freeze({ scaleX: 1.08, scaleY: 0.3, rotate: 0, lens: 'capsule', highlight: false })
const EYE_DIZZY = Object.freeze({ scaleX: 1, scaleY: 1, rotate: 0, lens: 'spiral', highlight: false })
const EYE_CURIOUS_BIG = Object.freeze({ scaleX: 1.18, scaleY: 1.18, rotate: 0, lens: 'round', highlight: true })
const EYE_CURIOUS_SMALL = Object.freeze({ scaleX: 0.84, scaleY: 0.84, rotate: 0, lens: 'round', highlight: true })
const EYE_SPARKLE = Object.freeze({ scaleX: 1.05, scaleY: 1.05, rotate: 0, lens: 'star', highlight: true })
const EYE_SAD_LEFT = Object.freeze({ scaleX: 1, scaleY: 1, rotate: 0.22, lens: 'arc', highlight: false })
const EYE_SAD_RIGHT = Object.freeze({ scaleX: 1, scaleY: 1, rotate: -0.22, lens: 'arc', highlight: false })
const EYE_CRY_LEFT = Object.freeze({ scaleX: 1, scaleY: 1, rotate: 0.3, lens: 'arc', highlight: false })
const EYE_CRY_RIGHT = Object.freeze({ scaleX: 1, scaleY: 1, rotate: -0.3, lens: 'arc', highlight: false })
const EYE_SHY = Object.freeze({ scaleX: 1, scaleY: 1, rotate: 0, lens: 'arc', highlight: false })

/**
 * Expression presets.
 *
 * - neutral: open eyes, no mouth.
 * - happy: squashed eyes, smile.
 * - sleepy: flat eye bars, no mouth, no glints.
 * - surprised: enlarged eyes, small O mouth.
 * - wink: left eye shut, right eye open, smile.
 * - love: heart-shaped emissive eyes, smile.
 * - angry: chevron eyes, brow bars, small frown.
 * - squint: chevron eyes with no brows, flat mouth (annoyed, not angry).
 * - laugh: squashed eyes, wide open mouth.
 * - dizzy: spinning spiral eyes, wavy mouth.
 * - curious: one big and one small round eye, a single raised brow.
 * - sparkle: four-point star eyes plus a few gold sparkles around the head.
 * - sad: droopy closed eyes, a tear drop under the left eye.
 * - cry: droopier closed eyes with a tear stream under each eye.
 * - shy: closed happy eyes with pink blush on the screen.
 *
 * Mouth shapes: none | smile | frown | o | open | wavy | flat.
 */
const EXPRESSIONS = {
  neutral: { left: EYE_OPEN, right: EYE_OPEN, mouth: 'none' },
  happy: { left: EYE_HAPPY, right: EYE_HAPPY, mouth: 'smile' },
  sleepy: { left: EYE_SLEEPY, right: EYE_SLEEPY, mouth: 'none' },
  surprised: { left: EYE_SURPRISED, right: EYE_SURPRISED, mouth: 'o' },
  wink: { left: EYE_CLOSED, right: EYE_OPEN, mouth: 'smile' },
  love: { left: EYE_LOVE, right: EYE_LOVE, mouth: 'smile' },
  angry: { left: EYE_ANGRY_LEFT, right: EYE_ANGRY_RIGHT, mouth: 'frown', brows: 'angry' },
  squint: { left: EYE_SQUINT_LEFT, right: EYE_SQUINT_RIGHT, mouth: 'flat' },
  laugh: { left: EYE_LAUGH, right: EYE_LAUGH, mouth: 'open' },
  dizzy: { left: EYE_DIZZY, right: EYE_DIZZY, mouth: 'wavy' },
  curious: { left: EYE_CURIOUS_BIG, right: EYE_CURIOUS_SMALL, mouth: 'none', brows: 'curious' },
  sparkle: { left: EYE_SPARKLE, right: EYE_SPARKLE, mouth: 'none', sparkles: true },
  sad: { left: EYE_SAD_LEFT, right: EYE_SAD_RIGHT, mouth: 'none', tear: true },
  cry: { left: EYE_CRY_LEFT, right: EYE_CRY_RIGHT, mouth: 'none', tear: true, cry: true },
  shy: { left: EYE_SHY, right: EYE_SHY, mouth: 'none', blush: true }
}

/**
 * Expression names supported by createBody().setExpression(), in UI order.
 * Export this list so the GUI can keep its dropdown in sync.
 *
 * @type {readonly string[]}
 */
export const EXPRESSION_NAMES = Object.freeze(Object.keys(EXPRESSIONS))

/** Eye lens mesh keys, in the order they are toggled by setExpression(). */
const EYE_LENS_MESHES = ['capsule', 'heart', 'star', 'spiral', 'round', 'arc', 'chevron']

/** Shell dressing: thin seam tubes and their layout. */
const DETAILS = {
  seamRadius: 1.003,
  seamTube: 0.0055,
  browPolar: 30 * DEG,
  browAzimuth: [45 * DEG, 135 * DEG],
  sideAzimuth: [25 * DEG, 155 * DEG],
  sidePolar: [35 * DEG, 150 * DEG],
  hatchPolar: 148 * DEG,
  hatchAzimuth: [62 * DEG, 118 * DEG],
  backPolar: 112 * DEG,
  backAzimuth: [200 * DEG, 340 * DEG],
  // Short curved chin-plate seam under the visor, running down the chin.
  chinAzimuth: 90 * DEG,
  chinPolarRange: [140 * DEG, 146.5 * DEG],
  // Small service hatch on the right shell: an oval panel seam plus one vent slit.
  sideHatch: { x: 0.7, y: -0.54, halfWidth: 0.09, halfHeight: 0.06, slotLength: 0.07 },
  // Metal-rimmed rivets on the lower shell, left and right.
  rivets: [
    { x: 0.5, y: -0.72 },
    { x: -0.5, y: -0.72 }
  ]
}

// --- Surface helpers -------------------------------------------------------

/**
 * Height of a sphere of a given radius that is concentric with the shell.
 *
 * @param {number} radius
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
function sphereHeight(radius, x, y) {
  return Math.sqrt(Math.max(0, radius * radius - x * x - y * y))
}

/**
 * Height of the transparent glass dome: a spherical base plus a smooth centre
 * rise that fades to zero on the oval border, so the glass edge stays on the
 * shell and the cavity behind has depth.
 *
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
function glassHeight(x, y) {
  const u2 =
    (x / VISOR.glassHalfWidth) * (x / VISOR.glassHalfWidth) +
    ((y - VISOR.centerY) / VISOR.glassHalfHeight) *
      ((y - VISOR.centerY) / VISOR.glassHalfHeight)
  const base = sphereHeight(VISOR.glassRadius, x, y)
  const rise = VISOR.glassRise * Math.pow(Math.max(0, 1 - u2), 1.5)
  return base + rise
}

/**
 * Height of the opaque back plate.
 *
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
function backHeight(x, y) {
  return sphereHeight(VISOR.backRadius, x, y)
}

/**
 * Outward normal of a height field at (x, y).
 *
 * @param {(x: number, y: number) => number} heightAt
 * @param {number} x
 * @param {number} y
 * @param {THREE.Vector3} [target]
 * @returns {THREE.Vector3}
 */
function surfaceNormal(heightAt, x, y, target = new THREE.Vector3()) {
  const step = 0.004
  const dzdx = (heightAt(x + step, y) - heightAt(x - step, y)) / (2 * step)
  const dzdy = (heightAt(x, y + step) - heightAt(x, y - step)) / (2 * step)
  return target.set(-dzdx, -dzdy, 1).normalize()
}

/**
 * Build a radial patch over an oval, using a height field for z.
 *
 * @param {(x: number, y: number) => number} heightAt
 * @param {number} halfWidth
 * @param {number} halfHeight
 * @param {number} [radialSegments]
 * @param {number} [ringCount]
 * @returns {THREE.BufferGeometry}
 */
function buildPatchGeometry(heightAt, halfWidth, halfHeight, radialSegments = 64, ringCount = 24) {
  const positions = []
  const indices = []
  const centerY = VISOR.centerY

  const push = (x, y) => {
    positions.push(x, y, heightAt(x, y))
  }

  push(0, centerY)
  for (let ring = 1; ring <= ringCount; ring += 1) {
    const t = ring / ringCount
    for (let j = 0; j < radialSegments; j += 1) {
      const phi = (j / radialSegments) * Math.PI * 2
      push(halfWidth * t * Math.cos(phi), centerY + halfHeight * t * Math.sin(phi))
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

/**
 * Points of an oval border sampled on a height field.
 *
 * @param {(x: number, y: number) => number} heightAt
 * @param {number} halfWidth
 * @param {number} halfHeight
 * @param {number} [segments]
 * @returns {THREE.Vector3[]}
 */
function ovalPoints(heightAt, halfWidth, halfHeight, segments = VISOR.segments) {
  const points = []
  for (let i = 0; i < segments; i += 1) {
    const phi = (i / segments) * Math.PI * 2
    const x = halfWidth * Math.cos(phi)
    const y = VISOR.centerY + halfHeight * Math.sin(phi)
    points.push(new THREE.Vector3(x, y, heightAt(x, y)))
  }
  return points
}

/**
 * Build a closed tube ring following an oval border.
 *
 * @param {(x: number, y: number) => number} heightAt
 * @param {number} halfWidth
 * @param {number} halfHeight
 * @param {number} tubeRadius
 * @param {number} [radialSegments]
 * @returns {THREE.BufferGeometry}
 */
function buildOvalTube(heightAt, halfWidth, halfHeight, tubeRadius, radialSegments = 8) {
  const points = ovalPoints(heightAt, halfWidth, halfHeight)
  const curve = new THREE.CatmullRomCurve3(points, true, 'centripetal')
  return new THREE.TubeGeometry(curve, VISOR.segments * 2, tubeRadius, radialSegments, true)
}

/**
 * Build a tube along an open list of points.
 *
 * @param {THREE.Vector3[]} points
 * @param {number} tubeRadius
 * @param {number} [radialSegments]
 * @returns {THREE.BufferGeometry}
 */
function buildOpenTube(points, tubeRadius, radialSegments = 6) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal')
  return new THREE.TubeGeometry(curve, Math.max(32, points.length * 2), tubeRadius, radialSegments, false)
}

/**
 * Capped seam line: an open tube with a small ball at each end so the seam
 * reads as an engraved panel line instead of a cut-off stroke.
 *
 * @param {THREE.Vector3[]} points
 * @param {number} tubeRadius
 * @param {THREE.Material} material
 * @param {string} name
 * @returns {THREE.Group}
 */
function buildCappedSeam(points, tubeRadius, material, name) {
  const seam = new THREE.Group()
  seam.name = name
  seam.add(new THREE.Mesh(buildOpenTube(points, tubeRadius, 5), material))

  const capGeometry = new THREE.SphereGeometry(tubeRadius, 8, 6)
  for (const point of [points[0], points[points.length - 1]]) {
    const cap = new THREE.Mesh(capGeometry, material)
    cap.position.copy(point)
    seam.add(cap)
  }

  return seam
}

/**
 * Point on a sphere from polar (from +Y) and azimuth (from +X, +Z at 90 deg).
 *
 * @param {number} polar
 * @param {number} azimuth
 * @param {number} radius
 * @param {THREE.Vector3} [target]
 * @returns {THREE.Vector3}
 */
function polarPoint(polar, azimuth, radius, target = new THREE.Vector3()) {
  const s = Math.sin(polar)
  return target.set(radius * s * Math.cos(azimuth), radius * Math.cos(polar), radius * s * Math.sin(azimuth))
}

/**
 * Curved seam along a latitude (fixed polar angle) across the shell.
 *
 * @param {number} polar
 * @param {number} startAzimuth
 * @param {number} endAzimuth
 * @param {number} [steps]
 * @returns {THREE.Vector3[]}
 */
function latitudeArc(polar, startAzimuth, endAzimuth, steps = 28) {
  const points = []
  for (let i = 0; i <= steps; i += 1) {
    const azimuth = startAzimuth + ((endAzimuth - startAzimuth) * i) / steps
    points.push(polarPoint(polar, azimuth, DETAILS.seamRadius))
  }
  return points
}

/**
 * Curved seam along a meridian (fixed azimuth) over the shell.
 *
 * @param {number} azimuth
 * @param {number} startPolar
 * @param {number} endPolar
 * @param {number} [steps]
 * @returns {THREE.Vector3[]}
 */
function meridianArc(azimuth, startPolar, endPolar, steps = 40) {
  const points = []
  for (let i = 0; i <= steps; i += 1) {
    const polar = startPolar + ((endPolar - startPolar) * i) / steps
    points.push(polarPoint(polar, azimuth, DETAILS.seamRadius))
  }
  return points
}

/**
 * Group placed on the white shell, oriented along the local surface normal.
 *
 * @param {number} x
 * @param {number} y
 * @param {number} [lift]
 * @returns {THREE.Group}
 */
function shellAnchor(x, y, lift = 0) {
  const z = sphereHeight(1, x, y)
  const position = new THREE.Vector3(x, y, z)
  const normal = position.clone().normalize()
  const group = new THREE.Group()
  group.position.copy(position).addScaledVector(normal, lift)
  group.quaternion.setFromUnitVectors(Z_AXIS, normal)
  return group
}

/**
 * Orthonormal frame on the white shell: position plus tangent right/up axes
 * and the outward normal. Used for small pressed-panel details (hatch, rivets).
 *
 * @param {number} x
 * @param {number} y
 * @param {number} [lift]
 * @returns {{ position: THREE.Vector3, normal: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3 }}
 */
function shellFrame(x, y, lift = 0) {
  const position = new THREE.Vector3(x, y, sphereHeight(1, x, y))
  const normal = position.clone().normalize()
  position.addScaledVector(normal, lift)
  const reference = Math.abs(normal.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  const right = new THREE.Vector3().crossVectors(reference, normal).normalize()
  const up = new THREE.Vector3().crossVectors(normal, right).normalize()
  return { position, normal, right, up }
}

/**
 * Closed oval seam pressed into the shell, following its curvature.
 *
 * @param {{ position: THREE.Vector3, normal: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3 }} frame
 * @param {number} halfWidth
 * @param {number} halfHeight
 * @param {number} tubeRadius
 * @param {THREE.Material} material
 * @param {string} name
 * @returns {THREE.Mesh}
 */
function buildShellOvalSeam(frame, halfWidth, halfHeight, tubeRadius, material, name) {
  const segments = 48
  const points = []
  for (let i = 0; i < segments; i += 1) {
    const phi = (i / segments) * Math.PI * 2
    const point = frame.position
      .clone()
      .addScaledVector(frame.right, Math.cos(phi) * halfWidth)
      .addScaledVector(frame.up, Math.sin(phi) * halfHeight)
    points.push(point.normalize().multiplyScalar(DETAILS.seamRadius))
  }

  const curve = new THREE.CatmullRomCurve3(points, true, 'centripetal')
  const mesh = new THREE.Mesh(
    new THREE.TubeGeometry(curve, segments * 2, tubeRadius, 6, true),
    material
  )
  mesh.name = name
  return mesh
}

/**
 * Flat heart silhouette used as the "love" eye lens. Roughly 0.19 x 0.21,
 * centred on the origin, facing +Z.
 *
 * @returns {THREE.ShapeGeometry}
 */
function buildHeartGeometry() {
  const shape = new THREE.Shape()
  shape.moveTo(0, -0.105)
  shape.bezierCurveTo(-0.01, -0.075, -0.095, -0.02, -0.095, 0.045)
  shape.bezierCurveTo(-0.095, 0.095, -0.045, 0.11, 0, 0.06)
  shape.bezierCurveTo(0.045, 0.11, 0.095, 0.095, 0.095, 0.045)
  shape.bezierCurveTo(0.095, -0.02, 0.01, -0.075, 0, -0.105)
  return new THREE.ShapeGeometry(shape, 24)
}

/**
 * Flat four-point star silhouette, used for the "sparkle" eyes and the little
 * gold sparkles around the head. Centred on the origin, facing +Z.
 *
 * @param {number} [outer] - tip radius.
 * @param {number} [inner] - waist radius.
 * @returns {THREE.ShapeGeometry}
 */
function buildStarGeometry(outer = 0.1, inner = 0.032) {
  const shape = new THREE.Shape()
  for (let i = 0; i < 8; i += 1) {
    const radius = i % 2 === 0 ? outer : inner
    const angle = -Math.PI / 2 + (i * Math.PI) / 4
    const x = Math.cos(angle) * radius
    const y = Math.sin(angle) * radius
    if (i === 0) shape.moveTo(x, y)
    else shape.lineTo(x, y)
  }
  shape.closePath()
  return new THREE.ShapeGeometry(shape)
}

/**
 * Flat spiral line used as the "dizzy" eye lens. Two coils growing outwards,
 * in the XY plane, facing +Z.
 *
 * @returns {THREE.BufferGeometry}
 */
function buildSpiralGeometry() {
  const points = []
  const samples = 96
  const turns = 2.1
  for (let i = 0; i <= samples; i += 1) {
    const s = i / samples
    const angle = s * turns * Math.PI * 2
    const radius = 0.012 + 0.078 * s
    points.push(new THREE.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0))
  }
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal')
  return new THREE.TubeGeometry(curve, 120, 0.0075, 6, false)
}

/**
 * Wavy little mouth used by the "dizzy" expression.
 *
 * @returns {THREE.BufferGeometry}
 */
function buildWavyMouthGeometry() {
  const points = []
  const samples = 24
  for (let i = 0; i <= samples; i += 1) {
    const s = i / samples
    const x = -0.1 + 0.2 * s
    const y = 0.02 * Math.sin(s * Math.PI * 3)
    points.push(new THREE.Vector3(x, y, 0))
  }
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal')
  return new THREE.TubeGeometry(curve, 64, 0.011, 6, false)
}

/**
 * Procedural pet body with a recessed face screen and a detailed shell.
 *
 * @returns {{
 *   group: THREE.Group,
 *   setExpression: (name: string) => string,
 *   update: (delta?: number, time?: number) => void,
 *   dispose: () => void
 * }}
 */
export function createBody() {
  const group = new THREE.Group()
  group.name = 'pet-body'

  // ------------------------------------------------ state for the idle face --
  let appliedExpression = 'neutral'
  let blinkTimer = 0
  let nextBlinkAt = 2.6
  let gazeX = 0
  let gazeY = 0
  let gazeTargetX = 0
  let gazeTargetY = 0
  let nextGazeAt = 1.6
  let elapsedTime = 0
  const pointer = { x: 0, y: 0 }
  const _rollQuaternion = new THREE.Quaternion()

  // The eyes drift a little towards the mouse pointer, in addition to the
  // random idle looks driven from update(). Kept very small on purpose.
  const hasWindow = typeof window !== 'undefined'
  const handlePointerMove = (event) => {
    const width = window.innerWidth || 1
    const height = window.innerHeight || 1
    pointer.x = THREE.MathUtils.clamp((event.clientX / width) * 2 - 1, -1, 1)
    pointer.y = THREE.MathUtils.clamp(-((event.clientY / height) * 2 - 1), -1, 1)
  }
  if (hasWindow) window.addEventListener('pointermove', handlePointerMove, { passive: true })

  // ---------------------------------------------------------------- shell --
  const shellGeometry = new THREE.SphereGeometry(1, 64, 64)
  const shellMaterial = new THREE.MeshPhysicalMaterial({
    color: PALETTE.shell,
    roughness: 0.42,
    metalness: 0,
    clearcoat: 0.75,
    clearcoatRoughness: 0.22,
    sheen: 0.22,
    sheenColor: new THREE.Color(PALETTE.whiteShadow),
    sheenRoughness: 0.7,
    ior: 1.45
  })
  const shell = new THREE.Mesh(shellGeometry, shellMaterial)
  shell.name = 'shell'
  shell.castShadow = true
  // The shell is lit from the front; disabling its shadow reception keeps the
  // raised bezel and seam details from stamping dotted shadow artefacts on it.
  shell.receiveShadow = false
  group.add(shell)

  // ------------------------------------------------------------ dark plate --
  const backPlateMaterial = new THREE.MeshPhysicalMaterial({
    color: PALETTE.visor,
    roughness: 0.5,
    metalness: 0.1,
    clearcoat: 0.2,
    clearcoatRoughness: 0.25
  })
  const backPlate = new THREE.Mesh(
    buildPatchGeometry(backHeight, VISOR.backHalfWidth, VISOR.backHalfHeight),
    backPlateMaterial
  )
  backPlate.name = 'visor-back'
  backPlate.receiveShadow = true
  group.add(backPlate)

  // ---------------------------------------------------- eyes and highlights --
  // Dedicated face colour: the original cyan desaturated to grey behind the dark glass.
  const EYE_GLOW = 0x06fbfc
  const eyeGeometry = new THREE.CapsuleGeometry(EYES.radius, EYES.length, 8, 24)
  // Unlit and explicitly not tone-mapped: otherwise the dark glass + ACES tone mapping turn the
  // saturated cyan into a washed-out grey-white rectangle.
  const eyeMaterial = new THREE.MeshBasicMaterial({
    color: EYE_GLOW,
    toneMapped: false,
    // Draw the eyes after the transparent glass so the glass tint does not grey them out, while
    // keeping the glass highlights/reflections on the rest of the visor.
    transparent: true,
    depthTest: false,
    depthWrite: false
  })

  const heartGeometry = buildHeartGeometry()
  const heartMaterial = new THREE.MeshBasicMaterial({
    color: EYE_GLOW,
    toneMapped: false,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide
  })

  const starGeometry = buildStarGeometry()
  const spiralGeometry = buildSpiralGeometry()
  const roundGeometry = new THREE.CircleGeometry(0.1, 28)
  const arcLensGeometry = new THREE.TorusGeometry(0.09, 0.014, 8, 26, Math.PI)
  arcLensGeometry.rotateZ(Math.PI) // closed happy eye: a gentle smile-shaped arc
  const chevronGeometry = new THREE.BoxGeometry(0.14, 0.026, 0.02)

  const highlightGeometry = new THREE.SphereGeometry(0.026, 20, 16)
  const highlightMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  })
  highlightMaterial.color.setRGB(1.5, 1.56, 1.62)

  const heartGlintGeometry = new THREE.SphereGeometry(0.016, 14, 12)
  const heartGlintMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  })
  heartGlintMaterial.color.setRGB(1.6, 1.66, 1.72)

  const eyes = new THREE.Group()
  eyes.name = 'eyes'
  const eyeRigs = []

  for (const side of [-1, 1]) {
    const x = side * EYES.x
    const normal = surfaceNormal(glassHeight, x, EYES.y, new THREE.Vector3())
    const eyeGroup = new THREE.Group()
    eyeGroup.name = side < 0 ? 'eye-left' : 'eye-right'
    const basePosition = new THREE.Vector3(x, EYES.y, backHeight(x, EYES.y) + EYES.lift)
    const baseQuaternion = new THREE.Quaternion().setFromUnitVectors(Z_AXIS, normal)
    eyeGroup.position.copy(basePosition)
    eyeGroup.quaternion.copy(baseQuaternion)

    const capsule = new THREE.Mesh(eyeGeometry, eyeMaterial)
    capsule.name = 'eye'
    capsule.scale.z = EYES.depthScale
    eyeGroup.add(capsule)

    const highlight = new THREE.Mesh(highlightGeometry, highlightMaterial)
    highlight.name = 'eye-highlight'
    highlight.position.set(-0.035, 0.1, 0.026)
    highlight.scale.set(1, 1.25, 0.45)
    eyeGroup.add(highlight)

    const heart = new THREE.Mesh(heartGeometry, heartMaterial)
    heart.name = 'eye-heart'
    heart.position.set(0, -0.005, 0.012)
    heart.visible = false
    eyeGroup.add(heart)

    const heartGlint = new THREE.Mesh(heartGlintGeometry, heartGlintMaterial)
    heartGlint.name = 'eye-heart-glint'
    heartGlint.position.set(-0.042, 0.03, 0.02)
    heartGlint.scale.set(1, 1.15, 0.5)
    heartGlint.visible = false
    eyeGroup.add(heartGlint)

    const star = new THREE.Mesh(starGeometry, eyeMaterial)
    star.name = 'eye-star'
    star.position.set(0, 0, 0.012)
    star.visible = false
    eyeGroup.add(star)

    const spiral = new THREE.Mesh(spiralGeometry, eyeMaterial)
    spiral.name = 'eye-spiral'
    spiral.position.set(0, 0, 0.012)
    spiral.rotation.z = side < 0 ? 0 : Math.PI
    spiral.visible = false
    eyeGroup.add(spiral)

    const round = new THREE.Mesh(roundGeometry, eyeMaterial)
    round.name = 'eye-round'
    round.position.set(0, 0, 0.01)
    round.visible = false
    eyeGroup.add(round)

    const arc = new THREE.Mesh(arcLensGeometry, eyeMaterial)
    arc.name = 'eye-arc'
    arc.position.set(0, 0, 0.012)
    arc.visible = false
    eyeGroup.add(arc)

    // Angry chevron: two short bars meeting towards the centre, like ><.
    const chevron = new THREE.Group()
    chevron.name = 'eye-chevron'
    for (const vertical of [1, -1]) {
      const bar = new THREE.Mesh(chevronGeometry, eyeMaterial)
      bar.name = 'eye-chevron-bar'
      bar.position.set(side * 0.015, vertical * 0.028, 0.012)
      bar.rotation.z = side * vertical * 0.43
      chevron.add(bar)
    }
    chevron.visible = false
    eyeGroup.add(chevron)

    // Render eye glow and glints over the visor glass; the glass keeps its highlights everywhere
    // else, while the eye pixels stay the exact user-selected cyan instead of a grey blend.
    eyeGroup.traverse((child) => {
      if (!child.isMesh) return
      if (child.material === eyeMaterial || child.material === heartMaterial) {
        child.renderOrder = 20
      } else if (
        child.material === highlightMaterial ||
        child.material === heartGlintMaterial
      ) {
        child.renderOrder = 21
      }
    })

    eyes.add(eyeGroup)
    eyeRigs.push({
      group: eyeGroup,
      capsule,
      highlight,
      heart,
      heartGlint,
      star,
      spiral,
      round,
      arc,
      chevron,
      basePosition,
      baseQuaternion,
      offset: new THREE.Vector3(),
      preset: EYE_OPEN
    })
  }
  group.add(eyes)

  // ---------------------------------------------------------------- mouth --
  const mouthMaterial = new THREE.MeshStandardMaterial({
    color: 0x03161d,
    emissive: PALETTE.cyan,
    emissiveIntensity: 1.8,
    roughness: 0.3,
    metalness: 0
  })

  const mouthGroup = new THREE.Group()
  mouthGroup.name = 'mouth'
  const mouthX = 0
  const mouthY = -0.27
  const mouthBackZ = backHeight(mouthX, mouthY)
  const mouthGlassZ = glassHeight(mouthX, mouthY)
  mouthGroup.position.set(mouthX, mouthY, mouthBackZ + (mouthGlassZ - mouthBackZ) * 0.4)
  mouthGroup.quaternion.setFromUnitVectors(
    Z_AXIS,
    surfaceNormal(glassHeight, mouthX, mouthY, new THREE.Vector3())
  )

  const arcGeometry = new THREE.TorusGeometry(0.105, 0.014, 10, 36, Math.PI)
  arcGeometry.rotateZ(Math.PI) // open downwards: a smile
  const mouthArc = new THREE.Mesh(arcGeometry, mouthMaterial)
  mouthArc.name = 'mouth-smile'
  mouthGroup.add(mouthArc)

  const frownGeometry = new THREE.TorusGeometry(0.1, 0.014, 10, 36, Math.PI)
  const mouthFrown = new THREE.Mesh(frownGeometry, mouthMaterial)
  mouthFrown.name = 'mouth-frown'
  mouthFrown.position.y = -0.03
  mouthGroup.add(mouthFrown)

  const oGeometry = new THREE.TorusGeometry(0.052, 0.015, 10, 30)
  const mouthO = new THREE.Mesh(oGeometry, mouthMaterial)
  mouthO.name = 'mouth-o'
  mouthO.scale.set(1, 1.15, 1)
  mouthGroup.add(mouthO)

  // Filled half-disc: reads as a wide open laughing mouth.
  const openGeometry = new THREE.CircleGeometry(0.098, 28, Math.PI, Math.PI)
  const mouthOpen = new THREE.Mesh(openGeometry, mouthMaterial)
  mouthOpen.name = 'mouth-open'
  mouthOpen.position.y = -0.01
  mouthOpen.scale.set(1.2, 1.05, 1)
  mouthGroup.add(mouthOpen)

  // Squiggle for the dizzy expression.
  const mouthWavy = new THREE.Mesh(buildWavyMouthGeometry(), mouthMaterial)
  mouthWavy.name = 'mouth-wavy'
  mouthWavy.position.y = -0.005
  mouthGroup.add(mouthWavy)

  // Straight bar for the squint / annoyed expression.
  const flatGeometry = new THREE.BoxGeometry(0.15, 0.016, 0.018)
  const mouthFlat = new THREE.Mesh(flatGeometry, mouthMaterial)
  mouthFlat.name = 'mouth-flat'
  mouthFlat.position.y = -0.02
  mouthGroup.add(mouthFlat)
  group.add(mouthGroup)

  // ---------------------------------------------------------------- brows ---
  // Angry: two short glowing bars slanted inwards.
  const brows = new THREE.Group()
  brows.name = 'brows'
  const browY = 0.36
  const browBackZ = backHeight(EYES.x, browY)
  const browGlassZ = glassHeight(EYES.x, browY)
  brows.position.set(0, browY, browBackZ + (browGlassZ - browBackZ) * 0.4)
  brows.quaternion.setFromUnitVectors(
    Z_AXIS,
    surfaceNormal(glassHeight, 0, browY, new THREE.Vector3())
  )

  const browGeometry = new THREE.BoxGeometry(0.17, 0.022, 0.02)
  for (const side of [-1, 1]) {
    const bar = new THREE.Mesh(browGeometry, mouthMaterial)
    bar.name = side < 0 ? 'brow-left' : 'brow-right'
    bar.position.set(side * EYES.x, 0, 0)
    bar.rotation.z = side < 0 ? -0.34 : 0.34
    brows.add(bar)
  }
  brows.visible = false
  group.add(brows)

  // Curious: one raised arc over the right eye.
  const browCurious = new THREE.Group()
  browCurious.name = 'brow-curious'
  const curiousBrowX = EYES.x
  const curiousBrowY = 0.245
  const curiousBackZ = backHeight(curiousBrowX, curiousBrowY)
  const curiousGlassZ = glassHeight(curiousBrowX, curiousBrowY)
  browCurious.position.set(
    curiousBrowX,
    curiousBrowY,
    curiousBackZ + (curiousGlassZ - curiousBackZ) * 0.45
  )
  browCurious.quaternion.setFromUnitVectors(
    Z_AXIS,
    surfaceNormal(glassHeight, curiousBrowX, curiousBrowY, new THREE.Vector3())
  )
  const curiousBrowMesh = new THREE.Mesh(
    new THREE.TorusGeometry(0.055, 0.011, 8, 20, Math.PI),
    mouthMaterial
  )
  curiousBrowMesh.name = 'brow-curious-arc'
  browCurious.add(curiousBrowMesh)
  browCurious.visible = false
  group.add(browCurious)

  // ------------------------------------------------------- sad / shy extras --
  // Tear streams under the eyes, used by the sad (one) and cry (both) faces.
  const tearMaterial = new THREE.MeshStandardMaterial({
    color: 0x03161d,
    emissive: PALETTE.cyanHighlight,
    emissiveIntensity: 1.9,
    roughness: 0.2,
    metalness: 0
  })
  const tearDropGeometry = new THREE.SphereGeometry(0.026, 18, 14)
  const tearTipGeometry = new THREE.ConeGeometry(0.016, 0.05, 12)

  const buildTear = (x, y, name) => {
    const tearGroup = new THREE.Group()
    tearGroup.name = name
    const backZ = backHeight(x, y)
    const glassZ = glassHeight(x, y)
    tearGroup.position.set(x, y, backZ + (glassZ - backZ) * 0.45)
    tearGroup.quaternion.setFromUnitVectors(
      Z_AXIS,
      surfaceNormal(glassHeight, x, y, new THREE.Vector3())
    )

    const drop = new THREE.Mesh(tearDropGeometry, tearMaterial)
    drop.name = `${name}-drop`
    drop.position.set(0, -0.012, 0.008)
    drop.scale.set(1, 1.15, 0.55)
    tearGroup.add(drop)

    const tip = new THREE.Mesh(tearTipGeometry, tearMaterial)
    tip.name = `${name}-tip`
    tip.position.set(0, 0.035, 0.008)
    tearGroup.add(tip)

    tearGroup.visible = false
    return tearGroup
  }

  const tear = buildTear(-0.3, -0.16, 'tear')
  const tearRight = buildTear(0.3, -0.16, 'tear-right')
  group.add(tear, tearRight)

  // Two soft pink cheek glows for the shy expression, on the screen behind
  // the glass next to the lower corners of the face.
  const blushMaterial = new THREE.MeshBasicMaterial()
  blushMaterial.color.setRGB(2.2, 0.7, 0.9)
  const blushGeometry = new THREE.CircleGeometry(0.055, 24)
  const blushGroups = []
  for (const side of [-1, 1]) {
    const blushX = side * 0.46
    const blushY = -0.28
    const blushBackZ = backHeight(blushX, blushY)
    const blushGlassZ = glassHeight(blushX, blushY)
    const blush = new THREE.Group()
    blush.name = side < 0 ? 'blush-left' : 'blush-right'
    blush.position.set(blushX, blushY, blushBackZ + (blushGlassZ - blushBackZ) * 0.42)
    blush.quaternion.setFromUnitVectors(
      Z_AXIS,
      surfaceNormal(glassHeight, blushX, blushY, new THREE.Vector3())
    )
    const patch = new THREE.Mesh(blushGeometry, blushMaterial)
    patch.name = 'blush-patch'
    patch.scale.set(1.35, 0.62, 1)
    patch.rotation.z = side * 0.16
    blush.add(patch)
    blush.visible = false
    blushGroups.push(blush)
    group.add(blush)
  }

  // ------------------------------------------------------------ sparkles ----
  // Tiny gold / pale stars floating around the head for the sparkle expression.
  const sparkles = new THREE.Group()
  sparkles.name = 'sparkles'
  const goldMaterial = new THREE.MeshBasicMaterial()
  goldMaterial.color.setRGB(2.6, 1.75, 0.6)
  const paleMaterial = new THREE.MeshBasicMaterial()
  paleMaterial.color.setRGB(1.4, 2.2, 2.4)
  const sparkleDefinitions = [
    { x: 1.08, y: 0.5, z: 0.5, scale: 1, phase: 0, spin: 1.2, material: goldMaterial },
    { x: 1.32, y: 0.1, z: 0.28, scale: 0.72, phase: 1.7, spin: -1.5, material: goldMaterial },
    { x: 0.94, y: 0.8, z: 0.34, scale: 0.56, phase: 3.1, spin: 1.8, material: paleMaterial },
    { x: -1.16, y: 0.5, z: 0.3, scale: 0.66, phase: 2.2, spin: -0.9, material: goldMaterial }
  ]
  const sparkleGeometry = buildStarGeometry(0.07, 0.022)
  for (let i = 0; i < sparkleDefinitions.length; i += 1) {
    const definition = sparkleDefinitions[i]
    const star = new THREE.Mesh(sparkleGeometry, definition.material)
    star.name = `sparkle-${i}`
    star.position.set(definition.x, definition.y, definition.z)
    star.rotation.z = definition.phase
    star.scale.setScalar(definition.scale)
    star.userData.baseScale = definition.scale
    star.userData.phase = definition.phase
    star.userData.spin = definition.spin
    sparkles.add(star)
  }
  sparkles.visible = false
  group.add(sparkles)

  // --------------------------------------------------------- transparent glass --
  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: PALETTE.glass,
    transparent: true,
    opacity: 0.58,
    roughness: 0.12,
    metalness: 0.1,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    depthWrite: false,
    ior: 1.5
  })
  const glass = new THREE.Mesh(
    buildPatchGeometry(glassHeight, VISOR.glassHalfWidth, VISOR.glassHalfHeight),
    glassMaterial
  )
  glass.name = 'visor-glass'
  glass.renderOrder = 10
  glass.castShadow = false
  glass.receiveShadow = false
  group.add(glass)

  // ------------------------------------------------------------- visor trim --
  const rimMaterial = new THREE.MeshStandardMaterial({
    color: 0x0a2c36,
    emissive: PALETTE.cyan,
    emissiveIntensity: 0.55,
    roughness: 0.3,
    metalness: 0.1
  })
  const rim = new THREE.Mesh(
    buildOvalTube(glassHeight, VISOR.glassHalfWidth, VISOR.glassHalfHeight, VISOR.rimTube),
    rimMaterial
  )
  rim.name = 'visor-rim'
  group.add(rim)

  const seamMaterial = new THREE.MeshStandardMaterial({
    color: PALETTE.ink,
    roughness: 0.5,
    metalness: 0.25
  })
  const visorSeam = new THREE.Mesh(
    buildOvalTube(
      (x, y) => sphereHeight(VISOR.seamRadius, x, y),
      VISOR.seamHalfWidth,
      VISOR.seamHalfHeight,
      VISOR.seamTube,
      6
    ),
    seamMaterial
  )
  visorSeam.name = 'visor-seam'
  group.add(visorSeam)

  const bezelMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xe9f5fc,
    roughness: 0.34,
    metalness: 0,
    clearcoat: 0.6,
    clearcoatRoughness: 0.16,
    ior: 1.45
  })
  const bezel = new THREE.Mesh(
    buildOvalTube(
      (x, y) => sphereHeight(VISOR.bezelRadius, x, y),
      VISOR.bezelHalfWidth,
      VISOR.bezelHalfHeight,
      VISOR.bezelTube,
      10
    ),
    bezelMaterial
  )
  bezel.name = 'visor-bezel'
  bezel.castShadow = true
  group.add(bezel)

  // ------------------------------------------------------------ shell seams --
  const browSeam = buildCappedSeam(
    latitudeArc(DETAILS.browPolar, DETAILS.browAzimuth[0], DETAILS.browAzimuth[1]),
    DETAILS.seamTube,
    seamMaterial,
    'panel-seam-brow'
  )
  group.add(browSeam)

  for (let i = 0; i < DETAILS.sideAzimuth.length; i += 1) {
    const seam = buildCappedSeam(
      meridianArc(DETAILS.sideAzimuth[i], DETAILS.sidePolar[0], DETAILS.sidePolar[1]),
      DETAILS.seamTube,
      seamMaterial,
      i === 0 ? 'panel-seam-right' : 'panel-seam-left'
    )
    group.add(seam)
  }

  const hatchSeam = buildCappedSeam(
    latitudeArc(DETAILS.hatchPolar, DETAILS.hatchAzimuth[0], DETAILS.hatchAzimuth[1], 20),
    DETAILS.seamTube,
    seamMaterial,
    'bottom-hatch'
  )
  group.add(hatchSeam)

  const backSeam = buildCappedSeam(
    latitudeArc(DETAILS.backPolar, DETAILS.backAzimuth[0], DETAILS.backAzimuth[1]),
    DETAILS.seamTube,
    seamMaterial,
    'panel-seam-back'
  )
  group.add(backSeam)

  // Short curved chin-plate seam running down the chin under the visor.
  const chinSeam = buildCappedSeam(
    meridianArc(DETAILS.chinAzimuth, DETAILS.chinPolarRange[0], DETAILS.chinPolarRange[1]),
    DETAILS.seamTube,
    seamMaterial,
    'chin-plate-seam'
  )
  group.add(chinSeam)

  // ---------------------------------------------------------------- top cap --
  const capGeometry = new THREE.CylinderGeometry(0.07, 0.09, 0.08, 32)
  const topCap = new THREE.Mesh(capGeometry, bezelMaterial)
  topCap.name = 'top-cap'
  topCap.position.set(0, 0.99, 0)
  topCap.castShadow = true
  group.add(topCap)

  const capSeam = new THREE.Mesh(new THREE.TorusGeometry(0.079, 0.0045, 8, 40), seamMaterial)
  capSeam.name = 'top-cap-seam'
  capSeam.rotation.x = Math.PI / 2
  capSeam.position.set(0, 0.9968, 0)
  group.add(capSeam)

  // --------------------------------------------------------------- vents ----
  // Slot bars are sunk into the shell so only their dark top face shows: they
  // read as flush vent slits instead of floating boxes at grazing angles.
  const ventMaterial = new THREE.MeshStandardMaterial({
    color: 0x02080c,
    roughness: 0.6,
    metalness: 0.2
  })
  const ventGeometry = new THREE.BoxGeometry(0.072, 0.01, 0.012)

  const ventAnchors = [{ name: 'vent-left', x: -0.8, y: -0.32, tilt: 0.28 }]
  for (const anchor of ventAnchors) {
    const vent = shellAnchor(anchor.x, anchor.y, 0.001)
    vent.name = anchor.name
    for (let slot = -1; slot <= 1; slot += 1) {
      const mesh = new THREE.Mesh(ventGeometry, ventMaterial)
      mesh.name = 'vent-slot'
      mesh.position.set(0, slot * 0.028, -0.0035)
      mesh.rotation.z = anchor.tilt
      vent.add(mesh)
    }
    group.add(vent)
  }

  // ------------------------------------------------------- right-side hatch --
  // Small pressed service hatch on the right shell: an oval panel seam with one
  // vent slit inside it.
  const hatchPanel = DETAILS.sideHatch
  const hatchFrame = shellFrame(hatchPanel.x, hatchPanel.y, 0.0005)
  const rightHatch = new THREE.Group()
  rightHatch.name = 'hatch-right'
  rightHatch.add(
    buildShellOvalSeam(
      hatchFrame,
      hatchPanel.halfWidth,
      hatchPanel.halfHeight,
      DETAILS.seamTube,
      seamMaterial,
      'hatch-right-seam'
    )
  )

  const hatchVentGeometry = new THREE.BoxGeometry(hatchPanel.slotLength, 0.012, 0.012)
  const hatchVentHolder = new THREE.Group()
  hatchVentHolder.name = 'hatch-right-vent'
  hatchVentHolder.position.copy(hatchFrame.position)
  hatchVentHolder.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(hatchFrame.right, hatchFrame.up, hatchFrame.normal)
  )
  const hatchVent = new THREE.Mesh(hatchVentGeometry, ventMaterial)
  hatchVent.name = 'hatch-right-slot'
  hatchVent.position.set(0, 0, -0.0035)
  hatchVentHolder.add(hatchVent)
  rightHatch.add(hatchVentHolder)
  group.add(rightHatch)

  // --------------------------------------------------------------- rivets ---
  // Two subtle metal-rimmed rivets on the lower white shell. The rim stays only
  // lightly metallic so it still catches the lights without an environment map.
  const rivetRimGeometry = new THREE.TorusGeometry(0.038, 0.008, 10, 28)
  const rivetHeadGeometry = new THREE.SphereGeometry(0.027, 20, 14)
  const rivetRimMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xc2d4dd,
    metalness: 0.35,
    roughness: 0.32,
    clearcoat: 0.7,
    clearcoatRoughness: 0.2
  })
  const rivetHeadMaterial = new THREE.MeshStandardMaterial({
    color: 0x243842,
    metalness: 0.4,
    roughness: 0.45
  })

  for (const rivet of DETAILS.rivets) {
    const frame = shellFrame(rivet.x, rivet.y, 0.0015)
    const holder = new THREE.Group()
    holder.name = rivet.x > 0 ? 'rivet-right' : 'rivet-left'
    holder.position.copy(frame.position)
    holder.quaternion.setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(frame.right, frame.up, frame.normal)
    )

    const rim = new THREE.Mesh(rivetRimGeometry, rivetRimMaterial)
    rim.name = 'rivet-rim'
    holder.add(rim)

    const head = new THREE.Mesh(rivetHeadGeometry, rivetHeadMaterial)
    head.name = 'rivet-head'
    head.position.z = 0.002
    head.scale.z = 0.35
    holder.add(head)

    group.add(holder)
  }

  // --------------------------------------------------------------- button ---
  const buttonGeometry = new THREE.SphereGeometry(0.065, 32, 20)
  const buttonMaterial = new THREE.MeshPhysicalMaterial({
    color: PALETTE.gold,
    metalness: 0.25,
    roughness: 0.35,
    clearcoat: 0.5,
    clearcoatRoughness: 0.2,
    emissive: 0x8a5a12,
    emissiveIntensity: 0.45
  })
  const buttonGroup = shellAnchor(-0.66, -0.54, 0.004)
  buttonGroup.name = 'gold-button'

  const button = new THREE.Mesh(buttonGeometry, buttonMaterial)
  button.name = 'button'
  button.scale.z = 0.55
  button.castShadow = true
  buttonGroup.add(button)

  const glintGeometry = new THREE.SphereGeometry(0.016, 14, 12)
  const glintMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff })
  glintMaterial.color.setRGB(1.4, 1.32, 1.1)
  const glint = new THREE.Mesh(glintGeometry, glintMaterial)
  glint.name = 'button-glint'
  glint.position.set(-0.018, 0.022, 0.036)
  glint.scale.set(1, 1.2, 0.5)
  buttonGroup.add(glint)
  group.add(buttonGroup)

  // ----------------------------------------------------------- expressions --
  /**
   * Apply one of the supported expressions. Unknown names fall back to
   * "neutral"; all face elements stay behind the transparent glass.
   *
   * @param {string} name - one of EXPRESSION_NAMES
   * @returns {string} the expression that was actually applied
   */
  function setExpression(name) {
    const applied = EXPRESSIONS[name] ? name : 'neutral'
    const config = EXPRESSIONS[applied]
    appliedExpression = applied

    for (let i = 0; i < eyeRigs.length; i += 1) {
      const rig = eyeRigs[i]
      const eye = i === 0 ? config.left : config.right
      rig.preset = eye

      rig.group.scale.set(eye.scaleX, eye.scaleY, 1)
      rig.group.quaternion.copy(rig.baseQuaternion)
      if (eye.rotate !== 0) {
        _rollQuaternion.setFromAxisAngle(Z_AXIS, eye.rotate)
        rig.group.quaternion.multiply(_rollQuaternion)
      }
      rig.group.position.copy(rig.basePosition)

      for (const key of EYE_LENS_MESHES) rig[key].visible = eye.lens === key
      rig.highlight.visible = eye.highlight === true
      rig.heartGlint.visible = eye.lens === 'heart'
    }

    const mouth = config.mouth
    mouthGroup.visible = mouth !== 'none'
    mouthArc.visible = mouth === 'smile'
    mouthFrown.visible = mouth === 'frown'
    mouthO.visible = mouth === 'o'
    mouthOpen.visible = mouth === 'open'
    mouthWavy.visible = mouth === 'wavy'
    mouthFlat.visible = mouth === 'flat'

    brows.visible = config.brows === 'angry'
    browCurious.visible = config.brows === 'curious'
    tear.visible = config.tear === true
    tearRight.visible = config.cry === true
    for (const blush of blushGroups) blush.visible = config.blush === true
    sparkles.visible = config.sparkles === true

    // Do not cut a fresh expression short with a blink, and recentre the idle
    // gaze so the new face is easy to read at a glance.
    nextBlinkAt = Math.max(nextBlinkAt, 1.2)
    gazeX = 0
    gazeY = 0
    gazeTargetX = 0
    gazeTargetY = 0
    nextGazeAt = 1.4 + Math.random() * 2.2

    return applied
  }

  /**
   * Advance the idle face animation. Call this once per frame from main.
   *
   * Runs a periodic blink and a smoothly damped idle gaze (random looks plus a
   * slight drift towards the pointer). It never touches the body group itself,
   * so main.js keeps ownership of the floating idle motion.
   *
   * @param {number} [delta] - seconds since the previous frame.
   * @param {number} [time] - elapsed seconds, used for the slow idle drift.
   * @returns {void}
   */
  function update(delta = 0, time = 0) {
    const dt = THREE.MathUtils.clamp(Number.isFinite(delta) ? delta : 0, 0, 0.1)
    elapsedTime += dt
    const now = Number.isFinite(time) ? time : elapsedTime

    // Periodic blink: a short close/open every few seconds.
    nextBlinkAt -= dt
    if (nextBlinkAt <= 0) {
      blinkTimer = 1e-4
      nextBlinkAt = 2.4 + Math.random() * 2.8
    }
    let blink = 0
    if (blinkTimer > 0) {
      blinkTimer += dt
      const progress = Math.min(blinkTimer / 0.14, 1)
      blink = Math.sin(progress * Math.PI)
      if (progress >= 1) blinkTimer = 0
    }

    // Subtle idle look: pick a new small gaze target every couple of seconds
    // and ease towards it, with the pointer bias and a very slow drift on top.
    nextGazeAt -= dt
    if (nextGazeAt <= 0) {
      gazeTargetX = (Math.random() * 2 - 1) * 0.01
      gazeTargetY = (Math.random() * 2 - 1) * 0.008
      nextGazeAt = 1.3 + Math.random() * 2.4
    }
    const ease = 1 - Math.exp(-7 * dt)
    gazeX += (gazeTargetX + pointer.x * 0.008 - gazeX) * ease
    gazeY += (gazeTargetY + pointer.y * 0.006 - gazeY) * ease
    const driftX = Math.sin(now * 0.6) * 0.0035
    const driftY = Math.cos(now * 0.83) * 0.0025

    for (let i = 0; i < eyeRigs.length; i += 1) {
      const rig = eyeRigs[i]
      const preset = rig.preset
      const blinkable =
        preset.lens === 'capsule' ||
        preset.lens === 'heart' ||
        preset.lens === 'star' ||
        preset.lens === 'round'
      const blinkScale = blinkable ? 1 - blink * 0.94 : 1

      rig.group.scale.set(preset.scaleX, preset.scaleY * blinkScale, 1)
      rig.offset.set(gazeX + driftX, gazeY + driftY, 0)
      rig.offset.applyQuaternion(rig.group.quaternion)
      rig.group.position.copy(rig.basePosition).add(rig.offset)
    }

    // Dizzy spirals keep turning while that expression is active.
    if (appliedExpression === 'dizzy') {
      const spin = dt * 2.6
      eyeRigs[0].spiral.rotation.z += spin
      eyeRigs[1].spiral.rotation.z -= spin
    }

    // Sparkle stars twinkle softly.
    if (sparkles.visible) {
      for (const star of sparkles.children) {
        const data = star.userData
        star.rotation.z += dt * data.spin
        const pulse = data.baseScale * (1 + 0.12 * Math.sin(now * 3.4 + data.phase))
        star.scale.setScalar(pulse)
      }
    }
  }

  setExpression('neutral')

  // --------------------------------------------------------------- dispose --
  function dispose() {
    if (hasWindow) window.removeEventListener('pointermove', handlePointerMove)

    const geometries = new Set()
    const materials = new Set()

    group.traverse((object) => {
      if (!object.isMesh) return
      if (object.geometry) geometries.add(object.geometry)
      const objectMaterials = Array.isArray(object.material) ? object.material : [object.material]
      for (const material of objectMaterials) {
        if (material) materials.add(material)
      }
    })

    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
    group.clear()
  }

  return { group, setExpression, update, dispose }
}
