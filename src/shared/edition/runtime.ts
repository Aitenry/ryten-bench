/**
 * Build-time edition flags.
 *
 * `__RBT_EDITION__` is injected by `electron.vite.config.ts` from `rytenbench.config.json` for the
 * main, preload and renderer bundles. Comparing against a literal in a conditional lets the bundler
 * drop the unused edition's modules entirely, which is what makes the pristine installer free of
 * Lattice code instead of merely hiding it at runtime.
 */
import type { EditionName } from './types'

declare const __RBT_EDITION__: EditionName | undefined
declare const __RBT_CLOUD_BASE_URL__: string | null | undefined

/** Edition this bundle was compiled for. Falls back to `connected` outside a Vite build (tests). */
export function getBuildEdition(): EditionName {
  return typeof __RBT_EDITION__ === 'string' ? __RBT_EDITION__ : 'connected'
}

/**
 * Default account endpoint baked into this build from `rytenbench.config.json` (`cloud.baseUrl`).
 * `null` when unset or when running outside a Vite build.
 */
export function getBuildCloudBaseUrl(): string | null {
  return typeof __RBT_CLOUD_BASE_URL__ === 'string' ? __RBT_CLOUD_BASE_URL__ : null
}

/** Build-time cloud base URL; see {@link getBuildCloudBaseUrl}. */
export const BUILD_CLOUD_BASE_URL: string | null = getBuildCloudBaseUrl()

/** Edition constant, suitable for `if (BUILD_EDITION === 'pristine')` branches. */
export const BUILD_EDITION: EditionName = getBuildEdition()

/** True when this bundle excludes the Lattice implementation. */
export const IS_PRISTINE_BUILD: boolean = BUILD_EDITION === 'pristine'

/** True when this bundle includes the Lattice account, hub and cloud transport. */
export const IS_CONNECTED_BUILD: boolean = BUILD_EDITION === 'connected'
