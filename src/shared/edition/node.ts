/**
 * Node-side loader for `rytenbench.config.json` (build config, tests, packaging scripts).
 *
 * Kept out of `index.ts` on purpose: the renderer bundle imports the shared edition module, and
 * that bundle must never pull `node:fs` in.
 *
 * The explicit `.ts` specifiers keep this file runnable by Node's native type stripping (the unit
 * tests execute it directly); the bundler resolves them the same way.
 */
import { readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { parseEditionConfig, EditionConfigError } from './config.ts'
import {
  DEFAULT_EDITION_CONFIG,
  EDITION_CONFIG_ENV,
  EDITION_CONFIG_FILE,
  type LoadedEditionConfig
} from './types.ts'

export interface LoadEditionConfigOptions {
  /** Repository root (or any directory containing the configuration file). */
  rootDir: string
  /** Environment used for the override path; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv
}

/**
 * Reads the edition configuration.
 *
 * A missing file is not an error: it resolves to the default `connected` edition, which is what the
 * historical build scripts produced. A file that exists but cannot be read or parsed is an error.
 */
export function loadEditionConfig(options: LoadEditionConfigOptions): LoadedEditionConfig {
  const env = options.env ?? process.env
  const override = env[EDITION_CONFIG_ENV]?.trim()
  const sourcePath = override
    ? isAbsolute(override)
      ? override
      : resolve(options.rootDir, override)
    : resolve(options.rootDir, EDITION_CONFIG_FILE)

  let text: string
  try {
    text = readFileSync(sourcePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ...DEFAULT_EDITION_CONFIG, sourcePath: null, warnings: [] }
    }
    throw new EditionConfigError(
      'unreadable-config',
      sourcePath,
      `cannot read the edition configuration: ${(error as Error).message}`
    )
  }

  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch (error) {
    throw new EditionConfigError(
      'invalid-json',
      sourcePath,
      `not valid JSON: ${(error as Error).message}`
    )
  }

  const { config, warnings } = parseEditionConfig(raw)
  return { ...config, sourcePath, warnings }
}

export { EditionConfigError }
