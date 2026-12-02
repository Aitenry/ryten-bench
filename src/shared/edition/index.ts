/**
 * Shared edition model, safe for main, preload and renderer.
 *
 * Use the `node.ts` entry point only from build scripts and tests.
 */
export type { EditionName, EditionCloudConfig, EditionConfig, LoadedEditionConfig } from './types'
export { DEFAULT_EDITION_CONFIG, EDITION_CONFIG_FILE, EDITION_CONFIG_ENV } from './types'
export {
  parseEditionConfig,
  resolveEditionConfig,
  EditionConfigError,
  type ParseEditionConfigResult
} from './config'
export { BUILD_EDITION, IS_PRISTINE_BUILD, IS_CONNECTED_BUILD, getBuildEdition } from './runtime'
