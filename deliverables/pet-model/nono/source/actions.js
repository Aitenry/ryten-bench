import * as THREE from 'three'

/**
 * Procedural action system for the ChaoNeng Nono pet preview.
 *
 * Every action is a short, authored motion clip:
 *
 * - `root` tracks drive the whole pet (the group that wraps body.group and
 *   thrusters.group): position / rotation / scale keyframes with anticipation,
 *   overshoot, follow-through and spring-like settle.
 * - `thrusters` tracks add secondary flame motion on top: the thruster group
 *   temporarily stretches, tilts and trails while the pet accelerates, then is
 *   restored to its captured base transform exactly when the action ends.
 * - `beats` are expression changes timed inside the action (first beat applies
 *   on start, later beats at their `at` share of the clip) and the expression
 *   that was active before the action is restored on finish or interrupt.
 *
 * The only time source is the `dt` handed to `update(dt)`; there is no absolute
 * clock. Root and thruster transforms always land exactly on identity/base when
 * the action ends, so the idle motion owned by main.js can take over cleanly.
 *
 * Expression delivery: pass `onExpression(name)` (main can sync params.expression
 * and the GUI there) or let the body be driven directly through
 * `body.setExpression(name)`. Pass `getExpression()` when possible so the exact
 * previous expression can be restored; otherwise the last expression applied by
 * this module is restored (defaulting to `initialExpression` / "neutral").
 * Beat fallbacks are tried in order when the body reports that it could not
 * apply a name (unknown expressions fall back to neutral inside body.js).
 *
 * @param {{
 *   root: THREE.Object3D,
 *   body?: { setExpression?: (name: string) => string, getExpression?: () => string },
 *   thrusters?: { group: THREE.Object3D },
 *   onExpression?: (name: string) => void,
 *   getExpression?: () => string,
 *   initialExpression?: string
 * }} config
 * @returns {{
 *   play: (name: string) => boolean,
 *   update: (dt: number) => boolean,
 *   list: string[],
 *   readonly current: string | null
 * }}
 */

const TWO_PI = Math.PI * 2

// easeOutBack / easeInBack constants.
const BACK_C1 = 1.70158
const BACK_C3 = BACK_C1 + 1

// Keyframe tracks are arrays of [at, value, ease?] where `at` is the normalised
// clip time (0..1) and `ease` is applied from this key to the next one.
// Frames are authored so the plume tips (which already reach about y = +-2 in
// the default camera framing) stay inside the view: jump apex ~y 0.30 with
// <=8% stretch, dash lunge <=0.68 on X, flare burst <=1.18x with a recoil.
const EASINGS = {
  linear: (t) => t,
  in: (t) => t * t * t,
  out: (t) => 1 - (1 - t) ** 3,
  inOut: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  outBack: (t) => 1 + BACK_C3 * (t - 1) ** 3 + BACK_C1 * (t - 1) ** 2,
  inBack: (t) => BACK_C3 * t ** 3 - BACK_C1 * t ** 2
}

/**
 * Sample one scalar keyframe track at normalised clip time `u`.
 *
 * @param {number[][]} keys
 * @param {number} u
 * @returns {number}
 */
function sampleTrack(keys, u) {
  const last = keys.length - 1
  if (last < 0) return 0
  if (u <= keys[0][0]) return keys[0][1]
  if (u >= keys[last][0]) return keys[last][1]

  for (let i = 0; i < last; i += 1) {
    const from = keys[i]
    const to = keys[i + 1]
    if (u > to[0]) continue
    const span = to[0] - from[0]
    const t = span > 0 ? (u - from[0]) / span : 1
    const ease = EASINGS[from[2]] || EASINGS.inOut
    return from[1] + (to[1] - from[1]) * ease(t)
  }
  return keys[last][1]
}

// ------------------------------------------------------------------- props --
//
// Simple procedural props for the expressive actions: floating Zzz, hearts,
// tears, star sparkles, steam puffs, orbit rings, a gold crown and a peek
// panel. Everything is generated from Three.js geometry (no textures, no model
// files) and is spawned when an action starts, animated by the clip, and
// disposed with all of its geometries/materials when the action ends or is
// interrupted. Follow props live on the pet root so they inherit the clip
// motion; the peek panel lives in world space so the pet can slide behind it.

const PROP_COLORS = {
  white: 0xeaffff,
  ink: 0x0e2633,
  cyan: 0x20d8f2,
  cyanBright: 0xbffcff,
  cyanSoft: 0x7fe8ff,
  gold: 0xf5b042,
  goldBright: 0xffd27a,
  heart: 0xff4d6d,
  tear: 0x9fe8ff,
  steam: 0xdfefff,
  panel: 0x1b3346,
  panelEdge: 0x3f7e99
}

function clampUnit(value) {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

/**
 * Glowing standard material for solid props (letters, hearts, crown, dots).
 *
 * @param {number} color
 * @param {number} emissive
 * @param {number} [intensity]
 * @param {THREE.MeshStandardMaterialParameters} [options]
 * @returns {THREE.MeshStandardMaterial}
 */
function makePropMaterial(color, emissive, intensity = 1.4, options = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    emissive,
    emissiveIntensity: intensity,
    roughness: 0.38,
    metalness: 0.05,
    ...options
  })
}

/**
 * Additive, depth-write-off material for halos and orbit rings.
 *
 * @param {number} color
 * @param {number} opacity
 * @returns {THREE.MeshBasicMaterial}
 */
function makeAdditivePropMaterial(color, opacity) {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false
  })
}

/**
 * Chunky extruded heart, point down, centred on its local origin.
 *
 * @param {number} [size]
 * @returns {THREE.ExtrudeGeometry}
 */
function heartGeometry(size = 1) {
  const s = size
  const shape = new THREE.Shape()
  shape.moveTo(0, -0.6 * s)
  shape.bezierCurveTo(-0.32 * s, -0.32 * s, -0.9 * s, -0.04 * s, -0.9 * s, 0.34 * s)
  shape.bezierCurveTo(-0.9 * s, 0.7 * s, -0.34 * s, 0.84 * s, 0, 0.46 * s)
  shape.bezierCurveTo(0.34 * s, 0.84 * s, 0.9 * s, 0.7 * s, 0.9 * s, 0.34 * s)
  shape.bezierCurveTo(0.9 * s, -0.04 * s, 0.32 * s, -0.32 * s, 0, -0.6 * s)

  const depth = 0.2 * s
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.06 * s,
    bevelSize: 0.06 * s,
    bevelSegments: 3,
    curveSegments: 18
  })
  geometry.translate(0, 0, -depth / 2)
  geometry.computeVertexNormals()
  return geometry
}

/**
 * Flat star facing +Z, centred on its local origin.
 *
 * @param {number} [outer]
 * @param {number} [inner]
 * @param {number} [points]
 * @returns {THREE.ShapeGeometry}
 */
function starGeometry(outer = 0.5, inner = 0.21, points = 5) {
  const shape = new THREE.Shape()
  for (let i = 0; i < points * 2; i += 1) {
    const radius = i % 2 === 0 ? outer : inner
    const angle = (i / (points * 2)) * Math.PI * 2 + Math.PI / 2
    const x = Math.cos(angle) * radius
    const y = Math.sin(angle) * radius
    if (i === 0) shape.moveTo(x, y)
    else shape.lineTo(x, y)
  }
  shape.closePath()
  return new THREE.ShapeGeometry(shape)
}

/**
 * Flat four-point twinkle facing +Z.
 *
 * @param {number} [size]
 * @returns {THREE.ShapeGeometry}
 */
function sparkleGeometry(size = 0.5) {
  const r = size
  const w = size * 0.2
  const shape = new THREE.Shape()
  shape.moveTo(0, r)
  shape.quadraticCurveTo(w, w, r, 0)
  shape.quadraticCurveTo(w, -w, 0, -r)
  shape.quadraticCurveTo(-w, -w, -r, 0)
  shape.quadraticCurveTo(-w, w, 0, r)
  shape.closePath()
  return new THREE.ShapeGeometry(shape, 10)
}

/**
 * Flat teardrop facing +Z, tip up. Scale is a multiple of the base drop size.
 *
 * @param {number} [size]
 * @returns {THREE.ShapeGeometry}
 */
function tearGeometry(size = 0.16) {
  const s = size
  const shape = new THREE.Shape()
  shape.moveTo(0, 0.9 * s)
  shape.quadraticCurveTo(0.62 * s, 0.08 * s, 0.55 * s, -0.28 * s)
  shape.quadraticCurveTo(0.5 * s, -0.8 * s, 0, -0.8 * s)
  shape.quadraticCurveTo(-0.5 * s, -0.8 * s, -0.55 * s, -0.28 * s)
  shape.quadraticCurveTo(-0.62 * s, 0.08 * s, 0, 0.9 * s)
  shape.closePath()
  return new THREE.ShapeGeometry(shape, 14)
}

