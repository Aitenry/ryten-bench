import { useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import type { PetAction, PetExpression } from '@shared/pet'
import { createPetModelAdapter, type PetModelAdapter } from './models'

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

  latestRef.current = { expression, action, sleeping, scale }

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

    return () => {
      cancelled = true
      disposed = true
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
  }, [scale])

  return <div className="pet-3d" ref={containerRef} aria-hidden="true" />
}

export default Pet3D
