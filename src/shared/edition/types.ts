/**
 * Build editions.
 *
 * A build is produced from one repository configuration file (`rytenbench.config.json`):
 *
 * - `connected` (default): the app ships the Lattice account, cloud sync and the online plugin
 *   hub. Local data may be synchronised to a Lattice account.
 * - `pristine`: the installer is built without Lattice: no account, no cloud transport, no online
 *   hub. Every feature works from local data only. The bundled code must not contain the Lattice
 *   implementation (the bundler substitutes the edition modules), so this is a build concern and
 *   not a runtime toggle.
 */
export type EditionName = 'connected' | 'pristine'

/** Cloud endpoint settings of a `connected` build. */
export interface EditionCloudConfig {
  /** Default Lattice base URL. `null` means "ask the user / use the built-in default". */
  readonly baseUrl: string | null
}

/** Fully resolved edition configuration (after defaults and validation). */
export interface EditionConfig {
  readonly edition: EditionName
  /** Convenience mirror of `edition === 'pristine'`, kept for feature checks. */
  readonly pristine: boolean
  readonly cloud: EditionCloudConfig
}

/** A configuration file together with where it came from and anything non-fatal. */
export interface LoadedEditionConfig extends EditionConfig {
  /** Absolute path of the file that was read, or `null` when no file existed. */
  readonly sourcePath: string | null
  /** Non-fatal findings (unknown keys), rendered by the build script for the maintainer. */
  readonly warnings: readonly string[]
}

/** Default build: the historical behaviour, with Lattice enabled. */
export const DEFAULT_EDITION_CONFIG: EditionConfig = Object.freeze({
  edition: 'connected',
  pristine: false,
  cloud: Object.freeze({ baseUrl: null })
})

/** File name looked up at the repository root unless `RYTENBENCH_EDITION_CONFIG` overrides it. */
export const EDITION_CONFIG_FILE = 'rytenbench.config.json'

/** Environment variable that points the build at another configuration file. */
export const EDITION_CONFIG_ENV = 'RYTENBENCH_EDITION_CONFIG'