/** sleep: three floating Z letters that drift up past the head. */
function buildSleepProps() {
  const group = new THREE.Group()
  group.name = 'prop-zzz'
  const material = makePropMaterial(PROP_COLORS.white, PROP_COLORS.cyanSoft, 1.5)
  const barGeometry = new THREE.BoxGeometry(0.72, 0.15, 0.1)
  const diagonalGeometry = new THREE.BoxGeometry(0.96, 0.15, 0.1)
  const diagonalAngle = Math.atan2(0.6, 0.72)
  const glyphs = []

  for (let i = 0; i < 3; i += 1) {
    const glyph = new THREE.Group()
    const top = new THREE.Mesh(barGeometry, material)
    top.position.y = 0.33
    const bottom = new THREE.Mesh(barGeometry, material)
    bottom.position.y = -0.33
    const middle = new THREE.Mesh(diagonalGeometry, material)
    middle.rotation.z = diagonalAngle
    glyph.add(top, bottom, middle)
    glyph.visible = false
    group.add(glyph)
    glyphs.push({ glyph, phase: i / 3 })
  }

  function update(u, elapsed) {
    const tail = u > 0.92 ? 1 - (u - 0.92) / 0.08 : 1
    for (const item of glyphs) {
      const cycle = (elapsed * 0.34 + item.phase) % 1
      const fade = Math.sin(Math.PI * Math.min(1, cycle * 1.06)) * tail
      const size = 0.16 + cycle * 0.24
      item.glyph.visible = fade > 0.04
      if (!item.glyph.visible) continue
      item.glyph.position.set(0.58 + cycle * 0.85, 1.1 + cycle * 0.75, 0.12 + cycle * 0.22)
      item.glyph.rotation.z = -0.16 + cycle * 0.22
      item.glyph.rotation.y = -0.15 + cycle * 0.1
      item.glyph.scale.setScalar(Math.max(0.001, size * (0.55 + fade * 0.6)))
    }
  }

  return { group, update }
}

/** hug: a big beating heart beside the body with small hearts drifting up outside the visor. */
function buildHugProps() {
  const group = new THREE.Group()
  group.name = 'prop-heart'
  const heartMaterial = makePropMaterial(PROP_COLORS.heart, 0xff2d55, 1.05, {
    roughness: 0.42
  })

  const big = new THREE.Mesh(heartGeometry(0.62), heartMaterial)
  // Keep the big heart outside the body silhouette so it never covers the visor.
  big.position.set(1.52, 0.18, 0.58)
  group.add(big)

  const smallGeometry = heartGeometry(0.18)
  const smalls = []
  for (let i = 0; i < 4; i += 1) {
    const mesh = new THREE.Mesh(smallGeometry, heartMaterial)
    group.add(mesh)
    smalls.push({ mesh, phase: i / 4, side: i % 2 === 0 ? 1 : -1, drift: 0.55 + (i % 2) * 0.15 })
  }

  function update(u, elapsed) {
    const pop = u < 0.2 ? EASINGS.outBack(clampUnit(u / 0.2)) : 1
    const tail = u > 0.9 ? 1 - (u - 0.9) / 0.1 : 1
    const pulse = 1 + 0.07 * Math.sin(elapsed * 6)
    big.scale.setScalar(Math.max(0.001, pop * pulse * tail))
    big.position.y = 0.18 + Math.sin(elapsed * 2.1) * 0.035
    big.rotation.z = Math.sin(elapsed * 2.7) * 0.05
    for (const item of smalls) {
      const cycle = (elapsed * 0.5 + item.phase) % 1
      const fade = Math.sin(Math.PI * Math.min(1, cycle * 1.1)) * tail
      item.mesh.position.set(
        item.side * (1.02 + cycle * 0.38),
        0.14 + cycle * 0.6,
        0.56 + cycle * 0.12
      )
      item.mesh.scale.setScalar(Math.max(0.001, fade * (0.7 + cycle * 0.5)))
      item.mesh.rotation.z = item.side * (0.25 + cycle * 0.5)
    }
  }

  return { group, update }
}

/**
 * cry / laugh: tear drops falling from the eye corners. The laugh variant
 * squirts shorter, faster tears sideways (tears of joy).
 *
 * @param {{ laugh?: boolean }} [options]
 */
function buildTearProps({ laugh = false } = {}) {
  const group = new THREE.Group()
  group.name = laugh ? 'prop-happy-tears' : 'prop-tears'
  const material = makePropMaterial(PROP_COLORS.tear, 0x38c6f0, 1.5, {
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
    roughness: 0.2
  })
  const geometry = tearGeometry(laugh ? 0.11 : 0.14)
  const drops = []

  for (let i = 0; i < 6; i += 1) {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.visible = false
    group.add(mesh)
    drops.push({
      mesh,
      side: i % 2 === 0 ? -1 : 1,
      phase: (i / 6) * 1.7,
      rate: 1 + (i % 3) * 0.32
    })
  }

  function update(u, elapsed) {
    const tail = u > 0.9 ? 1 - (u - 0.9) / 0.1 : 1
    for (const item of drops) {
      const cycleTime = laugh ? 0.46 : 0.72
      const cycle = ((elapsed * item.rate) / cycleTime + item.phase) % 1
      const fade = Math.sin(Math.PI * Math.min(1, cycle * 1.08)) * tail
      item.mesh.visible = fade > 0.04
      if (!item.mesh.visible) continue
      if (laugh) {
        item.mesh.position.set(
          item.side * (0.3 + cycle * 0.72),
          0.06 - cycle * 0.72 + Math.sin(cycle * Math.PI) * 0.12,
          1.08 + cycle * 0.1
        )
        item.mesh.rotation.z = item.side * (0.5 + cycle * 1.6)
      } else {
        item.mesh.position.set(
          item.side * (0.28 + cycle * 0.1),
          0.08 - cycle * 0.95,
          1.07 + cycle * 0.06
        )
        item.mesh.rotation.z = item.side * cycle * 0.35
      }
      item.mesh.scale.setScalar(Math.max(0.001, fade * (0.75 + cycle * 0.5)))
    }
  }

  return { group, update }
}

/** sparkle: gold/cyan star sparkles orbiting the head. */
function buildSparkleProps() {
  const group = new THREE.Group()
  group.name = 'prop-sparkles'
  const goldMaterial = makePropMaterial(PROP_COLORS.gold, 0xffb347, 1.7)
  const cyanMaterial = makePropMaterial(PROP_COLORS.cyanBright, PROP_COLORS.cyan, 1.5)
  const fiveStar = starGeometry(0.24, 0.1, 5)
  const fourStar = sparkleGeometry(0.15)
  const stars = []

  for (let i = 0; i < 9; i += 1) {
    const useGold = i % 2 === 0
    const mesh = new THREE.Mesh(
      i % 3 === 0 ? fourStar : fiveStar,
      useGold ? goldMaterial : cyanMaterial
    )
    group.add(mesh)
    stars.push({
      mesh,
      phase: (i / 9) * Math.PI * 2,
      radius: 0.95 + (i % 3) * 0.2,
      height: 0.05 + ((i * 0.37) % 1) * 1.15,
      speed: 1.0 + (i % 4) * 0.22,
      spin: 1.4 + (i % 3) * 0.5
    })
  }

  function update(u, elapsed) {
    const tail = u > 0.88 ? 1 - (u - 0.88) / 0.12 : 1
    for (const item of stars) {
      const angle = elapsed * item.speed + item.phase
      item.mesh.position.set(
        Math.cos(angle) * item.radius,
        item.height + Math.sin(angle * 1.7) * 0.24,
        0.5 + Math.sin(angle) * 0.42
      )
      const twinkle = 0.45 + 0.55 * Math.abs(Math.sin(elapsed * 3.6 + item.phase))
      item.mesh.scale.setScalar(Math.max(0.001, twinkle * tail))
      item.mesh.rotation.z = elapsed * item.spin + item.phase
      item.mesh.rotation.y = Math.sin(angle) * 0.7
    }
  }

  return { group, update }
}

