import { useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import type { PetAction, PetExpression, PetHitRegion } from '@shared/pet'
import { createPetModelAdapter, type PetModelAdapter } from './models'
import { nextExpressionSync } from './expression-sync'

/** Fraction of the sampled canvas pixels that must be opaque for a frame to count as "drawn". */
const HIT_SAMPLE_SIZE = 64
const HIT_ALPHA_THRESHOLD = 16
const HIT_MIN_PIXELS = 8
/** Extra pixels around the measured silhouette so the edges stay easy to grab. */
const HIT_PADDING_PX = 6

/**
 * Expression reconciliation.
 *
 * Model actions are allowed to change the face while they play and restore "the expression that was
 * active when the action started" when they finish (the package contract). That captured value can
 * be older than the host's current one: an idle action that started during the 2.4 s completion
 * `sparkle` restores `sparkle` *after* the host has already gone back to `neutral`, so the face
 * stays sparkly until the next expression change (user report 2026-12-07: "sparkle appears once and
 * never ends until I click the pet"). Re-assert the host's expression once the adapter has
 * disagreed for a while and no host action is running; the short tolerance lets a live action's
 * beats finish without fighting them.
 */
const EXPRESSION_RECONCILE_MS = 400
const EXPRESSION_MISMATCH_TOLERANCE_MS = 800

/**
 * Measure the visible model silhouette into a clickable rectangle (window-local CSS px).
 *
 * Imported models have arbitrary shapes, so the main process cannot use a fixed outline: the pet
 * window is click-through outside this rectangle and the cursor poll lives on it. Models that keep
 * their drawing buffer (the exit animation samples the last frame, so packages do) can be measured
 * with `drawImage`; a blank/unavailable frame returns null, which makes the whole window
 * interactive instead of leaving the pet unclickable.
 */
function measureHitRegion(host: HTMLDivElement): PetHitRegion | null {
  const canvas = host.querySelector('canvas')
  if (!canvas || host.clientWidth <= 0 || host.clientHeight <= 0) return null
  const sample = document.createElement('canvas')
  sample.width = HIT_SAMPLE_SIZE
  sample.height = HIT_SAMPLE_SIZE
  const ctx = sample.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.clearRect(0, 0, HIT_SAMPLE_SIZE, HIT_SAMPLE_SIZE)
  try {
    ctx.drawImage(canvas, 0, 0, HIT_SAMPLE_SIZE, HIT_SAMPLE_SIZE)
  } catch {
    return null
  }
  let pixels: Uint8ClampedArray
  try {
    pixels = ctx.getImageData(0, 0, HIT_SAMPLE_SIZE, HIT_SAMPLE_SIZE).data
  } catch {
    return null
  }
  let minX = HIT_SAMPLE_SIZE
  let minY = HIT_SAMPLE_SIZE
  let maxX = -1
  let maxY = -1
  let count = 0
  for (let y = 0; y < HIT_SAMPLE_SIZE; y += 1) {
    for (let x = 0; x < HIT_SAMPLE_SIZE; x += 1) {
      if (pixels[(y * HIT_SAMPLE_SIZE + x) * 4 + 3] <= HIT_ALPHA_THRESHOLD) continue
      count += 1
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (count < HIT_MIN_PIXELS) return null
  const scaleX = host.clientWidth / HIT_SAMPLE_SIZE
  const scaleY = host.clientHeight / HIT_SAMPLE_SIZE
  const x = Math.max(0, minX * scaleX - HIT_PADDING_PX)
  const y = Math.max(0, minY * scaleY - HIT_PADDING_PX)
  return {
    x,
    y,
    width: Math.min(
      host.clientWidth - x,
      (maxX - minX + 1) * scaleX + HIT_PADDING_PX * 2
    ),
    height: Math.min(
      host.clientHeight - y,
      (maxY - minY + 1) * scaleY + HIT_PADDING_PX * 2
    )
  }
}

/** Send the current silhouette (or null = whole window) to the cursor poll in the main process. */
function publishHitRegion(host: HTMLDivElement | null): void {
  if (!host) return
  window.api.pet.setHitRegion(measureHitRegion(host))
}

interface Pet3DProps {
  expression: PetExpression
  action: PetAction | null
  sleeping: boolean
  scale: number
}

interface LatestState {
  expression: PetExpression
  action: PetAction | null
  sleeping: boolean
  scale: number
}

/**
 * React host for the transparent desktop-pet scene.
 *
 * The active model is an imported package selected in the main process. It is a self-contained
 * Three.js ES module loaded at runtime; mood/actions/sleep remain owned by the React pet state
 * machine and are replayed onto the adapter once ready.
 */
const Pet3D = ({ expression, action, sleeping, scale }: Pet3DProps): ReactElement => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const adapterRef = useRef<PetModelAdapter | null>(null)
  const latestRef = useRef<LatestState>({ expression, action, sleeping, scale })
  /** When the adapter's expression was first seen disagreeing with the host's (0 = in sync). */
  const mismatchSinceRef = useRef(0)

  latestRef.current = { expression, action, sleeping, scale }

  // Keep the model's face in sync with the host state (see expression-sync.ts): a finished action
  // restores the expression it captured on start, which may already be stale.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const adapter = adapterRef.current
      if (!adapter) return
      const host = latestRef.current
      const current = typeof adapter.expression === 'string' ? adapter.expression : null
      const next = nextExpressionSync(
        host.expression,
        current,
        host.action !== null,
        mismatchSinceRef.current,
        Date.now(),
        EXPRESSION_MISMATCH_TOLERANCE_MS
      )
      mismatchSinceRef.current = next.mismatchSince
      if (next.reassert) adapter.setExpression(host.expression)
    }, EXPRESSION_RECONCILE_MS)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const host = container
    let cancelled = false
    let disposed = false

    function install(adapter: PetModelAdapter): void {
      if (cancelled || disposed) {
        adapter.dispose()
        return
      }
      adapterRef.current = adapter
      adapter.setScale(latestRef.current.scale)
      adapter.setExpression(latestRef.current.expression)
      if (latestRef.current.sleeping) adapter.setSleeping(true)
      if (latestRef.current.action) adapter.playAction(latestRef.current.action)
      ;(window as unknown as { __pet3dScene?: PetModelAdapter }).__pet3dScene = adapter
      // Measure after the first frame so the silhouette exists; until then the main process treats
      // the whole window as interactive.
      window.requestAnimationFrame(() => {
        if (!cancelled && !disposed) publishHitRegion(host)
      })
    }

    async function mount(): Promise<void> {
      try {
        const loaded = await window.api.pet.loadModel()
        if (cancelled) return
        if (!loaded) throw new Error('No desktop-pet model package is available')
        install(await createPetModelAdapter(host, loaded, latestRef.current.scale))
      } catch (error) {
        if (cancelled) return
        console.warn('[Pet3D] Failed to load the active model package:', error)
        host.replaceChildren()
      }
    }

    void mount()

    // The window can be resized (scale change) or re-laid-out: keep the clickable region in sync.
    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(() => {
        if (!cancelled && !disposed) publishHitRegion(host)
      })
    })
    observer.observe(host)

    return () => {
      cancelled = true
      disposed = true
      observer.disconnect()
      window.api.pet.setHitRegion(null)
      adapterRef.current?.dispose()
      adapterRef.current = null
      delete (window as unknown as { __pet3dScene?: PetModelAdapter }).__pet3dScene
    }
  }, [])

  useEffect(() => {
    adapterRef.current?.setExpression(expression)
  }, [expression])

  useEffect(() => {
    if (action) adapterRef.current?.playAction(action)
  }, [action])

  useEffect(() => {
    adapterRef.current?.setSleeping(sleeping)
  }, [sleeping])

  useEffect(() => {
    adapterRef.current?.setScale(scale)
    // Scale changes resize the window (and the model): re-measure once the frame is drawn. The
    // ResizeObserver above covers the window resize; this covers adapters that only rescale.
    const host = containerRef.current
    if (!host) return
    const frame = window.requestAnimationFrame(() => publishHitRegion(host))
    return () => window.cancelAnimationFrame(frame)
  }, [scale])

  return <div className="pet-3d" ref={containerRef} aria-hidden="true" />
}

export default Pet3D
