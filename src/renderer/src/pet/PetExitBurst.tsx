import { useLayoutEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import { PET_EXIT_ANIMATION_MS } from '@shared/pet'

/**
 * Quit dissolve for the desktop pet.
 *
 * When the app starts quitting, the last rendered pet frame is sampled pixel by pixel; every
 * sufficiently visible pixel becomes an additive light particle. The particles first drift apart
 * ("shatter"), then spiral into the centre and collapse into a small point of light before the
 * window closes.
 *
 * Why a snapshot instead of the live 3D scene: the pet model can be any imported Three.js package,
 * but the module always renders into a normal WebGL canvas. Sampling
 * that canvas keeps the effect identical for every model and includes the current expression.
 *
 * The effect is purely presentational. The quit lifecycle owns the timing: it waits at most the
 * remaining `PET_EXIT_ANIMATION_MS` budget after the bounded teardown, so this component must
 * finish (or be cut off) without blocking anything.
 */

interface Particle {
  /** Original canvas-space position. */
  x: number
  y: number
  r: number
  g: number
  b: number
  /** Glow radius in canvas pixels. */
  size: number
  /** Small outward impulse applied before convergence. */
  burstX: number
  burstY: number
  /** Tangential rotation (radians) applied while spiralling into the centre. */
  spin: number
  /** Per-particle start delay of the convergence, in normalised timeline units. */
  delay: number
  phase: number
  /** Source alpha / brightness weight. */
  alpha: number
}

interface BurstProps {
  active: boolean
}

const MAX_PARTICLES = 2_600
const SAMPLE_TARGET = 3_600
const ALPHA_THRESHOLD = 24
const TRAIL_FADE = 0.24
const SPRITE_SIZE = 32
const BURST_PHASE = 0.2

function clamp01(value: number): number {
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3
}

/** Converge with a smooth pull-in so the cloud actually reaches the point before it fades. */
function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2
}

/** Cache additive glow sprites: one 32px sprite per coarse RGB bucket is enough for a 600ms flash. */
const spriteCache = new Map<string, HTMLCanvasElement>()