/** angry: steam puffs boiling off both sides of the head. */
function buildSteamProps() {
  const group = new THREE.Group()
  group.name = 'prop-steam'
  const geometry = new THREE.SphereGeometry(0.12, 12, 10)
  const puffs = []

  for (let i = 0; i < 6; i += 1) {
    const material = new THREE.MeshBasicMaterial({
      color: PROP_COLORS.steam,
      transparent: true,
      opacity: 0,
      depthWrite: false
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.visible = false
    group.add(mesh)
    puffs.push({
      mesh,
      material,
      side: i % 2 === 0 ? 1 : -1,
      phase: i / 6,
      rate: 1 + (i % 3) * 0.4
    })
  }

  function update(u, elapsed) {
    const tail = u > 0.86 ? 1 - (u - 0.86) / 0.14 : 1
    for (const puff of puffs) {
      const cycle = (elapsed * puff.rate * 0.85 + puff.phase) % 1
      const fade = Math.sin(Math.PI * Math.min(1, cycle * 1.1)) * tail
      puff.mesh.visible = fade > 0.03
      if (!puff.mesh.visible) {
        puff.material.opacity = 0
        continue
      }
      puff.mesh.position.set(
        puff.side * (0.72 + cycle * 0.4) + Math.sin(elapsed * 5 + puff.phase * 9) * 0.03,
        1.02 + cycle * 0.72,
        0.1 + cycle * 0.15
      )
      puff.mesh.scale.setScalar(Math.max(0.001, (0.7 + cycle * 1.7) * fade))
      puff.material.opacity = fade * 0.5
    }
  }

  return { group, update }
}

/** hover: a cyan orbit ring with sparks circling the floating pet. */
function buildHoverProps() {
  const group = new THREE.Group()
  group.name = 'prop-hover-ring'
  group.position.y = -0.08

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(1.45, 0.018, 8, 120),
    makeAdditivePropMaterial(PROP_COLORS.cyan, 0.55)
  )
  ring.rotation.x = Math.PI / 2 + 0.16
  group.add(ring)

  const outerRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.7, 0.008, 6, 120),
    makeAdditivePropMaterial(PROP_COLORS.cyanBright, 0.35)
  )
  outerRing.rotation.x = Math.PI / 2 - 0.22
  outerRing.rotation.z = 0.12
  group.add(outerRing)

  const dotGeometry = new THREE.SphereGeometry(0.035, 10, 8)
  const dotMaterial = makePropMaterial(PROP_COLORS.cyanBright, PROP_COLORS.cyan, 2.0)
  const dots = []
  for (let i = 0; i < 10; i += 1) {
    const dot = new THREE.Mesh(dotGeometry, dotMaterial)
    group.add(dot)
    dots.push({ dot, phase: (i / 10) * Math.PI * 2 })
  }

  function update(u, elapsed) {
    const appear = u < 0.2 ? EASINGS.outBack(clampUnit(u / 0.2)) : 1
    const tail = u > 0.88 ? 1 - (u - 0.88) / 0.12 : 1
    const scale = Math.max(0.001, appear * tail)
    group.scale.setScalar(scale)
    group.position.y = -0.08 + Math.sin(elapsed * 1.4) * 0.04
    group.rotation.y = elapsed * 0.6
    ring.rotation.z = elapsed * 0.8
    outerRing.rotation.z = 0.12 - elapsed * 0.5
    for (const item of dots) {
      const angle = elapsed * 1.5 + item.phase
      item.dot.position.set(
        Math.cos(angle) * 1.45,
        Math.sin(angle * 2 + item.phase) * 0.06,
        Math.sin(angle) * 1.45
      )
    }
  }

  return { group, update }
}

/** dizzy: three gyroscope orbit rings with sparks tumbling around the pet. */
function buildDizzyProps() {
  const group = new THREE.Group()
  group.name = 'prop-dizzy-rings'
  group.position.y = 0.1
  const ringSpecs = [
    { radius: 1.25, tube: 0.022, tiltX: 1.05, tiltY: 0.2, speed: 0.9, color: PROP_COLORS.cyan, opacity: 0.5 },
    { radius: 1.05, tube: 0.016, tiltX: -0.7, tiltY: 1.15, speed: -1.25, color: PROP_COLORS.cyanBright, opacity: 0.42 },
    { radius: 1.5, tube: 0.01, tiltX: 0.25, tiltY: -0.55, speed: 0.6, color: PROP_COLORS.cyan, opacity: 0.3 }
  ]
  const rings = []

  for (const spec of ringSpecs) {
    const mesh = new THREE.Mesh(
      new THREE.TorusGeometry(spec.radius, spec.tube, 8, 96),
      makeAdditivePropMaterial(spec.color, spec.opacity)
    )
    mesh.rotation.set(spec.tiltX, spec.tiltY, 0)
    group.add(mesh)
    rings.push({ mesh, spec })
  }

  const dotGeometry = new THREE.OctahedronGeometry(0.05)
  const dotMaterial = makePropMaterial(PROP_COLORS.cyanBright, PROP_COLORS.cyan, 2.0)
  const dots = []
  for (let i = 0; i < 8; i += 1) {
    const dot = new THREE.Mesh(dotGeometry, dotMaterial)
    group.add(dot)
    dots.push({
      dot,
      phase: (i / 8) * Math.PI * 2,
      radius: 1.15 + (i % 2) * 0.25,
      tilt: i * 0.7
    })
  }

  function update(u, elapsed) {
    const appear = u < 0.18 ? EASINGS.outBack(clampUnit(u / 0.18)) : 1
    const tail = u > 0.86 ? 1 - (u - 0.86) / 0.14 : 1
    group.scale.setScalar(Math.max(0.001, appear * tail))
    group.rotation.y = elapsed * 0.6
    group.rotation.z = Math.sin(elapsed * 0.8) * 0.12
    for (const ring of rings) {
      ring.mesh.rotation.x = ring.spec.tiltX + elapsed * ring.spec.speed * 0.35
      ring.mesh.rotation.z = Math.sin(elapsed * ring.spec.speed) * 0.25
    }
    for (const item of dots) {
      const angle = elapsed * 1.6 + item.phase
      item.dot.position.set(
        Math.cos(angle) * item.radius,
        Math.sin(angle * 1.3 + item.tilt) * 0.55,
        Math.sin(angle) * item.radius
      )
    }
  }

  return { group, update }
}

/** crown: a gold crown drops onto the head and wobbles there. */
function buildCrownProps() {
  const group = new THREE.Group()
  group.name = 'prop-crown'
  const gold = makePropMaterial(PROP_COLORS.gold, 0x8a5a12, 0.55, {
    metalness: 0.55,
    roughness: 0.3
  })
  const jewelMaterial = makePropMaterial(PROP_COLORS.cyanBright, PROP_COLORS.cyan, 1.9, {
    roughness: 0.25
  })

  const band = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.055, 10, 36), gold)
  band.rotation.x = Math.PI / 2
  group.add(band)

  const spikeGeometry = new THREE.ConeGeometry(0.06, 0.28, 4)
  const tipGeometry = new THREE.SphereGeometry(0.028, 10, 8)
  const jewelGeometry = new THREE.OctahedronGeometry(0.06)
  for (let i = 0; i < 5; i += 1) {
    const angle = (i / 5) * Math.PI * 2 + Math.PI / 2
    const x = Math.cos(angle) * 0.3
    const z = Math.sin(angle) * 0.3
    const spike = new THREE.Mesh(spikeGeometry, gold)
    spike.position.set(x, 0.19, z)
    spike.rotation.z = -x * 0.5
    spike.rotation.x = z * 0.5
    group.add(spike)
    const tip = new THREE.Mesh(tipGeometry, gold)
    tip.position.set(x, 0.34, z)
    group.add(tip)
    const jewel = new THREE.Mesh(jewelGeometry, jewelMaterial)
    jewel.position.set(Math.cos(angle) * 0.36, 0, Math.sin(angle) * 0.36)
    group.add(jewel)
  }

  group.position.set(0, 1.9, 0)
  group.rotation.y = -0.2

  function update(u, elapsed) {
    const drop = u < 0.38 ? 1 - EASINGS.outBack(clampUnit(u / 0.38)) : 0
    const tail = u > 0.9 ? 1 - (u - 0.9) / 0.1 : 1
    const settle = Math.max(-0.03, drop)
    group.position.y = 1.07 + settle * 0.82
    group.position.x = Math.sin(elapsed * 1.3) * 0.02
    group.rotation.z = Math.sin(elapsed * 5.2) * 0.05 * (1 - Math.max(0, drop))
    group.rotation.y = -0.2 + Math.sin(elapsed * 0.9) * 0.04
    group.scale.setScalar(Math.max(0.001, tail))
  }

  return { group, update }
}

