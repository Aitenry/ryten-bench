import * as THREE from 'three'

/**
 * Flush mechanical panel lines for the sleep sequence.
 *
 * No protruding parts: each thruster dock and the bottom hover interface are
 * drawn as thin surface seams, concentric iris lines and soft glow blur. When
 * the thrusters retract or the hover ring opens, the line segments rotate and
 * brighten so the mechanism reads as part of the shell.
 */

const WHITE = 0xf7fcff
const INK = 0x0e2633
const CYAN = 0x20d8f2

const PORT_DIRECTIONS = [
  new THREE.Vector3(-1, 1.15, 0),
  new THREE.Vector3(1, 1.15, 0),
  new THREE.Vector3(-1.15, -0.95, 0),
  new THREE.Vector3(1.15, -0.95, 0)
]

function glowTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  gradient.addColorStop(0, 'rgba(150, 250, 255, 0.65)')
  gradient.addColorStop(0.4, 'rgba(40, 220, 250, 0.28)')
  gradient.addColorStop(1, 'rgba(0, 160, 210, 0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 128, 128)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

function circlePoints(radius, start, end, steps = 40) {
  const points = []
  for (let i = 0; i <= steps; i += 1) {
    const angle = start + ((end - start) * i) / steps
    points.push(new THREE.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0))
  }
  return points
}

function ringGeometry(radius, start = 0, end = Math.PI * 2, tube = 0.0035) {
  const curve = new THREE.CatmullRomCurve3(circlePoints(radius, start, end), end - start >= Math.PI * 2 - 1e-4, 'centripetal')
  return new THREE.TubeGeometry(curve, 48, tube, 5, false)
}