function glowSprite(particle: Particle): HTMLCanvasElement {
  const key = `${particle.r >> 6},${particle.g >> 6},${particle.b >> 6}`
  const cached = spriteCache.get(key)
  if (cached) return cached

  const canvas = document.createElement('canvas')
  canvas.width = SPRITE_SIZE
  canvas.height = SPRITE_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas

  const half = SPRITE_SIZE / 2
  const r = Math.min(255, particle.r + 36)
  const g = Math.min(255, particle.g + 28)
  const b = Math.min(255, particle.b + 20)
  const gradient = ctx.createRadialGradient(half, half, 0, half, half, half)
  gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 1)`)
  gradient.addColorStop(0.24, `rgba(${r}, ${g}, ${b}, 0.62)`)
  gradient.addColorStop(0.56, `rgba(${r}, ${g}, ${b}, 0.18)`)
  gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE)
  spriteCache.set(key, canvas)
  return canvas
}

/** Sample the rendered pet canvas into particles. Returns null when the pixels cannot be read. */
function samplePetCanvas(
  source: HTMLCanvasElement
): { particles: Particle[]; width: number; height: number } | null {
  const width = source.width
  const height = source.height
  if (width <= 0 || height <= 0) return null

  const sampler = document.createElement('canvas')
  sampler.width = width
  sampler.height = height
  const ctx = sampler.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  let image: ImageData
  try {
    ctx.drawImage(source, 0, 0)
    image = ctx.getImageData(0, 0, width, height)
  } catch {
    // Tainted or already-lost drawing buffer: fall back to a synthetic cloud.
    return null
  }

  const step = Math.max(2, Math.round(Math.sqrt((width * height) / SAMPLE_TARGET)))
  const pixels = image.data
  const particles: Particle[] = []

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const index = (y * width + x) * 4
      const sourceAlpha = pixels[index + 3]
      if (sourceAlpha < ALPHA_THRESHOLD) continue

      const r = pixels[index]
      const g = pixels[index + 1]
      const b = pixels[index + 2]
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
      // Dark parts (the visor) must still become sparks: lift them toward the pet's cyan accent
      // instead of dropping pixels, while bright colours keep their hue.
      const lift = clamp01((90 - luma) / 90)
      const sparkR = Math.round(r + (64 - r) * lift)
      const sparkG = Math.round(g + (196 - g) * lift)
      const sparkB = Math.round(b + (235 - b) * lift)
      // Pull the whole cloud toward the pet's cyan light so it reads as one glow instead of snow.
      const red = Math.round(sparkR + (96 - sparkR) * 0.4)
      const green = Math.round(sparkG + (226 - sparkG) * 0.4)
      const blue = Math.round(sparkB + (255 - sparkB) * 0.4)

      const angle = Math.random() * Math.PI * 2
      const burst = 2 + Math.random() * step * 1.2
      particles.push({
        x: x + (Math.random() - 0.5) * step,
        y: y + (Math.random() - 0.5) * step,
        r: red,
        g: green,
        b: blue,
        size: Math.max(0.8, step * 0.38) * (0.6 + Math.random() * 0.6),
        burstX: Math.cos(angle) * burst,
        burstY: Math.sin(angle) * burst - step * 0.25,
        spin: 1 + Math.random() * 1.5,
        delay: Math.random() * 0.1,
        phase: Math.random() * Math.PI * 2,
        alpha: (sourceAlpha / 255) * (0.22 + 0.5 * Math.min(1, luma / 220))
      })
    }
  }

  if (particles.length > MAX_PARTICLES) {
    const ratio = MAX_PARTICLES / particles.length
    return { particles: particles.filter(() => Math.random() < ratio), width, height }
  }
  return { particles, width, height }
}

/** Synthetic fallback when the canvas could not be read (e.g. a lost WebGL buffer). */
function fallbackParticles(width: number, height: number): Particle[] {
  const particles: Particle[] = []
  const cx = width / 2
  const cy = height / 2
  const radius = Math.min(width, height) * 0.2
  const unit = Math.min(width, height) / 300

  for (let i = 0; i < 1_800; i += 1) {
    const angle = Math.random() * Math.PI * 2
    const distance = Math.sqrt(Math.random()) * radius
    const cyan = Math.random() < 0.38
    const r = cyan ? 72 : 232
    const g = cyan ? 222 : 248
    const b = 255
    const burstAngle = Math.random() * Math.PI * 2
    const burst = (6 + Math.random() * 14) * unit
    particles.push({
      x: cx + Math.cos(angle) * distance,
      y: cy + Math.sin(angle) * distance * 0.92,
      r,
      g,
      b,
      size: (1.1 + Math.random() * 1.7) * unit,
      burstX: Math.cos(burstAngle) * burst,
      burstY: Math.sin(burstAngle) * burst,
      spin: 1 + Math.random() * 1.5,
      delay: Math.random() * 0.1,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.55 + Math.random() * 0.45
    })
  }
  return particles
}

/**
 * Convergence point: the window centre.
 *
 * The pet is centred in its window, and the window centre stays stable even when an action prop
 * (for example the big heart) is offset to one side.
 */
function particleCenter(width: number, height: number): { x: number; y: number } {
  return { x: width / 2, y: height / 2 }
}

export const PetExitBurst = ({ active }: BurstProps): ReactElement | null => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useLayoutEffect(() => {
    if (!active) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const source = document.querySelector<HTMLCanvasElement>('.pet-3d canvas')
    const sampled = source ? samplePetCanvas(source) : null
    const width =
      sampled?.width ||
      source?.width ||
      Math.max(1, Math.round(window.innerWidth * window.devicePixelRatio))
    const height =
      sampled?.height ||
      source?.height ||
      Math.max(1, Math.round(window.innerHeight * window.devicePixelRatio))
    canvas.width = width
    canvas.height = height

    if (source && source.width > 0 && source.height > 0) {
      try {
        // Keep the original frame under the particles for the first few frames: it reads as the
        // pet breaking apart instead of popping into a particle cloud.
        ctx.globalCompositeOperation = 'source-over'
        ctx.globalAlpha = 0.8
        ctx.drawImage(source, 0, 0, width, height)
        ctx.globalAlpha = 1
      } catch {
        // The particle-only fallback still works.
      }
    }

    const particles = sampled?.particles.length
      ? sampled.particles
      : fallbackParticles(width, height)
    const center = particleCenter(width, height)
    const startedAt = performance.now()
    let frame = 0
    let stopped = false

    const render = (now: number): void => {
      if (stopped) return
      const elapsed = Math.min(PET_EXIT_ANIMATION_MS, now - startedAt)
      const t = elapsed / PET_EXIT_ANIMATION_MS

      // Motion trails: fade the previous frame, then add the current particles back on top.
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'destination-out'
      ctx.fillStyle = `rgba(0, 0, 0, ${TRAIL_FADE})`
      ctx.fillRect(0, 0, width, height)
      ctx.globalCompositeOperation = 'lighter'

      const burstEase = easeOutCubic(clamp01(t / BURST_PHASE))
      const fade = t > 0.72 ? clamp01(1 - (t - 0.72) / 0.24) : 1

      for (const particle of particles) {
        const localStart = BURST_PHASE + particle.delay
        const converge =
          t <= localStart ? 0 : easeInOutCubic(clamp01((t - localStart) / (1 - localStart)))
        const originX = particle.x + particle.burstX * burstEase * (1 - converge)
        const originY = particle.y + particle.burstY * burstEase * (1 - converge)
        const dx = originX - center.x
        const dy = originY - center.y
        const radius = Math.hypot(dx, dy)
        const baseAngle = Math.atan2(dy, dx)
        // Vortex: every spark rotates the same way while the radius collapses, so the cloud
        // visibly spirals into the centre instead of moving on straight lines.
        const angle = baseAngle + particle.spin * converge ** 1.5
        const remaining = 1 - converge
        const x = center.x + Math.cos(angle) * radius * remaining
        const y = center.y + Math.sin(angle) * radius * remaining

        const twinkle = 0.72 + 0.28 * Math.sin(now * 0.018 + particle.phase)
        const alpha = particle.alpha * fade * twinkle
        if (alpha <= 0.01) continue

        const size = particle.size * (1 - 0.45 * converge) * (0.8 + 0.4 * twinkle)
        if (size <= 0.05) continue
        ctx.globalAlpha = Math.min(1, alpha)
        ctx.drawImage(glowSprite(particle), x - size * 0.8, y - size * 0.8, size * 1.6, size * 1.6)
      }

      // The cloud ends on a pinprick of light: a tiny core with a short four-point flare. A large
      // glow orb here reads as a blob and covers the convergence, so keep it small.
      const spark = clamp01((t - 0.84) / 0.16)
      if (spark > 0) {
        const strength = Math.sin(Math.PI * spark)
        const unit = Math.min(width, height)
        const glowRadius = 1 + unit * 0.008 * strength
        const gradient = ctx.createRadialGradient(
          center.x,
          center.y,
          0,
          center.x,
          center.y,
          glowRadius
        )
        gradient.addColorStop(0, `rgba(255, 255, 255, ${0.95 * strength})`)
        gradient.addColorStop(0.4, `rgba(170, 245, 255, ${0.45 * strength})`)
        gradient.addColorStop(1, 'rgba(80, 210, 255, 0)')
        ctx.globalAlpha = 1
        ctx.fillStyle = gradient
        ctx.beginPath()
        ctx.arc(center.x, center.y, glowRadius, 0, Math.PI * 2)
        ctx.fill()

        const flare = 2 + unit * 0.01 * strength
        ctx.strokeStyle = `rgba(190, 250, 255, ${0.38 * strength})`
        ctx.lineWidth = Math.max(1, unit * 0.0025)
        ctx.beginPath()
        ctx.moveTo(center.x - flare, center.y)
        ctx.lineTo(center.x + flare, center.y)
        ctx.moveTo(center.x, center.y - flare)
        ctx.lineTo(center.x, center.y + flare)
        ctx.stroke()
      }

      if (t < 1) {
        frame = window.requestAnimationFrame(render)
      } else {
        ctx.globalAlpha = 1
        ctx.globalCompositeOperation = 'source-over'
        ctx.clearRect(0, 0, width, height)
      }
    }

    // Draw synchronously so the hidden pet is replaced by particles before the next paint.
    render(startedAt)

    return () => {
      stopped = true
      window.cancelAnimationFrame(frame)
    }
  }, [active])

  if (!active) return null
  return <canvas ref={canvasRef} className="pet-exit-burst" aria-hidden="true" />
}