/** peek: a world-space side panel that the pet hides behind and peeks around. */
function buildPeekProps() {
  const group = new THREE.Group()
  group.name = 'prop-peek-panel'

  const panelMaterial = new THREE.MeshStandardMaterial({
    color: PROP_COLORS.panel,
    roughness: 0.55,
    metalness: 0.3
  })
  const panel = new THREE.Mesh(new THREE.BoxGeometry(1.6, 4.2, 0.18), panelMaterial)
  group.add(panel)

  const edgeMaterial = makePropMaterial(PROP_COLORS.panelEdge, PROP_COLORS.cyan, 1.2, {
    metalness: 0.35,
    roughness: 0.4
  })
  for (const side of [-1, 1]) {
    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.045, 4.2, 0.22), edgeMaterial)
    edge.position.set(side * 0.8, 0, 0.02)
    group.add(edge)
  }
  for (let i = 0; i < 3; i += 1) {
    const seam = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.022, 0.02), edgeMaterial)
    seam.position.set(0, 1.2 - i * 1.2, 0.11)
    group.add(seam)
  }

  const boltGeometry = new THREE.SphereGeometry(0.05, 10, 8)
  const boltMaterial = new THREE.MeshStandardMaterial({
    color: PROP_COLORS.ink,
    roughness: 0.5,
    metalness: 0.5
  })
  for (const [x, y] of [[-0.6, 1.75], [0.6, 1.75], [-0.6, -1.75], [0.6, -1.75]]) {
    const bolt = new THREE.Mesh(boltGeometry, boltMaterial)
    bolt.position.set(x, y, 0.12)
    group.add(bolt)
  }

  group.position.set(-1.7, -4.4, 1.25)

  function update(u) {
    const rise = u < 0.18 ? EASINGS.out(clampUnit(u / 0.18)) : 1
    const fall = u > 0.9 ? EASINGS.in(clampUnit((u - 0.9) / 0.1)) : 0
    const lift = Math.min(1, Math.max(0, 1 - rise + fall))
    group.position.y = -4.4 * lift
  }

  return { group, update, parent: 'world' }
}

// --------------------------------------------------------------- clip table --

/**
 * Action clips. Durations are seconds; `root` / `thrusters` are keyframe
 * tracks; `beats` are expression cues. The first beat always fires on start.
 *
 * Root channels: x, y, z, rx, ry, rz, sx, sy, sz.
 * Thruster channels (secondary flame motion, transient):
 *   fx / fz   - group offset on X / Z (trailing, burst push)
 *   frx / fry / frz - group tilt on X / Y / Z (pitch lag, spin yaw, roll lag)
 *   fscale    - uniform scale (flame stretch / burst)
 *   fsy       - extra vertical squash on top of fscale
 * `props` is an optional builder that spawns a procedural prop/effect group for
 * the clip; it is disposed with all of its resources when the action ends.
 */
