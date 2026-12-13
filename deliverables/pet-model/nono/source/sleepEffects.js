import * as THREE from 'three'

/**
 * Bottom hover effects for the sleep idle.
 *
 * A cyan containment ring opens under the body and fires soft rings toward the
 * ground, with a faint volumetric cone and ground glow. Zzz sprites float above
 * the body while the pet is asleep.
 */

const CYAN = 0x20d8f2
const CYAN_DEEP = 0x0a9fc0
const WHITE = 0xd8fbff

function additiveMaterial(color, opacity) {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  })
}

export function createHoverRing() {
  const group = new THREE.Group()
  group.name = 'sleep-hover-ring'
  group.visible = false

  const ringMaterial = additiveMaterial(CYAN, 0.85)
  const ringCoreMaterial = additiveMaterial(WHITE, 0.55)
  const beamMaterial = additiveMaterial(CYAN_DEEP, 0.16)
  const pulseMaterial = additiveMaterial(CYAN, 0.4)
  const groundMaterial = additiveMaterial(CYAN, 0.3)

  const mainRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.55, 0.032, 10, 64),
    ringMaterial
  )
  mainRing.rotation.x = Math.PI / 2
  mainRing.position.y = -1.03
  group.add(mainRing)

  const coreRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.48, 0.012, 8, 64),
    ringCoreMaterial
  )
  coreRing.rotation.x = Math.PI / 2
  coreRing.position.y = -1.02
  group.add(coreRing)

  const outerRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.74, 0.008, 8, 64),
    additiveMaterial(CYAN, 0.28)
  )
  outerRing.rotation.x = Math.PI / 2
  outerRing.position.y = -1.08
  group.add(outerRing)

  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.46, 0.78, 1.66, 32, 1, true),
    beamMaterial
  )
  beam.position.y = -1.92
  group.add(beam)

  const pulses = []
  for (let i = 0; i < 3; i += 1) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.4, 0.01, 6, 48),
      pulseMaterial.clone()
    )
    ring.rotation.x = Math.PI / 2
    group.add(ring)
    pulses.push({ mesh: ring, phase: i / 3 })
  }

  const groundGlow = new THREE.Mesh(
    new THREE.CircleGeometry(0.88, 64),
    groundMaterial
  )
  groundGlow.rotation.x = -Math.PI / 2
  groundGlow.position.y = -2.74
  group.add(groundGlow)

  const groundRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.78, 0.014, 8, 64),
    additiveMaterial(CYAN, 0.5)
  )
  groundRing.rotation.x = Math.PI / 2
  groundRing.position.y = -2.73
  group.add(groundRing)

  const light = new THREE.PointLight(CYAN, 0, 4.5, 2)
  light.position.y = -1.5
  group.add(light)

  const materials = [
    ringMaterial,
    ringCoreMaterial,
    beamMaterial,
    groundMaterial,
    outerRing.material,
    groundRing.material,
    ...pulses.map((pulse) => pulse.mesh.material)
  ]
  const geometries = [
    mainRing.geometry,
    coreRing.geometry,
    outerRing.geometry,
    beam.geometry,
    groundGlow.geometry,
    groundRing.geometry,
    ...pulses.map((pulse) => pulse.mesh.geometry)
  ]

  let active = 0

  function update(amount, time) {
    const target = THREE.MathUtils.clamp(Number.isFinite(amount) ? amount : 0, 0, 1)
    active = target
    group.visible = target > 0.025
    if (!group.visible) return

    const pulse = 0.5 + 0.5 * Math.sin(time * 3.2)
    mainRing.rotation.z = time * 0.35
    mainRing.scale.setScalar(0.92 + active * 0.08 + pulse * 0.03)
    coreRing.rotation.z = -time * 0.5
    outerRing.rotation.z = time * 0.22
    outerRing.scale.setScalar(1 + pulse * 0.025)

    ringMaterial.opacity = active * (0.62 + pulse * 0.22)
    ringCoreMaterial.opacity = active * (0.38 + pulse * 0.2)
    outerRing.material.opacity = active * (0.18 + pulse * 0.1)
    beamMaterial.opacity = active * (0.1 + pulse * 0.05)
    groundMaterial.opacity = active * (0.2 + pulse * 0.1)
    groundRing.material.opacity = active * (0.32 + pulse * 0.18)
    light.intensity = active * (0.55 + pulse * 0.25)

    for (const pulseRing of pulses) {
      const travel = (time * 0.42 + pulseRing.phase) % 1
      pulseRing.mesh.position.y = -1.08 - travel * 1.62
      pulseRing.mesh.scale.setScalar(0.55 + travel * 0.9)
      pulseRing.mesh.material.opacity =
        active * (1 - travel) * (0.18 + pulse * 0.2)
    }
  }

  function dispose() {
    group.clear()
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
    for (const pulse of pulses) pulse.mesh.material.dispose()
    geometries.length = 0
    materials.length = 0
  }

  return { group, update, dispose }
}

function zzzTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.clearRect(0, 0, 128, 128)
  ctx.fillStyle = 'rgba(210, 252, 255, 0.95)'
  ctx.font = 'bold 92px "Segoe UI", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('Z', 64, 66)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

export function createSleepZzz() {
  const group = new THREE.Group()
  group.name = 'sleep-zzz'
  group.visible = false
  const texture = zzzTexture()
  const sprites = []

  for (let i = 0; i < 3; i += 1) {
    const material = new THREE.SpriteMaterial({
      map: texture ?? undefined,
      color: 0xc8fbff,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    })
    const sprite = new THREE.Sprite(material)
    sprite.position.set(0.55 + i * 0.22, 1.25 + i * 0.2, 0.4)
    sprite.scale.setScalar(0.22 - i * 0.03)
    group.add(sprite)
    sprites.push({ sprite, phase: i / 3, index: i })
  }

  function update(amount, time) {
    const target = THREE.MathUtils.clamp(Number.isFinite(amount) ? amount : 0, 0, 1)
    group.visible = target > 0.02
    if (!group.visible) return
    for (const entry of sprites) {
      const cycle = (time * 0.3 + entry.phase) % 1
      entry.sprite.position.y = 1.15 + cycle * 0.75
      entry.sprite.position.x = 0.45 + entry.index * 0.2 + Math.sin(time * 1.2 + entry.phase * 6) * 0.05
      entry.sprite.material.opacity =
        target * Math.sin(Math.PI * Math.min(1, cycle * 1.15)) * 0.85
      const scale = (0.24 - entry.index * 0.035) * (0.7 + cycle * 0.5)
      entry.sprite.scale.setScalar(scale)
    }
  }

  function dispose() {
    group.clear()
    for (const entry of sprites) entry.sprite.material.dispose()
    sprites.length = 0
    if (texture) texture.dispose()
  }

  return { group, update, dispose }
}
