/**
 * Desktop-pet model packages.
 *
 * Every model is a user-imported package: a self-contained ES module that exports
 * `createModel(container)`. The module source arrives over IPC, is imported
 * from a blob URL, and must return an object implementing `PetModelAdapter`.
 *
 * Security note: model packages execute JavaScript in the pet renderer. Only import packages from
 * sources you trust; the import dialog warns about this.
 */
import type { PetModelLoadResult } from '@shared/pet'
import type { PetModelAdapter } from './types'

export type { PetModelAdapter, PetModelContext, PetModelFactory } from './types'

type ModelFactory = (container: HTMLDivElement) => PetModelAdapter | Promise<PetModelAdapter>

interface ModelModule {
  createModel?: ModelFactory
  default?: ModelFactory
}

function isAdapter(value: unknown): value is PetModelAdapter {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<PetModelAdapter>
  return (
    typeof candidate.setExpression === 'function' &&
    typeof candidate.playAction === 'function' &&
    typeof candidate.setSleeping === 'function' &&
    typeof candidate.setScale === 'function' &&
    typeof candidate.resize === 'function' &&
    typeof candidate.dispose === 'function'
  )
}

export async function createPetModelAdapter(
  container: HTMLDivElement,
  loadResult: PetModelLoadResult,
  scale: number
): Promise<PetModelAdapter> {
  const url = URL.createObjectURL(new Blob([loadResult.code], { type: 'text/javascript' }))
  try {
    const module = (await import(/* @vite-ignore */ url)) as ModelModule
    const factory = module.createModel ?? module.default
    if (typeof factory !== 'function') {
      throw new Error('The model package does not export createModel(container)')
    }
    const adapter = await factory(container)
    if (!isAdapter(adapter)) {
      throw new Error('The model package did not return a valid PetModelAdapter')
    }
    adapter.setScale(scale)
    return adapter
  } finally {
    URL.revokeObjectURL(url)
  }
}
