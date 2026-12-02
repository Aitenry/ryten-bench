/**
 * Parsing and validation for `rytenbench.config.json`.
 *
 * The parser is deliberately dependency-free and side-effect free so the Vite config, the build
 * scripts and the unit tests all share one implementation. Anything that cannot be resolved to a
 * well-defined edition is rejected with a path-qualified error instead of silently falling back to
 * a default: a typo in this file would otherwise ship a connected installer from a "pristine"
 * branch.
 */
import { DEFAULT_EDITION_CONFIG, type EditionConfig, type EditionName } from './types.ts'

/** One validation failure, addressed by its JSON path (for example `cloud.baseUrl`). */
export class EditionConfigError extends Error {
  readonly code: string
  readonly path: string

  constructor(code: string, path: string, message: string) {
    super(path === '' ? message : `${path}: ${message}`)
    this.name = 'EditionConfigError'
    this.code = code
    this.path = path
  }
}

/** Result of a successful parse: the resolved config plus non-fatal findings. */
export interface ParseEditionConfigResult {
  readonly config: EditionConfig
  readonly warnings: readonly string[]
}

const TOP_LEVEL_KEYS = new Set(['$schema', 'pristine', 'cloud'])
const CLOUD_KEYS = new Set(['baseUrl'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function describeType(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/**
 * Validates an already-parsed JSON value.
 *
 * Unknown keys are ignored with a warning (forward compatibility for configuration written by a
 * newer build script), while every known key must have the documented type.
 */
export function parseEditionConfig(raw: unknown): ParseEditionConfigResult {
  if (!isPlainObject(raw)) {
    throw new EditionConfigError(
      'invalid-root',
      '',
      `the configuration must be a JSON object, received ${describeType(raw)}`
    )
  }

  const warnings: string[] = []
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      warnings.push(`unknown key "${key}" is ignored`)
    }
  }

  const edition: EditionName = raw.pristine === true ? 'pristine' : 'connected'
  if (raw.pristine !== undefined && typeof raw.pristine !== 'boolean') {
    throw new EditionConfigError(
      'invalid-pristine',
      'pristine',
      `expected a boolean, received ${describeType(raw.pristine)}`
    )
  }

  let baseUrl: string | null = null
  if (raw.cloud !== undefined) {
    if (!isPlainObject(raw.cloud)) {
      throw new EditionConfigError(
        'invalid-cloud',
        'cloud',
        `expected an object, received ${describeType(raw.cloud)}`
      )
    }
    for (const key of Object.keys(raw.cloud)) {
      if (!CLOUD_KEYS.has(key)) warnings.push(`unknown key "cloud.${key}" is ignored`)
    }
    if (raw.cloud.baseUrl !== undefined && raw.cloud.baseUrl !== null) {
      if (typeof raw.cloud.baseUrl !== 'string') {
        throw new EditionConfigError(
          'invalid-cloud-base-url',
          'cloud.baseUrl',
          `expected a string, received ${describeType(raw.cloud.baseUrl)}`
        )
      }
      baseUrl = normalizeBaseUrl(raw.cloud.baseUrl)
    }
  }

  if (edition === 'pristine' && baseUrl !== null) {
    // A pristine build must not carry a cloud endpoint at all: failing here keeps a half-configured
    // "pristine" file from producing a build whose dead cloud settings confuse later maintenance.
    throw new EditionConfigError(
      'pristine-with-cloud',
      'cloud.baseUrl',
      'a pristine build cannot configure a cloud base URL'
    )
  }

  return {
    config: {
      edition,
      pristine: edition === 'pristine',
      cloud: { baseUrl }
    },
    warnings
  }
}

/** Empty string means "unset"; otherwise the value must be an absolute http(s) URL. */
function normalizeBaseUrl(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed === '') return null
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new EditionConfigError(
      'invalid-cloud-base-url',
      'cloud.baseUrl',
      `not an absolute URL: "${value}"`
    )
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new EditionConfigError(
      'invalid-cloud-base-url',
      'cloud.baseUrl',
      `expected an http(s) URL, received "${url.protocol}"`
    )
  }
  // Normalise trailing slashes once, so request URLs are not built from doubled separators.
  return url.toString().replace(/\/+$/, '')
}

/** Shallow helper for call sites that only need the resolved config. */
export function resolveEditionConfig(raw: unknown): EditionConfig {
  return parseEditionConfig(raw).config
}

export { DEFAULT_EDITION_CONFIG }
