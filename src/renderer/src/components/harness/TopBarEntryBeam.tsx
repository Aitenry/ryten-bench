import React, { useEffect, useRef } from 'react'

/**
 * Star light that travels the exact outline of a running top-bar entry.
 *
 * Port of the ReactBits "Star Border" light (canvas, `reactbits.dev/animations/star-border`):
 * a bright head with a soft bloom and a fading trail, drawn on a 1px track at a constant
 * arc-length speed. Adapted for the 28px entry: smaller bloom, no stardust, no hover lap, and it
 * only runs while the entry has running work.
 *
 * The canvas sits behind the button content (`z-index: -1` inside the button's isolated stacking
 * context), so the light covers the border and the text stays untouched.
 */
const BLEED = 20
const DURATION = 4
const TRAIL_LENGTH = 0.3
const THICKNESS = 1
const RADIUS = 8
const GLOW = 0.6

interface Segment {
  length: number
  x: number
  y: number
  dx: number
  dy: number
  angle: number | null
}

interface Outline {
  r: number
  segments: Segment[]
  total: number
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

const wrap = (value: number, total: number): number => ((value % total) + total) % total

/** Rounded-rect outline as parametrised segments; distance 0 starts on the top edge. */
const outlineOf = (width: number, height: number, radius: number): Outline => {
  const r = clamp(radius, 0, Math.min(width / 2, height / 2))
  const arc = (Math.PI * r) / 2
  const across = Math.max(0, width - 2 * r)
  const down = Math.max(0, height - 2 * r)
  const segments: Segment[] = [
    { length: across, x: r, y: 0, dx: 1, dy: 0, angle: null },
    { length: arc, x: width - r, y: r, dx: 0, dy: 0, angle: -Math.PI / 2 },
    { length: down, x: width, y: r, dx: 0, dy: 1, angle: null },
    { length: arc, x: width - r, y: height - r, dx: 0, dy: 0, angle: 0 },
    { length: across, x: width - r, y: height, dx: -1, dy: 0, angle: null },
    { length: arc, x: r, y: height - r, dx: 0, dy: 0, angle: Math.PI / 2 },
    { length: down, x: 0, y: height - r, dx: 0, dy: -1, angle: null },
    { length: arc, x: r, y: r, dx: 0, dy: 0, angle: Math.PI }
  ]
  return { r, segments, total: Math.max(1, segments.reduce((sum, s) => sum + s.length, 0)) }
}

/** Point on the outline at an arc-length distance. */
const pointAt = (shape: Outline, distance: number): { x: number; y: number } => {
  let s = wrap(distance, shape.total)
  for (const segment of shape.segments) {
    if (segment.length > 0 && s <= segment.length) {
      if (segment.angle === null) {
        return { x: segment.x + segment.dx * s, y: segment.y + segment.dy * s }
      }
      const angle = segment.angle + s / shape.r
      return {
        x: segment.x + Math.cos(angle) * shape.r,
        y: segment.y + Math.sin(angle) * shape.r
      }
    }
    s -= segment.length
  }
  return { x: 0, y: 0 }
}

const TopBarEntryBeam: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    // The button is the host; `closest` also survives a future content wrapper around the canvas.
    const host = canvas?.closest<HTMLElement>('.harness-topbar-entry') ?? canvas?.parentElement
    const context = canvas?.getContext('2d')
    if (!canvas || !host || !context) return undefined

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined

    let width = 0
    let height = 0
    let dpr = 1
    let phase = 0
    let frame = 0
    let last = performance.now()
    let visible = true

    const measure = (): void => {
      const rect = host.getBoundingClientRect()
      width = rect.width
      height = rect.height
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.max(1, Math.round((width + BLEED * 2) * dpr))
      canvas.height = Math.max(1, Math.round((height + BLEED * 2) * dpr))
    }

    const paint = (): void => {
      const dark = document.documentElement.classList.contains('dark')
      const hue = dark ? [255, 255, 255] : [24, 24, 27]
      const rgba = (alpha: number): string =>
        `rgba(${hue[0]}, ${hue[1]}, ${hue[2]}, ${clamp(alpha, 0, 1).toFixed(3)})`

      context.setTransform(1, 0, 0, 1, 0, 0)
      context.clearRect(0, 0, canvas.width, canvas.height)
      if (width < 2 || height < 2) return

      // The canvas starts BLEED above the padding box, which is one border inside the box we trace.
      const offset = (BLEED - THICKNESS) * dpr
      context.setTransform(dpr, 0, 0, dpr, offset, offset)
      context.globalCompositeOperation = dark ? 'lighter' : 'source-over'
      context.lineCap = 'butt'

      const shape = outlineOf(
        Math.max(1, width - THICKNESS),
        Math.max(1, height - THICKNESS),
        RADIUS - THICKNESS / 2
      )
      const length = shape.total * TRAIL_LENGTH
      const steps = clamp(Math.ceil(length / 2), 2, 90)
      const glowAlpha = (fade: number): number => fade * (dark ? 0.2 : 0.1) * GLOW

      let previous = pointAt(shape, phase)
      for (let index = 1; index <= steps; index += 1) {
        const point = pointAt(shape, phase - length * (index / steps))
        const falloff = 1 - (index - 0.5) / steps
        const fade = falloff * falloff

        context.beginPath()
        context.lineWidth = 2 + 6 * GLOW
        context.strokeStyle = rgba(glowAlpha(fade))
        context.moveTo(previous.x, previous.y)
        context.lineTo(point.x, point.y)
        context.stroke()

        context.beginPath()
        context.lineWidth = THICKNESS
        context.strokeStyle = rgba(fade)
        context.moveTo(previous.x, previous.y)
        context.lineTo(point.x, point.y)
        context.stroke()

        previous = point
      }

      const head = pointAt(shape, phase)
      const reach = 10 + 12 * GLOW
      const strength = (dark ? 0.4 : 0.1) * GLOW
      const bloom = context.createRadialGradient(head.x, head.y, 0, head.x, head.y, reach)
      bloom.addColorStop(0, rgba(strength))
      bloom.addColorStop(0.2, rgba(strength * 0.4))
      bloom.addColorStop(0.5, rgba(strength * 0.1))
      bloom.addColorStop(1, rgba(0))
      context.fillStyle = bloom
      context.fillRect(head.x - reach, head.y - reach, reach * 2, reach * 2)
    }

    const tick = (now: number): void => {
      frame = 0
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000))
      last = now
      const total = outlineOf(Math.max(1, width - THICKNESS), Math.max(1, height - THICKNESS), RADIUS)
        .total
      phase = wrap(phase + (total / DURATION) * dt, total)
      paint()
      if (visible) frame = requestAnimationFrame(tick)
    }

    const start = (): void => {
      if (frame || !visible) return
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }

    const resize = new ResizeObserver(() => {
      measure()
      paint()
    })
    resize.observe(host)

    const intersection = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting)
      if (visible) start()
    })
    intersection.observe(host)

    const onVisibility = (): void => {
      visible = document.visibilityState === 'visible'
      if (visible) start()
    }
    document.addEventListener('visibilitychange', onVisibility)

    measure()
    paint()
    start()

    return () => {
      visible = false
      cancelAnimationFrame(frame)
      resize.disconnect()
      intersection.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  return <canvas ref={canvasRef} className="harness-topbar-beam" aria-hidden="true" />
}

export default TopBarEntryBeam