const ACTIONS = {
  jump: {
    duration: 0.85,
    beats: [
      { at: 0, name: 'surprised' },
      { at: 0.68, name: 'happy' }
    ],
    root: {
      y: [
        [0, 0],
        [0.14, -0.06, 'out'],
        [0.3, 0.16, 'outBack'],
        [0.48, 0.3, 'out'],
        [0.62, 0.288, 'inOut'],
        [0.8, -0.02, 'inOut'],
        [0.88, 0.014, 'out'],
        [0.96, -0.004, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.14, 0.05, 'out'],
        [0.32, -0.03, 'out'],
        [0.8, 0.02, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.2, 0.012, 'out'],
        [0.55, -0.012, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.14, 0.9, 'out'],
        [0.3, 1.05, 'outBack'],
        [0.48, 1.0, 'inOut'],
        [0.62, 1.01, 'inOut'],
        [0.8, 0.88, 'in'],
        [0.88, 1.035, 'out'],
        [0.96, 0.99, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fsy: [
        [0, 1],
        [0.14, 0.94, 'out'],
        [0.3, 1.015, 'outBack'],
        [0.5, 1.0, 'inOut'],
        [0.8, 0.93, 'in'],
        [0.88, 1.025, 'out'],
        [0.96, 0.995, 'inOut'],
        [1, 1]
      ],
      fscale: [
        [0, 1],
        [0.14, 0.985, 'out'],
        [0.3, 1.04, 'out'],
        [0.6, 1.01, 'inOut'],
        [0.82, 0.98, 'in'],
        [0.9, 1.015, 'out'],
        [1, 1]
      ],
      frx: [
        [0, 0],
        [0.14, -0.02, 'out'],
        [0.32, 0.035, 'out'],
        [0.62, -0.02, 'inOut'],
        [0.88, 0.01, 'inOut'],
        [1, 0]
      ]
    }
  },

  spin: {
    duration: 1.0,
    beats: [{ at: 0.15, name: 'dizzy', fallback: ['sleepy'] }],
    root: {
      ry: [
        [0, 0],
        [0.12, -0.3, 'inOut'],
        [0.2, -0.34, 'in'],
        [0.56, TWO_PI + 0.22, 'out'],
        [0.78, TWO_PI, 'inOut'],
        [1, TWO_PI]
      ],
      y: [
        [0, 0],
        [0.14, -0.015, 'out'],
        [0.3, 0.055, 'out'],
        [0.62, 0.05, 'inOut'],
        [0.82, 0.008, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.14, 0.035, 'out'],
        [0.36, -0.045, 'out'],
        [0.66, 0.02, 'inOut'],
        [0.86, -0.008, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.12, -0.06, 'out'],
        [0.26, 0.05, 'out'],
        [0.5, 0.025, 'inOut'],
        [0.74, -0.012, 'inOut'],
        [0.9, 0.006, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.12, 0.96, 'out'],
        [0.3, 1.03, 'out'],
        [0.62, 1.005, 'inOut'],
        [0.84, 0.998, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fry: [
        [0, 0],
        [0.2, 0, 'out'],
        [0.34, -0.12, 'out'],
        [0.5, 0.03, 'inOut'],
        [0.62, 0.09, 'inOut'],
        [0.8, -0.025, 'inOut'],
        [0.93, 0.008, 'inOut'],
        [1, 0]
      ],
      fscale: [
        [0, 1],
        [0.14, 0.985, 'out'],
        [0.32, 1.045, 'out'],
        [0.55, 1.03, 'inOut'],
        [0.8, 1.005, 'inOut'],
        [1, 1]
      ],
      fsy: [
        [0, 1],
        [0.35, 0.965, 'out'],
        [0.6, 1.015, 'inOut'],
        [0.85, 0.995, 'inOut'],
        [1, 1]
      ],
      frx: [
        [0, 0],
        [0.2, 0.02, 'out'],
        [0.45, -0.03, 'inOut'],
        [0.75, 0.015, 'inOut'],
        [1, 0]
      ]
    }
  },

  shake: {
    duration: 0.65,
    beats: [{ at: 0, name: 'surprised' }],
    root: {
      rz: [
        [0, 0],
        [0.08, -0.035, 'out'],
        [0.16, 0.15, 'out'],
        [0.24, -0.125, 'out'],
        [0.32, 0.1, 'out'],
        [0.4, -0.07, 'out'],
        [0.48, 0.045, 'out'],
        [0.56, -0.026, 'out'],
        [0.68, 0.012, 'out'],
        [0.8, -0.005, 'inOut'],
        [1, 0]
      ],
      x: [
        [0, 0],
        [0.08, 0.012, 'out'],
        [0.16, -0.03, 'out'],
        [0.24, 0.025, 'out'],
        [0.32, -0.02, 'out'],
        [0.4, 0.014, 'out'],
        [0.48, -0.009, 'out'],
        [0.6, 0.004, 'out'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.25, 0.03, 'out'],
        [0.5, -0.022, 'inOut'],
        [0.75, 0.008, 'inOut'],
        [1, 0]
      ]
    },
    thrusters: {
      fscale: [
        [0, 1],
        [0.16, 1.04, 'out'],
        [0.24, 0.98, 'out'],
        [0.32, 1.03, 'out'],
        [0.4, 0.988, 'out'],
        [0.48, 1.02, 'out'],
        [0.58, 0.994, 'out'],
        [0.7, 1.006, 'out'],
        [0.84, 0.998, 'inOut'],
        [1, 1]
      ],
      frx: [
        [0, 0],
        [0.16, 0.025, 'out'],
        [0.24, -0.02, 'out'],
        [0.32, 0.016, 'out'],
        [0.48, -0.01, 'inOut'],
        [0.7, 0.004, 'inOut'],
        [1, 0]
      ]
    }
  },

  dash: {
    duration: 0.8,
    beats: [{ at: 0, name: 'angry' }],
    root: {
      x: [
        [0, 0],
        [0.16, -0.08, 'out'],
        [0.2, -0.09, 'in'],
        [0.34, 0.64, 'out'],
        [0.42, 0.68, 'inOut'],
        [0.58, 0.66, 'inOut'],
        [0.84, -0.035, 'inOut'],
        [0.93, 0.008, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.16, 0.05, 'out'],
        [0.34, -0.18, 'out'],
        [0.56, -0.16, 'inOut'],
        [0.8, 0.045, 'inOut'],
        [0.9, -0.014, 'inOut'],
        [1, 0]
      ],
      y: [
        [0, 0],
        [0.16, -0.025, 'out'],
        [0.34, 0.05, 'out'],
        [0.56, 0.032, 'inOut'],
        [0.8, -0.018, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.3, -0.04, 'out'],
        [0.6, 0.035, 'inOut'],
        [0.85, -0.012, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.16, 0.94, 'out'],
        [0.34, 1.06, 'out'],
        [0.56, 1.02, 'inOut'],
        [0.82, 0.94, 'in'],
        [0.9, 1.03, 'out'],
        [1, 1]
      ],
      sx: [
        [0, 1],
        [0.16, 1.03, 'out'],
        [0.34, 0.96, 'out'],
        [0.56, 0.98, 'inOut'],
        [0.82, 1.035, 'in'],
        [0.9, 0.99, 'out'],
        [1, 1]
      ]
    },
    thrusters: {
      fx: [
        [0, 0],
        [0.16, 0.03, 'out'],
        [0.3, -0.12, 'out'],
        [0.46, -0.06, 'inOut'],
        [0.62, 0.045, 'inOut'],
        [0.78, -0.018, 'inOut'],
        [0.9, 0.006, 'inOut'],
        [1, 0]
      ],
      fz: [
        [0, 0],
        [0.34, 0.025, 'out'],
        [0.6, -0.012, 'inOut'],
        [1, 0]
      ],
      fscale: [
        [0, 1],
        [0.16, 0.985, 'out'],
        [0.34, 1.06, 'out'],
        [0.56, 1.03, 'inOut'],
        [0.82, 0.97, 'in'],
        [0.9, 1.02, 'out'],
        [1, 1]
      ],
      fsy: [
        [0, 1],
        [0.34, 0.945, 'out'],
        [0.58, 1.02, 'inOut'],
        [0.85, 0.995, 'inOut'],
        [1, 1]
      ]
    }
  },

  flare: {
    duration: 0.9,
    beats: [{ at: 0.26, name: 'laugh' }],
    root: {
      z: [
        [0, 0],
        [0.14, 0.02, 'out'],
        [0.34, -0.1, 'out'],
        [0.5, -0.055, 'inOut'],
        [0.66, -0.078, 'inOut'],
        [0.82, -0.02, 'inOut'],
        [0.92, -0.004, 'inOut'],
        [1, 0]
      ],
      y: [
        [0, 0],
        [0.14, -0.03, 'out'],
        [0.34, 0.038, 'out'],
        [0.54, -0.008, 'inOut'],
        [0.7, 0.014, 'inOut'],
        [0.88, -0.004, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.14, 0.03, 'out'],
        [0.34, -0.05, 'out'],
        [0.6, 0.02, 'inOut'],
        [0.85, -0.006, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.14, 0.96, 'out'],
        [0.34, 1.05, 'out'],
        [0.56, 0.995, 'inOut'],
        [0.72, 1.012, 'inOut'],
        [0.9, 0.998, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fscale: [
        [0, 1],
        [0.14, 0.965, 'in'],
        [0.34, 1.16, 'out'],
        [0.48, 1.08, 'inOut'],
        [0.62, 1.13, 'inOut'],
        [0.78, 1.025, 'inOut'],
        [0.9, 1.006, 'inOut'],
        [1, 1]
      ],
      fz: [
        [0, 0],
        [0.14, -0.02, 'in'],
        [0.34, 0.08, 'out'],
        [0.5, 0.042, 'inOut'],
        [0.66, 0.058, 'inOut'],
        [0.84, 0.012, 'inOut'],
        [1, 0]
      ],
      fsy: [
        [0, 1],
        [0.14, 1.025, 'out'],
        [0.34, 0.94, 'out'],
        [0.56, 1.018, 'inOut'],
        [0.8, 0.996, 'inOut'],
        [1, 1]
      ],
      fry: [
        [0, 0],
        [0.34, 0.05, 'out'],
        [0.5, -0.03, 'inOut'],
        [0.7, 0.016, 'inOut'],
        [0.88, -0.005, 'inOut'],
        [1, 0]
      ]
    }
  },

  bounce: {
    duration: 0.95,
    beats: [{ at: 0, name: 'happy' }],
    root: {
      y: [
        [0, 0],
        [0.1, -0.07, 'out'],
        [0.27, 0.24, 'outBack'],
        [0.4, 0, 'in'],
        [0.44, -0.03, 'out'],
        [0.55, 0.14, 'out'],
        [0.68, 0, 'in'],
        [0.72, -0.02, 'out'],
        [0.8, 0.055, 'out'],
        [0.92, 0, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.24, 0.02, 'inOut'],
        [0.5, -0.018, 'inOut'],
        [0.78, 0.012, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.1, 0.87, 'out'],
        [0.23, 1.05, 'out'],
        [0.38, 0.97, 'in'],
        [0.44, 0.86, 'out'],
        [0.53, 1.05, 'out'],
        [0.66, 0.98, 'in'],
        [0.72, 0.9, 'out'],
        [0.8, 1.03, 'out'],
        [0.92, 0.995, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fsy: [
        [0, 1],
        [0.1, 1.02, 'out'],
        [0.23, 0.94, 'out'],
        [0.44, 1.06, 'out'],
        [0.55, 0.96, 'out'],
        [0.72, 1.04, 'out'],
        [0.9, 0.99, 'inOut'],
        [1, 1]
      ],
      fscale: [
        [0, 1],
        [0.1, 0.98, 'out'],
        [0.23, 1.03, 'out'],
        [0.44, 0.98, 'out'],
        [0.66, 1.02, 'out'],
        [0.88, 0.995, 'inOut'],
        [1, 1]
      ]
    }
  },

  roll: {
    duration: 1.05,
    beats: [
      { at: 0, name: 'surprised' },
      { at: 0.34, name: 'dizzy' }
    ],
    root: {
      rz: [
        [0, 0],
        [0.14, -0.28, 'out'],
        [0.2, -0.31, 'in'],
        [0.58, TWO_PI + 0.18, 'out'],
        [0.8, TWO_PI, 'inOut'],
        [1, TWO_PI]
      ],
      y: [
        [0, 0],
        [0.14, -0.03, 'out'],
        [0.3, 0.12, 'out'],
        [0.58, 0.08, 'inOut'],
        [0.84, -0.01, 'inOut'],
        [1, 0]
      ],
      x: [
        [0, 0],
        [0.3, 0.05, 'out'],
        [0.6, -0.03, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.14, 0.95, 'out'],
        [0.34, 1.04, 'out'],
        [0.7, 0.985, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      frz: [
        [0, 0],
        [0.12, 0.09, 'out'],
        [0.24, -0.15, 'out'],
        [0.42, 0.07, 'inOut'],
        [0.6, -0.03, 'inOut'],
        [0.8, 0.012, 'inOut'],
        [1, 0]
      ],
      fsy: [
        [0, 1],
        [0.3, 0.97, 'out'],
        [0.6, 1.02, 'inOut'],
        [0.85, 0.995, 'inOut'],
        [1, 1]
      ],
      fscale: [
        [0, 1],
        [0.3, 1.03, 'out'],
        [0.6, 1.01, 'inOut'],
        [1, 1]
      ]
    }
  },

  hover: {
    duration: 2.2,
    beats: [
      { at: 0, name: 'curious' },
      { at: 0.45, name: 'sparkle' }
    ],
    root: {
      y: [
        [0, 0],
        [0.1, -0.035, 'out'],
        [0.24, 0.14, 'out'],
        [0.36, 0.19, 'inOut'],
        [0.52, 0.16, 'inOut'],
        [0.68, 0.2, 'inOut'],
        [0.82, 0.14, 'inOut'],
        [0.92, 0.03, 'inOut'],
        [1, 0]
      ],
      ry: [
        [0, 0],
        [0.2, 0.07, 'out'],
        [0.4, -0.1, 'inOut'],
        [0.6, 0.08, 'inOut'],
        [0.8, -0.05, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.3, -0.04, 'inOut'],
        [0.6, 0.035, 'inOut'],
        [0.85, -0.015, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.12, 0.97, 'out'],
        [0.3, 1.02, 'out'],
        [0.55, 0.995, 'inOut'],
        [0.8, 1.015, 'inOut'],
        [0.95, 0.998, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fsy: [
        [0, 1],
        [0.12, 1.03, 'out'],
        [0.3, 0.98, 'out'],
        [0.55, 1.015, 'inOut'],
        [0.8, 0.99, 'inOut'],
        [1, 1]
      ],
      fscale: [
        [0, 1],
        [0.2, 1.03, 'out'],
        [0.5, 1.01, 'inOut'],
        [0.8, 1.02, 'inOut'],
        [1, 1]
      ]
    },
    props: buildHoverProps
  },

  peek: {
    duration: 1.9,
    beats: [
      { at: 0, name: 'shy' },
      { at: 0.5, name: 'curious' }
    ],
    root: {
      x: [
        [0, 0],
        [0.08, 0.07, 'out'],
        [0.16, 0.06, 'in'],
        [0.32, -0.72, 'out'],
        [0.46, -0.72, 'linear'],
        [0.58, -0.44, 'out'],
        [0.7, -0.72, 'in'],
        [0.9, -0.12, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.1, -0.04, 'out'],
        [0.32, 0.12, 'out'],
        [0.46, 0.12, 'linear'],
        [0.58, -0.14, 'out'],
        [0.7, 0.1, 'inOut'],
        [0.9, -0.02, 'inOut'],
        [1, 0]
      ],
      y: [
        [0, 0],
        [0.3, 0.02, 'inOut'],
        [0.46, 0.03, 'inOut'],
        [0.58, 0.1, 'out'],
        [0.7, 0.02, 'inOut'],
        [0.9, 0, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.32, 0.02, 'inOut'],
        [0.58, -0.04, 'out'],
        [0.9, 0.01, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.32, 0.985, 'out'],
        [0.58, 1.015, 'out'],
        [0.9, 0.998, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fx: [
        [0, 0],
        [0.08, -0.02, 'out'],
        [0.32, 0.12, 'out'],
        [0.58, -0.05, 'out'],
        [0.7, 0.1, 'inOut'],
        [0.95, -0.01, 'inOut'],
        [1, 0]
      ],
      fsy: [
        [0, 1],
        [0.32, 0.97, 'out'],
        [0.7, 1.01, 'inOut'],
        [1, 1]
      ]
    },
    props: buildPeekProps
  },

  sleep: {
    duration: 2.8,
    beats: [{ at: 0, name: 'sleepy' }],
    root: {
      y: [
        [0, 0],
        [0.12, -0.03, 'out'],
        [0.3, -0.08, 'inOut'],
        [0.45, -0.06, 'inOut'],
        [0.6, -0.085, 'inOut'],
        [0.75, -0.06, 'inOut'],
        [0.9, -0.035, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.2, 0.03, 'out'],
        [0.5, 0.05, 'inOut'],
        [0.85, 0.02, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.2, -0.07, 'out'],
        [0.5, -0.09, 'inOut'],
        [0.8, -0.05, 'inOut'],
        [0.95, -0.01, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.15, 0.99, 'inOut'],
        [0.3, 1.02, 'inOut'],
        [0.45, 1, 'inOut'],
        [0.6, 1.025, 'inOut'],
        [0.75, 1, 'inOut'],
        [0.9, 0.995, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fscale: [
        [0, 1],
        [0.25, 0.99, 'inOut'],
        [0.5, 1.02, 'inOut'],
        [0.75, 0.995, 'inOut'],
        [1, 1]
      ],
      fsy: [
        [0, 1],
        [0.25, 1.015, 'inOut'],
        [0.5, 0.985, 'inOut'],
        [0.75, 1.01, 'inOut'],
        [1, 1]
      ]
    },
    props: buildSleepProps
  },

  hug: {
    duration: 1.25,
    beats: [{ at: 0, name: 'love' }],
    root: {
      z: [
        [0, 0],
        [0.12, -0.04, 'out'],
        [0.3, 0.12, 'out'],
        [0.5, 0.1, 'inOut'],
        [0.7, 0.13, 'inOut'],
        [0.9, 0.02, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.12, -0.02, 'out'],
        [0.35, 0.1, 'out'],
        [0.6, 0.08, 'inOut'],
        [0.9, -0.02, 'inOut'],
        [1, 0]
      ],
      y: [
        [0, 0],
        [0.3, 0.03, 'out'],
        [0.7, 0.02, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.3, 0.03, 'out'],
        [0.42, -0.03, 'out'],
        [0.54, 0.03, 'out'],
        [0.66, -0.025, 'out'],
        [0.8, 0.015, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.15, 1.02, 'out'],
        [0.35, 0.95, 'out'],
        [0.55, 0.97, 'inOut'],
        [0.75, 0.94, 'inOut'],
        [0.9, 1.01, 'out'],
        [1, 1]
      ]
    },
    thrusters: {
      fsy: [
        [0, 1],
        [0.35, 0.96, 'out'],
        [0.75, 1.02, 'inOut'],
        [1, 1]
      ],
      fscale: [
        [0, 1],
        [0.35, 1.025, 'out'],
        [0.8, 0.995, 'inOut'],
        [1, 1]
      ]
    },
    props: buildHugProps
  },

  cry: {
    duration: 1.9,
    beats: [{ at: 0, name: 'cry' }],
    root: {
      y: [
        [0, 0],
        [0.15, -0.05, 'out'],
        [0.4, -0.07, 'inOut'],
        [0.7, -0.06, 'inOut'],
        [0.9, -0.02, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.15, 0.06, 'out'],
        [0.5, 0.1, 'inOut'],
        [0.8, 0.08, 'inOut'],
        [0.95, 0.02, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.15, 0.02, 'out'],
        [0.22, -0.05, 'out'],
        [0.3, 0.042, 'out'],
        [0.38, -0.055, 'out'],
        [0.46, 0.045, 'out'],
        [0.54, -0.04, 'out'],
        [0.62, 0.03, 'out'],
        [0.7, -0.024, 'out'],
        [0.8, 0.017, 'out'],
        [0.9, -0.009, 'out'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.15, 0.97, 'out'],
        [0.22, 0.952, 'out'],
        [0.3, 0.97, 'out'],
        [0.38, 0.952, 'out'],
        [0.46, 0.972, 'out'],
        [0.6, 0.958, 'out'],
        [0.75, 0.985, 'inOut'],
        [0.9, 1, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      frx: [
        [0, 0],
        [0.22, -0.02, 'out'],
        [0.38, 0.02, 'out'],
        [0.54, -0.018, 'out'],
        [0.7, 0.012, 'out'],
        [0.85, -0.006, 'inOut'],
        [1, 0]
      ],
      fsy: [
        [0, 1],
        [0.3, 0.98, 'out'],
        [0.6, 1.015, 'inOut'],
        [0.85, 0.998, 'inOut'],
        [1, 1]
      ]
    },
    props: () => buildTearProps({ laugh: false })
  },

  laugh: {
    duration: 1.5,
    beats: [{ at: 0, name: 'laugh' }],
    root: {
      y: [
        [0, 0],
        [0.12, 0.06, 'out'],
        [0.22, 0.02, 'out'],
        [0.32, 0.07, 'out'],
        [0.42, 0.02, 'out'],
        [0.52, 0.06, 'out'],
        [0.62, 0.02, 'out'],
        [0.74, 0.045, 'out'],
        [0.86, 0.01, 'out'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.15, -0.05, 'out'],
        [0.5, -0.06, 'inOut'],
        [0.8, -0.02, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.2, 0.03, 'out'],
        [0.36, -0.03, 'out'],
        [0.52, 0.025, 'out'],
        [0.68, -0.02, 'out'],
        [0.84, 0.01, 'out'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.12, 1.03, 'out'],
        [0.22, 0.97, 'out'],
        [0.32, 1.03, 'out'],
        [0.42, 0.97, 'out'],
        [0.52, 1.025, 'out'],
        [0.62, 0.975, 'out'],
        [0.74, 1.015, 'out'],
        [0.86, 0.995, 'out'],
        [1, 1]
      ]
    },
    thrusters: {
      fsy: [
        [0, 1],
        [0.12, 0.96, 'out'],
        [0.22, 1.03, 'out'],
        [0.32, 0.96, 'out'],
        [0.42, 1.03, 'out'],
        [0.52, 0.97, 'out'],
        [0.62, 1.02, 'out'],
        [0.74, 0.98, 'out'],
        [0.86, 1.01, 'out'],
        [1, 1]
      ],
      fscale: [
        [0, 1],
        [0.2, 1.025, 'out'],
        [0.5, 1.01, 'inOut'],
        [0.8, 1.015, 'inOut'],
        [1, 1]
      ]
    },
    props: () => buildTearProps({ laugh: true })
  },

  sparkle: {
    duration: 1.7,
    beats: [{ at: 0, name: 'sparkle' }],
    root: {
      y: [
        [0, 0],
        [0.15, -0.03, 'out'],
        [0.35, 0.14, 'out'],
        [0.55, 0.17, 'inOut'],
        [0.75, 0.12, 'inOut'],
        [0.9, 0.03, 'inOut'],
        [1, 0]
      ],
      ry: [
        [0, 0],
        [0.25, 0.16, 'out'],
        [0.5, -0.12, 'inOut'],
        [0.75, 0.08, 'inOut'],
        [0.9, -0.03, 'inOut'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.2, -0.05, 'out'],
        [0.4, 0.06, 'out'],
        [0.6, -0.04, 'inOut'],
        [0.8, 0.02, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.15, 0.96, 'out'],
        [0.4, 1.02, 'out'],
        [0.7, 0.995, 'inOut'],
        [0.9, 1, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fscale: [
        [0, 1],
        [0.2, 1.04, 'out'],
        [0.45, 1.01, 'inOut'],
        [0.7, 1.025, 'inOut'],
        [0.9, 0.998, 'inOut'],
        [1, 1]
      ],
      fry: [
        [0, 0],
        [0.3, 0.04, 'out'],
        [0.6, -0.03, 'inOut'],
        [0.85, 0.012, 'inOut'],
        [1, 0]
      ]
    },
    props: buildSparkleProps
  },

  angry: {
    duration: 1.25,
    beats: [{ at: 0, name: 'angry' }],
    root: {
      rx: [
        [0, 0],
        [0.2, 0.06, 'out'],
        [0.4, 0.075, 'inOut'],
        [0.8, 0.06, 'inOut'],
        [0.95, 0.01, 'inOut'],
        [1, 0]
      ],
      y: [
        [0, 0],
        [0.2, -0.03, 'out'],
        [0.8, -0.025, 'inOut'],
        [1, 0]
      ],
      x: [
        [0, 0],
        [0.2, 0.006, 'linear'],
        [0.27, -0.006, 'linear'],
        [0.34, 0.006, 'linear'],
        [0.41, -0.006, 'linear'],
        [0.48, 0.006, 'linear'],
        [0.55, -0.005, 'linear'],
        [0.62, 0.004, 'linear'],
        [0.74, -0.002, 'linear'],
        [0.9, 0.001, 'linear'],
        [1, 0]
      ],
      rz: [
        [0, 0],
        [0.2, 0.02, 'linear'],
        [0.27, -0.025, 'linear'],
        [0.34, 0.025, 'linear'],
        [0.41, -0.022, 'linear'],
        [0.48, 0.02, 'linear'],
        [0.55, -0.016, 'linear'],
        [0.62, 0.012, 'linear'],
        [0.74, -0.006, 'linear'],
        [0.9, 0.002, 'linear'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.2, 1.035, 'out'],
        [0.6, 1.03, 'inOut'],
        [0.9, 1.005, 'inOut'],
        [1, 1]
      ],
      sx: [
        [0, 1],
        [0.2, 0.978, 'out'],
        [0.6, 0.98, 'inOut'],
        [0.9, 1, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fsy: [
        [0, 1],
        [0.2, 1.04, 'out'],
        [0.6, 1.035, 'inOut'],
        [0.9, 1.005, 'inOut'],
        [1, 1]
      ],
      frx: [
        [0, 0],
        [0.2, 0.015, 'out'],
        [0.27, -0.015, 'linear'],
        [0.34, 0.015, 'linear'],
        [0.41, -0.012, 'linear'],
        [0.55, 0.008, 'linear'],
        [0.75, -0.004, 'inOut'],
        [1, 0]
      ]
    },
    props: buildSteamProps
  },

  dizzy: {
    duration: 1.9,
    beats: [{ at: 0, name: 'dizzy' }],
    root: {
      rz: [
        [0, 0],
        [0.12, -0.1, 'out'],
        [0.25, 0.13, 'out'],
        [0.38, -0.14, 'inOut'],
        [0.52, 0.12, 'inOut'],
        [0.66, -0.09, 'inOut'],
        [0.78, 0.06, 'inOut'],
        [0.9, -0.03, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.12, 0.08, 'out'],
        [0.25, 0.02, 'inOut'],
        [0.38, -0.07, 'inOut'],
        [0.52, -0.1, 'inOut'],
        [0.66, -0.05, 'inOut'],
        [0.78, 0.03, 'inOut'],
        [0.9, 0.01, 'inOut'],
        [1, 0]
      ],
      ry: [
        [0, 0],
        [0.15, 0.12, 'out'],
        [0.35, -0.18, 'inOut'],
        [0.55, 0.16, 'inOut'],
        [0.75, -0.12, 'inOut'],
        [0.9, 0.05, 'inOut'],
        [1, 0]
      ],
      y: [
        [0, 0],
        [0.15, -0.03, 'out'],
        [0.4, 0.04, 'inOut'],
        [0.7, 0.02, 'inOut'],
        [0.95, -0.01, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.2, 0.985, 'out'],
        [0.5, 1.01, 'inOut'],
        [0.8, 0.995, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fry: [
        [0, 0],
        [0.18, 0.08, 'out'],
        [0.4, -0.1, 'inOut'],
        [0.62, 0.07, 'inOut'],
        [0.82, -0.04, 'inOut'],
        [1, 0]
      ],
      fsy: [
        [0, 1],
        [0.25, 0.97, 'out'],
        [0.55, 1.02, 'inOut'],
        [0.85, 0.998, 'inOut'],
        [1, 1]
      ],
      fscale: [
        [0, 1],
        [0.3, 1.025, 'out'],
        [0.6, 1.01, 'inOut'],
        [1, 1]
      ]
    },
    props: buildDizzyProps
  },

  crown: {
    duration: 1.9,
    beats: [
      { at: 0, name: 'sparkle' },
      { at: 0.62, name: 'shy' }
    ],
    root: {
      y: [
        [0, 0],
        [0.18, -0.04, 'out'],
        [0.4, 0.12, 'out'],
        [0.62, 0.1, 'inOut'],
        [0.8, 0.06, 'inOut'],
        [0.95, 0.01, 'inOut'],
        [1, 0]
      ],
      rx: [
        [0, 0],
        [0.2, 0.03, 'out'],
        [0.4, -0.06, 'out'],
        [0.65, -0.05, 'inOut'],
        [0.85, 0.02, 'inOut'],
        [1, 0]
      ],
      ry: [
        [0, 0],
        [0.4, 0.1, 'out'],
        [0.65, 0.16, 'inOut'],
        [0.85, 0.08, 'inOut'],
        [1, 0]
      ],
      sy: [
        [0, 1],
        [0.18, 0.96, 'out'],
        [0.4, 1.03, 'out'],
        [0.7, 1.01, 'inOut'],
        [0.9, 1, 'inOut'],
        [1, 1]
      ]
    },
    thrusters: {
      fsy: [
        [0, 1],
        [0.4, 1.02, 'out'],
        [0.75, 0.995, 'inOut'],
        [1, 1]
      ],
      fscale: [
        [0, 1],
        [0.3, 1.03, 'out'],
        [0.6, 1.01, 'inOut'],
        [1, 1]
      ]
    },
    props: buildCrownProps
  }
}

// Frozen list shared with the GUI so the action buttons always match the clips.
// Ordered MOVE then EMOTE to match the control panel grouping; keep in sync with
// the ACTIONS table above (17 clips).
export const ACTION_NAMES = Object.freeze([
  'jump',
  'bounce',
  'spin',
  'roll',
  'shake',
  'dash',
  'hover',
  'peek',
  'flare',
  'sleep',
  'hug',
  'cry',
  'laugh',
  'sparkle',
  'angry',
  'dizzy',
  'crown'
])

// -------------------------------------------------------------------- system --

function normalizeExpression(value) {
  return typeof value === 'string' && value.length > 0 ? value : 'neutral'
}

/**
 * Build the action system. `root` must be a dedicated group that wraps
 * `body.group` and `thrusters.group`, starts at identity, and is not animated
 * by main.js (idle motion belongs on the child groups).
 *
 * @param {{
 *   root: THREE.Object3D,
 *   body?: { setExpression?: (name: string) => string, getExpression?: () => string },
 *   thrusters?: { group: THREE.Object3D },
 *   onExpression?: (name: string) => void,
 *   getExpression?: () => string,
 *   initialExpression?: string
 * }} [config]
 * @returns {{
 *   play: (name: string) => boolean,
 *   update: (dt: number) => boolean,
 *   list: string[],
 *   readonly current: string | null
 * }}
 */
export function createActions({
  root,
  body,
  thrusters,
  onExpression,
  getExpression,
  initialExpression
} = {}) {
  if (!root || !root.isObject3D) {
    throw new TypeError(
      'createActions: root must be a THREE.Object3D group containing body.group and thrusters.group'
    )
  }

  const pose = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 }
  let active = null

  // Expression state: captured when an action starts, restored when it ends.
  let expressionBase = null
  let lastKnownExpression = normalizeExpression(initialExpression)

  // Transient thrusters.group transform owned by the active clip; captured on
  // start so idle transforms and external values are restored exactly.
  const thrusterBase = { px: 0, pz: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 }
  let thrusterMotionActive = false

  // ------------------------------------------------------------- expressions --

  function resolveCurrentExpression() {
    if (typeof getExpression === 'function') {
      try {
        const value = getExpression()
        if (typeof value === 'string' && value.length > 0) return value
      } catch {
        // Fall through to the body / last known value.
      }
    }

    if (body && typeof body.getExpression === 'function') {
      try {
        const value = body.getExpression()
        if (typeof value === 'string' && value.length > 0) return value
      } catch {
        // Fall through to the last known value.
      }
    }

    return lastKnownExpression
  }

  /**
   * Ask for one expression. Returns the name that was applied, or null when no
   * expression sink is available. Never throws into the render loop.
   *
   * @param {string} name
   * @returns {string | null}
   */
  function requestExpression(name) {
    if (typeof onExpression === 'function') {
      try {
        onExpression(name)
        lastKnownExpression = name
        return name
      } catch {
        // Fall back to the body below.
      }
    }

    if (body && typeof body.setExpression === 'function') {
      try {
        const applied = body.setExpression(name)
        const resolved = typeof applied === 'string' && applied.length > 0 ? applied : name
        lastKnownExpression = resolved
        return resolved
      } catch {
        return null
      }
    }

    return null
  }

  /**
   * Apply one beat, trying its fallback names when the body reports that the
   * requested expression is unsupported (body.js falls back to neutral).
   *
   * @param {{ at?: number, name: string, fallback?: string[] }} beat
   */
  function applyBeat(beat) {
    const chain = [beat.name]
    if (Array.isArray(beat.fallback)) chain.push(...beat.fallback)

    for (let i = 0; i < chain.length; i += 1) {
      const resolved = requestExpression(chain[i])
      if (resolved === null) return
      // Callback mode cannot report the applied name; body mode can, so only
      // there do we notice a silent fallback and try the next candidate.
      if (typeof onExpression !== 'function' && resolved !== chain[i] && i + 1 < chain.length) {
        continue
      }
      return
    }
  }

  function captureExpression() {
    expressionBase = resolveCurrentExpression()
  }

  function restoreExpression() {
    if (expressionBase === null) return
    const base = expressionBase
    expressionBase = null
    requestExpression(base)
  }

  // ---------------------------------------------------------------- thruster --

  function thrusterGroup() {
    const group = thrusters && thrusters.group
    return group && group.isObject3D ? group : null
  }

  function beginThrusterMotion() {
    const group = thrusterGroup()
    if (!group) return
    thrusterBase.px = group.position.x
    thrusterBase.pz = group.position.z
    thrusterBase.rx = group.rotation.x
    thrusterBase.ry = group.rotation.y
    thrusterBase.rz = group.rotation.z
    thrusterBase.sx = group.scale.x
    thrusterBase.sy = group.scale.y
    thrusterBase.sz = group.scale.z
    thrusterMotionActive = true
  }

  function restoreThrusters() {
    if (!thrusterMotionActive) return
    const group = thrusterGroup()
    if (group) {
      group.position.x = thrusterBase.px
      group.position.z = thrusterBase.pz
      group.rotation.x = thrusterBase.rx
      group.rotation.y = thrusterBase.ry
      group.rotation.z = thrusterBase.rz
      group.scale.set(thrusterBase.sx, thrusterBase.sy, thrusterBase.sz)
    }
    thrusterMotionActive = false
  }

  /**
   * Secondary flame motion: the thruster group trails, stretches and squashes
   * while the pet moves. Only the group transform is written, so main.js idle
   * motion on the child groups and the GUI setters keep working underneath.
   */
  function applyThrusterMotion(tracks, u) {
    const group = thrusterGroup()
    if (!group || !thrusterMotionActive) return

    const scale = tracks.fscale ? sampleTrack(tracks.fscale, u) : 1
    const squashY = tracks.fsy ? sampleTrack(tracks.fsy, u) : 1
    const offsetX = tracks.fx ? sampleTrack(tracks.fx, u) : 0
    const offsetZ = tracks.fz ? sampleTrack(tracks.fz, u) : 0
    const tiltX = tracks.frx ? sampleTrack(tracks.frx, u) : 0
    const yawY = tracks.fry ? sampleTrack(tracks.fry, u) : 0
    const rollZ = tracks.frz ? sampleTrack(tracks.frz, u) : 0

    group.position.x = thrusterBase.px + offsetX
    group.position.z = thrusterBase.pz + offsetZ
    group.rotation.x = thrusterBase.rx + tiltX
    group.rotation.y = thrusterBase.ry + yawY
    group.rotation.z = thrusterBase.rz + rollZ
    group.scale.set(
      thrusterBase.sx * scale,
      thrusterBase.sy * scale * squashY,
      thrusterBase.sz * scale
    )
  }

  // ------------------------------------------------------------------ props --

  let propState = null

  function propParent(worldSpace) {
    if (worldSpace && root.parent && root.parent.isObject3D) return root.parent
    return root
  }

  /**
   * Instantiate the props/effects for a clip and attach them either to the pet
   * root (they inherit the clip motion) or to the world (the peek panel).
   *
   * @param {() => ({ group: THREE.Object3D, update?: Function, parent?: string })} build
   */
  function spawnProps(build) {
    if (typeof build !== 'function') return
    let built = null
    try {
      built = build()
    } catch {
      built = null
    }
    if (!built || !built.group || !built.group.isObject3D) return
    const parent = propParent(built.parent === 'world')
    parent.add(built.group)
    propState = {
      group: built.group,
      parent,
      update: typeof built.update === 'function' ? built.update : null,
      elapsed: 0
    }
  }

  function updateProps(u, step) {
    if (!propState) return
    propState.elapsed += step
    if (!propState.update) return
    try {
      propState.update(u, propState.elapsed)
    } catch {
      // A broken prop must never break the clip or the render loop.
    }
  }

  /** Remove the active props and dispose every geometry and material they own. */
  function disposeProps() {
    if (!propState) return
    const { group, parent } = propState
    propState = null
    if (parent && group.parent === parent) parent.remove(group)

    const geometries = new Set()
    const materials = new Set()
    group.traverse((object) => {
      if (object.geometry) geometries.add(object.geometry)
      const list = Array.isArray(object.material) ? object.material : [object.material]
      for (const material of list) {
        if (material) materials.add(material)
      }
    })
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
    group.clear()
  }

  // -------------------------------------------------------------- root clip --

  function applyRoot(tracks, u) {
    const clip = tracks || {}

    const sy = clip.sy ? sampleTrack(clip.sy, u) : 1
    // Keep the silhouette volume-ish when the pet squashes/stretches: the two
    // other axes compensate half of the vertical change by default.
    const compensation = 1 + (1 - sy) * 0.5

    pose.x = clip.x ? sampleTrack(clip.x, u) : 0
    pose.y = clip.y ? sampleTrack(clip.y, u) : 0
    pose.z = clip.z ? sampleTrack(clip.z, u) : 0
    pose.rx = clip.rx ? sampleTrack(clip.rx, u) : 0
    pose.ry = clip.ry ? sampleTrack(clip.ry, u) : 0
    pose.rz = clip.rz ? sampleTrack(clip.rz, u) : 0
    pose.sx = clip.sx ? sampleTrack(clip.sx, u) : compensation
    pose.sy = sy
    pose.sz = clip.sz ? sampleTrack(clip.sz, u) : compensation

    root.position.set(pose.x, pose.y, pose.z)
    root.rotation.set(pose.rx, pose.ry, pose.rz)
    root.scale.set(pose.sx, pose.sy, pose.sz)
  }

  function resetRoot() {
    root.position.set(0, 0, 0)
    root.rotation.set(0, 0, 0)
    root.scale.set(1, 1, 1)
  }

  // ---------------------------------------------------------------- timeline --

  function applyBeats(u) {
    const beats = active.entry.beats
    if (!beats || beats.length === 0) return

    let index = active.beatIndex
    for (let i = index + 1; i < beats.length; i += 1) {
      if (u >= beats[i].at) index = i
      else break
    }
    if (index === active.beatIndex) return
    active.beatIndex = index
    applyBeat(beats[index])
  }

  function stopActive() {
    if (!active) return
    active = null
    disposeProps()
    restoreThrusters()
    restoreExpression()
    resetRoot()
  }

  /**
   * Start a timed action. Resets root and expression state first; a running
   * action is replaced. Unknown names are ignored.
   *
   * @param {string} name - One of `list`.
   * @returns {boolean} True when the action started.
   */
  function play(name) {
    if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
      return false
    }

    stopActive()
    resetRoot()

    const entry = ACTIONS[name]
    active = { name, entry, elapsed: 0, beatIndex: -1 }

    if (entry.beats && entry.beats.length > 0) {
      captureExpression()
      active.beatIndex = 0
      applyBeat(entry.beats[0])
    }
    if (entry.thrusters) beginThrusterMotion()
    if (entry.props) spawnProps(entry.props)
    return true
  }

  /**
   * Advance the active action by `dt` seconds. Samples the root and secondary
   * thruster tracks, fires expression beats, and resets everything exactly
   * when the clip ends.
   *
   * @param {number} dt - Elapsed seconds since the previous frame.
   * @returns {boolean} True while an action is still running.
   */
  function update(dt) {
    if (!active) return false

    const step = Number.isFinite(dt) && dt > 0 ? dt : 0
    active.elapsed += step

    const u = active.elapsed / active.entry.duration
    if (u >= 1) {
      stopActive()
      return false
    }

    applyRoot(active.entry.root, u)
    if (active.entry.thrusters) applyThrusterMotion(active.entry.thrusters, u)
    if (active.entry.props) updateProps(u, step)
    applyBeats(u)
    return true
  }

  return {
    play,
    update,
    list: ACTION_NAMES.slice(),
    get current() {
      return active ? active.name : null
    }
  }
}
