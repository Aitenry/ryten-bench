import * as THREE from 'three'
import { createBody } from './body.js'
import { createIntegratedThrusters } from './integratedThrusters.js'
import { createActions } from './actions.js'
import { createSleepZzz } from './sleepEffects.js'
import { createBodyMechanisms } from './bodyMech.js'

/**
 * Transparent Three.js scene used by the desktop-pet window.
 *
 * The scene is intentionally minimal: no background, ground, orbit controls or
 * HTML UI. The pet is rendered small inside the 360 x 360 transparent window and
 * the host React app keeps owning drag, clicks and the mood state machine.
 */

const DEFAULT_PET_SCALE = 0.43
const MIN_PET_SCALE = 0.3
const MAX_PET_SCALE = 1
const SLEEP_TRANSITION = 1.05

/**
 * Render budget.
 *
 * The pet is a 150 px desktop ornament: 30 fps is visually identical at this size and cuts the
 * per-frame work of a 60/120/144/240 Hz display. Sleep only animates the Zzz sprites and a settled
 * pose, so it can drop further.
 */
const FRAME_INTERVAL_MS = 1000 / 30
const SLEEP_FRAME_INTERVAL_MS = 1000 / 10

export function createPet3DScene(container) {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50)
  camera.position.set(0, 0.12, 5.0)
  camera.lookAt(0, 0.02, 0)

  const renderer = new THREE.WebGLRenderer({
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
    // The quit dissolve samples the last rendered frame into light particles.
    preserveDrawingBuffer: true
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.setClearColor(0x000000, 0)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.06
  renderer.shadowMap.enabled = false
  renderer.domElement.style.display = 'block'
  renderer.domElement.style.width = '100%'
  renderer.domElement.style.height = '100%'
  renderer.domElement.style.pointerEvents = 'none'
  container.appendChild(renderer.domElement)

  const sceneRoot = new THREE.Group()
  sceneRoot.name = 'pet-3d-scale'
  sceneRoot.scale.setScalar(DEFAULT_PET_SCALE)
  scene.add(sceneRoot)

  const petRoot = new THREE.Group()
  petRoot.name = 'pet-3d-root'
  sceneRoot.add(petRoot)

  const body = createBody()
  petRoot.add(body.group)

  const thrusters = createIntegratedThrusters('shell')
  petRoot.add(thrusters.group)

  const bodyMech = createBodyMechanisms(body.group)
  bodyMech.update(0, 0, 0, 10)

  const sleepZzz = createSleepZzz()
  petRoot.add(sleepZzz.group)

  let currentExpression = 'neutral'
  const actions = createActions({
    root: petRoot,
    body,
    thrusters,
    onExpression: (name) => {
      currentExpression = name
      body.setExpression(name)
    },
    getExpression: () => currentExpression
  })

  // No ground and no shadows: the transparent pet floats over the desktop.
  const hemisphere = new THREE.HemisphereLight(0xd8f6ff, 0x0a1822, 1.0)
  scene.add(hemisphere)
  scene.add(new THREE.AmbientLight(0x8fb6c8, 0.32))
  const key = new THREE.DirectionalLight(0xffffff, 2.0)
  key.position.set(3.5, 4.5, 5.5)
  scene.add(key)
  const rim = new THREE.DirectionalLight(0x59e7ff, 1.35)
  rim.position.set(-4, 2.5, -3.5)
  scene.add(rim)
  const fill = new THREE.DirectionalLight(0xaedbff, 0.55)
  fill.position.set(-2, -1, 4)
  scene.add(fill)

  const clock = new THREE.Clock()
  const motionVelocity = new THREE.Vector3()
  const previousPosition = new THREE.Vector3()
  const driveDirection = new THREE.Vector3()
  const idleTarget = new THREE.Vector3()
  const idleVelocity = new THREE.Vector3()
  const idleDelta = new THREE.Vector3()
  const zeroAngularVelocity = new THREE.Vector3()

  let sleeping = false
  let sleepMode = 'awake'
  let sleepTimer = 0
  let deploy = 1
  let motionReady = false
  let disposed = false

  function setExpression(name) {
    if (disposed || typeof name !== 'string') return
    currentExpression = name
    body.setExpression(name)
  }

  function playAction(name) {
    if (disposed) return
    actions.play(name)
  }

  function setSleeping(value) {
    if (disposed) return
    const next = Boolean(value)
    if (next === sleeping) return
    sleeping = next
    if (next && sleepMode === 'awake') {
      sleepMode = 'falling'
      sleepTimer = 0
    } else if (!next && (sleepMode === 'falling' || sleepMode === 'sleeping')) {
      sleepMode = 'waking'
      sleepTimer = 0
    }
  }

  function updateSleep(dt, time) {
    if (sleepMode === 'falling') {
      sleepTimer += dt
      if (sleepTimer >= SLEEP_TRANSITION) {
        sleepMode = 'sleeping'
        sleepTimer = 0
      }
    } else if (sleepMode === 'waking') {
      sleepTimer += dt
      if (sleepTimer >= SLEEP_TRANSITION) {
        sleepMode = 'awake'
        sleepTimer = 0
      }
    }

    const sleepingNow = sleepMode === 'falling' || sleepMode === 'sleeping'
    const targetDeploy = sleepingNow ? 0 : 1
    deploy += (targetDeploy - deploy) * (1 - Math.exp(-3.4 * dt))

    const retracting = sleepMode === 'falling'
    const extending = sleepMode === 'waking'
    const portOpen =
      (retracting && deploy > 0.015) || (extending && deploy < 0.985) ? 1 : 0

    thrusters.setDeploy?.(deploy)
    bodyMech.update(portOpen, 0, time, dt)
    sleepZzz.update(sleepMode === 'sleeping' ? 1 : 0, time)
  }

  function updateIdle(dt, time) {
    if (actions.current) {
      idleVelocity.multiplyScalar(Math.exp(-6 * dt))
      return
    }

    if (sleepMode !== 'awake') {
      const calm = 1 - Math.exp(-3.2 * dt)
      petRoot.position.x += (0 - petRoot.position.x) * calm
      petRoot.position.y += (0.04 - petRoot.position.y) * calm
      petRoot.position.z += (0 - petRoot.position.z) * calm
      petRoot.rotation.x += (0 - petRoot.rotation.x) * calm
      petRoot.rotation.y += (0 - petRoot.rotation.y) * calm
      petRoot.rotation.z += (0 - petRoot.rotation.z) * calm
      return
    }

    // Small hover so the desktop pet stays inside its window.
    idleTarget.set(
      Math.sin(time * 0.7) * 0.09,
      0.03 + Math.sin(time * 0.95) * 0.035,
      Math.sin(time * 0.55) * 0.06
    )
    idleVelocity.lerp(
      idleDelta.copy(idleTarget).sub(petRoot.position).multiplyScalar(1.8),
      1 - Math.exp(-2.8 * dt)
    )
    petRoot.position.addScaledVector(idleVelocity, dt)
    const smooth = 1 - Math.exp(-3.2 * dt)
    petRoot.rotation.y += (Math.sin(time * 0.35) * 0.035 - petRoot.rotation.y) * smooth
    petRoot.rotation.z += (Math.sin(time * 0.5) * 0.025 - petRoot.rotation.z) * smooth
    petRoot.rotation.x += (Math.sin(time * 0.42 + 1.2) * 0.018 - petRoot.rotation.x) * smooth
  }

  function updateThrusterMotion(dt) {
    if (!motionReady) {
      previousPosition.copy(petRoot.position)
      motionReady = true
      return
    }
    const step = Math.max(dt, 1e-4)
    motionVelocity.copy(petRoot.position).sub(previousPosition).divideScalar(step)
    previousPosition.copy(petRoot.position)
    const speed = motionVelocity.length()
    if (speed > 0.002) {
      driveDirection.copy(motionVelocity).normalize()
    } else {
      driveDirection.set(0, 0, 0)
    }
    thrusters.setMotion?.({
      velocity: motionVelocity,
      angularVelocity: zeroAngularVelocity,
      dt
    })
    thrusters.setDrive?.({
      direction: driveDirection,
      throttle: THREE.MathUtils.clamp(speed / 0.9, 0, 1)
    })
  }

  function setScale(value) {
    if (disposed) return
    const numeric = Number.isFinite(value) ? value : DEFAULT_PET_SCALE
    sceneRoot.scale.setScalar(Math.min(MAX_PET_SCALE, Math.max(MIN_PET_SCALE, numeric)))
  }

  function resize() {
    const width = Math.max(1, container.clientWidth)
    const height = Math.max(1, container.clientHeight)
    const aspect = width / height
    camera.aspect = aspect
    camera.fov = aspect < 0.9 ? 34 : 30
    camera.updateProjectionMatrix()
    renderer.setSize(width, height, false)
  }

  const resizeObserver =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
  resizeObserver?.observe(container)
  window.addEventListener('resize', resize)
  resize()

  let frame = 0
  let lastRenderAt = -Infinity
  let firstFrameRendered = false
  /**
   * `paintWhenInitiallyHidden` paints while `show` is still false. If the page reports hidden at
   * that point, do not treat it as "the user hid the pet": wait until it has been visible once.
   */
  let seenVisible = !document.hidden

  /**
   * A hidden window must not keep rendering.
   *
   * The host paints with `paintWhenInitiallyHidden` and waits for `ready-to-show`, so the first
   * frame has to run even while the window is still hidden. Pause only after that frame exists.
   */
  function shouldPause() {
    return firstFrameRendered && seenVisible && document.hidden
  }

  function frameInterval() {
    return sleepMode === 'sleeping' ? SLEEP_FRAME_INTERVAL_MS : FRAME_INTERVAL_MS
  }

  function render(now) {
    if (disposed) return
    frame = 0
    if (shouldPause()) return

    // Keep the rAF cadence for vsync alignment but only draw when the frame budget allows it.
    if (now - lastRenderAt < frameInterval() - 0.5) {
      frame = requestAnimationFrame(render)
      return
    }

    const dt = Math.min(clock.getDelta(), 0.05)
    const time = clock.elapsedTime

    thrusters.update?.(time)
    actions.update(dt)
    updateIdle(dt, time)
    updateThrusterMotion(dt)
    updateSleep(dt, time)
    body.update?.(dt, time)
    renderer.render(scene, camera)
    lastRenderAt = now
    firstFrameRendered = true
    frame = requestAnimationFrame(render)
  }

  function start() {
    if (disposed || frame !== 0) return
    // Drop the paused interval so the first frame after resume does not jump.
    clock.getDelta()
    lastRenderAt = -Infinity
    frame = requestAnimationFrame(render)
  }

  function stop() {
    if (frame === 0) return
    cancelAnimationFrame(frame)
    frame = 0
  }

  function onVisibilityChange() {
    if (document.hidden) {
      if (seenVisible) stop()
      return
    }
    seenVisible = true
    // A throttled window can resume with a pending frame: reset the budget so it draws immediately.
    clock.getDelta()
    lastRenderAt = -Infinity
    start()
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  start()

  function dispose() {
    if (disposed) return
    disposed = true
    stop()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    renderer.setAnimationLoop(null)
    resizeObserver?.disconnect()
    window.removeEventListener('resize', resize)
    thrusters.dispose?.()
    actions.dispose?.()
    body.dispose?.()
    bodyMech.dispose?.()
    sleepZzz.dispose?.()
    renderer.dispose()
    if (renderer.domElement.parentElement === container) {
      container.removeChild(renderer.domElement)
    }
    scene.clear()
  }

  return {
    setExpression,
    playAction,
    setSleeping,
    setScale,
    resize,
    dispose,
    get expression() {
      return currentExpression
    },
    get sleepMode() {
      return sleepMode
    }
  }
}