export function createBodyMechanisms(bodyGroup) {
  const sharedTexture = glowTexture()
  const geometries = []
  const materials = []
  const inkMaterial = new THREE.MeshBasicMaterial({
    color: INK,
    transparent: true,
    opacity: 0.55,
    depthWrite: false
  })
  materials.push(inkMaterial)

  const ports = []
  for (const direction of PORT_DIRECTIONS) {
    const port = new THREE.Group()
    port.name = 'dock-seams'
    const dir = direction.clone().normalize()
    port.position.copy(dir).multiplyScalar(0.998)
    port.lookAt(dir.clone().multiplyScalar(2))

    const outer = new THREE.Mesh(ringGeometry(0.205, 0, Math.PI * 2, 0.0032), inkMaterial)
    outer.position.z = 0.003
    port.add(outer)
    geometries.push(outer.geometry)

    const inner = new THREE.Mesh(ringGeometry(0.128, 0, Math.PI * 2, 0.003), inkMaterial)
    inner.position.z = 0.004
    port.add(inner)
    geometries.push(inner.geometry)

    // Four short radial panel seams around the dock.
    for (let i = 0; i < 4; i += 1) {
      const angle = (Math.PI * 2 * i) / 4 + Math.PI / 4
      const points = [
        new THREE.Vector3(Math.cos(angle) * 0.128, Math.sin(angle) * 0.128, 0.004),
        new THREE.Vector3(Math.cos(angle) * 0.205, Math.sin(angle) * 0.205, 0.004)
      ]
      const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal')
      const lineGeometry = new THREE.TubeGeometry(curve, 6, 0.0028, 4, false)
      const line = new THREE.Mesh(lineGeometry, inkMaterial)
      port.add(line)
      geometries.push(lineGeometry)
    }

    const cyanMaterial = new THREE.MeshBasicMaterial({
      color: CYAN,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    })
    materials.push(cyanMaterial)

    // Three iris arc segments that rotate open along the panel line.
    const iris = []
    for (let i = 0; i < 3; i += 1) {
      const start = (Math.PI * 2 * i) / 3 + 0.2
      const arc = new THREE.Mesh(ringGeometry(0.155, start, start + 1.35, 0.004), cyanMaterial)
      arc.position.z = 0.006
      port.add(arc)
      geometries.push(arc.geometry)
      iris.push({ mesh: arc, base: start })
    }

    // Radial iris blades: visible line motion when the dock opens.
    const blades = []
    for (let i = 0; i < 4; i += 1) {
      const angle = (Math.PI * 2 * i) / 4 + Math.PI / 4
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(Math.cos(angle) * 0.06, Math.sin(angle) * 0.06, 0.007),
        new THREE.Vector3(Math.cos(angle) * 0.175, Math.sin(angle) * 0.175, 0.007)
      ])
      const geometry = new THREE.TubeGeometry(curve, 10, 0.0045, 5, false)
      const blade = new THREE.Mesh(geometry, cyanMaterial)
      port.add(blade)
      geometries.push(geometry)
      blades.push({ mesh: blade, angle })
    }

    const aperture = new THREE.Mesh(
      ringGeometry(0.075, 0, Math.PI * 2, 0.004),
      cyanMaterial
    )
    aperture.position.z = 0.008
    port.add(aperture)
    geometries.push(aperture.geometry)

    const glow = new THREE.Mesh(
      new THREE.CircleGeometry(0.17, 32),
      new THREE.MeshBasicMaterial({
        color: CYAN,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    )
    glow.position.z = 0.002
    port.add(glow)
    geometries.push(glow.geometry)
    materials.push(glow.material)

    let blur = null
    if (sharedTexture) {
      blur = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: sharedTexture,
          color: 0x9ffcff,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      )
      blur.position.z = 0.01
      blur.scale.setScalar(0.55)
      port.add(blur)
      materials.push(blur.material)
    }

    bodyGroup.add(port)
    ports.push({
      group: port,
      iris,
      blades,
      aperture,
      cyan: cyanMaterial,
      glow: glow.material,
      glowMesh: glow,
      blur: blur?.material ?? null
    })
  }

  // Bottom hover interface: flush concentric seam rings, no protruding hatch.
  const hatch = new THREE.Group()
  hatch.name = 'bottom-seams'
  hatch.position.set(0, -0.998, 0)
  hatch.rotation.x = Math.PI / 2
  bodyGroup.add(hatch)

  const hatchRing = new THREE.Mesh(
    ringGeometry(0.42, 0, Math.PI * 2, 0.0036),
    inkMaterial
  )
  hatchRing.position.z = 0.003
  hatch.add(hatchRing)
  geometries.push(hatchRing.geometry)

  const hatchInner = new THREE.Mesh(
    ringGeometry(0.3, 0, Math.PI * 2, 0.003),
    inkMaterial
  )
  hatchInner.position.z = 0.004
  hatch.add(hatchInner)
  geometries.push(hatchInner.geometry)

  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI * 2 * i) / 6
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.cos(angle) * 0.3, Math.sin(angle) * 0.3, 0.004),
      new THREE.Vector3(Math.cos(angle) * 0.42, Math.sin(angle) * 0.42, 0.004)
    ])
    const lineGeometry = new THREE.TubeGeometry(curve, 6, 0.0028, 4, false)
    const line = new THREE.Mesh(lineGeometry, inkMaterial)
    hatch.add(line)
    geometries.push(lineGeometry)
  }

  const hatchCyanMaterial = new THREE.MeshBasicMaterial({
    color: CYAN,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  })
  materials.push(hatchCyanMaterial)

  const hatchIris = []
  for (let i = 0; i < 4; i += 1) {
    const start = (Math.PI * 2 * i) / 4 + 0.16
    const arc = new THREE.Mesh(
      ringGeometry(0.355, start, start + 1.05, 0.0045),
      hatchCyanMaterial
    )
    arc.position.z = 0.006
    hatch.add(arc)
    geometries.push(arc.geometry)
    hatchIris.push({ mesh: arc, base: start })
  }

  const hatchBlades = []
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI * 2 * i) / 6
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.cos(angle) * 0.1, Math.sin(angle) * 0.1, 0.007),
      new THREE.Vector3(Math.cos(angle) * 0.355, Math.sin(angle) * 0.355, 0.007)
    ])
    const geometry = new THREE.TubeGeometry(curve, 12, 0.005, 5, false)
    const blade = new THREE.Mesh(geometry, hatchCyanMaterial)
    hatch.add(blade)
    geometries.push(geometry)
    hatchBlades.push({ mesh: blade, angle })
  }

  const hatchAperture = new THREE.Mesh(
    ringGeometry(0.12, 0, Math.PI * 2, 0.0045),
    hatchCyanMaterial
  )
  hatchAperture.position.z = 0.008
  hatch.add(hatchAperture)
  geometries.push(hatchAperture.geometry)

  const hatchGlow = new THREE.Mesh(
    new THREE.CircleGeometry(0.28, 40),
    new THREE.MeshBasicMaterial({
      color: CYAN,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    })
  )
  hatchGlow.position.z = 0.002
  hatch.add(hatchGlow)
  geometries.push(hatchGlow.geometry)
  materials.push(hatchGlow.material)

  let hatchBlur = null
  if (sharedTexture) {
    hatchBlur = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: sharedTexture,
        color: 0x9ffcff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    )
    hatchBlur.position.z = 0.012
    hatchBlur.scale.setScalar(0.95)
    hatch.add(hatchBlur)
    materials.push(hatchBlur.material)
  }

  let portOpen = 0
  let hatchOpen = 0

  function update(targetPortOpen, targetHatchOpen, time, dt = 1 / 60) {
    const step = THREE.MathUtils.clamp(dt, 1 / 240, 1 / 20)
    portOpen = THREE.MathUtils.clamp(
      portOpen + (targetPortOpen - portOpen) * (1 - Math.exp(-7 * step)),
      0,
      1
    )
    hatchOpen = THREE.MathUtils.clamp(
      hatchOpen + (targetHatchOpen - hatchOpen) * (1 - Math.exp(-5.2 * step)),
      0,
      1
    )

    const ps = portOpen * portOpen * (3 - 2 * portOpen)
    const hs = hatchOpen * hatchOpen * (3 - 2 * hatchOpen)

    for (const port of ports) {
      port.cyan.opacity = ps * (0.55 + 0.2 * Math.sin(time * 3.2))
      port.glow.opacity = ps * (0.2 + 0.08 * Math.sin(time * 2.8))
      port.glowMesh.scale.setScalar(0.35 + 0.8 * ps)
      if (port.blur) port.blur.opacity = ps * (0.2 + 0.08 * Math.sin(time * 2.5))
      for (let i = 0; i < port.iris.length; i += 1) {
        port.iris[i].mesh.rotation.z = ps * 0.9 * (i % 2 === 0 ? 1 : -1)
      }
      for (let i = 0; i < port.blades.length; i += 1) {
        const blade = port.blades[i]
        const direction = i % 2 === 0 ? 1 : -1
        blade.mesh.rotation.z = ps * 0.8 * direction
        blade.mesh.position.x = Math.cos(blade.angle) * 0.025 * ps
        blade.mesh.position.y = Math.sin(blade.angle) * 0.025 * ps
      }
      port.aperture.scale.setScalar(0.3 + 1.1 * ps)
      port.aperture.material.opacity = ps * (0.5 + 0.2 * Math.sin(time * 3.4))
    }

    hatchCyanMaterial.opacity = hs * (0.6 + 0.2 * Math.sin(time * 3))
    hatchGlow.material.opacity = hs * (0.22 + 0.08 * Math.sin(time * 2.7))
    hatchGlow.scale.setScalar(0.3 + 0.8 * hs)
    hatchGlow.rotation.z = time * 0.15
    if (hatchBlur) {
      hatchBlur.material.opacity = hs * (0.22 + 0.08 * Math.sin(time * 2.4))
    }
    for (let i = 0; i < hatchIris.length; i += 1) {
      const iris = hatchIris[i]
      iris.mesh.rotation.z = iris.base + hs * 0.75 * (i % 2 === 0 ? 1 : -1)
    }
    for (let i = 0; i < hatchBlades.length; i += 1) {
      const blade = hatchBlades[i]
      const direction = i % 2 === 0 ? 1 : -1
      blade.mesh.rotation.z = hs * 0.7 * direction
      blade.mesh.position.x = Math.cos(blade.angle) * 0.04 * hs
      blade.mesh.position.y = Math.sin(blade.angle) * 0.04 * hs
    }
    hatchAperture.scale.setScalar(0.25 + 1.15 * hs)
  }

  function dispose() {
    bodyGroup.remove(...ports.map((port) => port.group))
    bodyGroup.remove(hatch)
    for (const geometry of new Set(geometries)) geometry.dispose()
    for (const material of new Set(materials)) material.dispose()
    ports.length = 0
    if (sharedTexture) sharedTexture.dispose()
  }

  return {
    update,
    dispose,
    get portOpen() {
      return portOpen
    },
    get hatchOpen() {
      return hatchOpen
    }
  }
}
