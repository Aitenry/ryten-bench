/**
 * Plugin dependency policy for the workshop build.
 *
 * Requirement (user, 2026-11-30): plugins are too restricted — they cannot use their own
 * `package.json` / third-party packages, everything has to come from the host app's tree. The
 * workshop now allows a draft to be a real npm project (its own `package.json` +
 * `node_modules`), while guaranteeing:
 *
 * - **No duplicate instances of a package the host already provides**: if the host app resolves
 *   the same package and the plugin's declared range accepts the host version, the host instance
 *   is reused and the plugin's copy is not bundled. If the range does **not** accept the host
 *   version, the build fails closed with an actionable message instead of silently shipping a
 *   second copy.
 * - **Host singletons stay host singletons**: `electron` / `electron-log` and the `@host/**`
 *   capability table always come from the host; a plugin cannot bundle or replace them.
 * - **The host is never touched**: third-party packages are bundled into the plugin's own output
 *   (main.cjs / renderer chunks), never installed into the host's `node_modules`, never hoisted,
 *   and the plugin's `node_modules` is not part of what the host loads.
 *
 * The decision function and the small semver helper are pure so they can be unit-tested offline;
 * `build.ts` supplies filesystem-resolved versions.
 */

/** Packages that must always come from the host app (never bundled by a plugin) */
export const HOST_FORCED_PACKAGES: ReadonlySet<string> = new Set(['electron', 'electron-log'])

/** One dependency decision for the dependency report written next to the build output */
export interface DependencyDecision {
  /** Package/specifier name (bare specifier, e.g. `zod`, `echarts/charts` keeps its root name) */
  name: string
  /**
   * - `host` = reuse the host app's instance (never a duplicate copy);
   * - `plugin` = bundled into the plugin output;
   * - `plugin-runtime` = a native package esbuild cannot bundle: kept as a runtime `require` and
   *   copied (with its production dependency tree) into `dist/<id>/node_modules/`.
   */
  source: 'host' | 'plugin' | 'plugin-runtime'
  /** Version resolved from the host tree (host source) or from the draft's node_modules (plugin sources) */
  version?: string
  /** Range declared in the draft's package.json (absent = not declared) */
  range?: string
  /** Human-readable reason (shown by the build warning when a non-obvious choice was made) */
  reason?: string
  /** Native package (contains `*.node` / `binding.gyp`): cannot be bundled into the JS output */
  native?: boolean
}

/** Dependency report written to `dist/<id>/plugin-deps.json` and read by acceptance */
export interface DependencyReport {
  version: 1
  /** Decisions for bare imports in the main-process bundle */
  main: DependencyDecision[]
  /** Decisions for bare imports in the renderer bundle (host vendors + bundled third-party) */
  renderer: DependencyDecision[]
  warnings: string[]
}

/** Root package name of a bare specifier (`echarts/charts` → `echarts`, `@scope/pkg/x` → `@scope/pkg`) */
export function rootPackageName(spec: string): string {
  if (spec.startsWith('@')) {
    const parts = spec.split('/')
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec
  }
  return spec.split('/')[0]
}

interface Semver {
  major: number
  minor: number
  patch: number
}

/** Parse `x.y.z` (a leading `v` and pre-release/build suffixes are ignored; a missing part counts as 0) */
export function parseSemver(version: string | undefined | null): Semver | null {
  if (typeof version !== 'string') return null
  const match = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0)
  }
}

function compareSemver(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  return a.patch - b.patch
}

/**
 * Minimal semver range check covering the forms plugin authors actually write:
 * `*` / `latest` / empty (any), exact `1.2.3`, `=`, `^`, `~`, `>=`, `>`, `<=`, `<`,
 * `1.x` / `1.2.x` wildcards, and the same joined by `||`.
 *
 * Returns `null` when the range uses syntax this helper does not understand (callers then prefer
 * the host instance and record a warning instead of guessing incompatibility).
 *
 * Not a replacement for the `semver` package: the workshop only needs an honest
 * compatible/incompatible answer for the "do not ship a duplicate copy" rule.
 */
export function satisfiesRange(version: string, range: string | undefined | null): boolean | null {
  const parsed = parseSemver(version)
  if (!parsed) return null
  const trimmed = (range ?? '').trim()
  if (trimmed === '' || trimmed === '*' || trimmed === 'x' || trimmed === 'latest') return true
  const alternatives = trimmed
    .split('||')
    .map((part) => part.trim())
    .filter(Boolean)
  if (alternatives.length === 0) return true
  let unknown = false
  for (const set of alternatives) {
    // Hyphen range is one range, not three tokens (`1.0.0 - 2.0.0`): handle it before splitting
    const hyphenSet = /^(\S+)\s+-\s+(\S+)$/.exec(set)
    if (hyphenSet) {
      const low = parseSemver(hyphenSet[1])
      const high = parseSemver(hyphenSet[2])
      if (!low || !high) {
        unknown = true
        continue
      }
      if (compareSemver(parsed, low) >= 0 && compareSemver(parsed, high) <= 0) return true
      continue
    }
    const tokens = set.split(/\s+/).filter(Boolean)
    let all = true
    for (const token of tokens) {
      const result = satisfiesSingle(parsed, token)
      if (result === null) {
        unknown = true
        all = false
        break
      }
      if (!result) {
        all = false
        break
      }
    }
    if (all) return true
  }
  return unknown ? null : false
}

function satisfiesSingle(version: Semver, token: string): boolean | null {
  // Hyphen range `1.2.3 - 2.0.0`
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(token)
  if (hyphen) {
    const low = parseSemver(hyphen[1])
    const high = parseSemver(hyphen[2])
    if (!low || !high) return null
    return compareSemver(version, low) >= 0 && compareSemver(version, high) <= 0
  }
  const opMatch = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(token)
  if (!opMatch) return null
  const op = opMatch[1] ?? ''
  const raw = opMatch[2].trim()
  if (raw === '*' || raw === 'x' || raw === 'latest') return true
  // Wildcards: `1.x`, `1.2.x`
  const wildcard = /^(\d+)(?:\.(\d+|x))?(?:\.(\d+|x))?$/.exec(raw)
  if (wildcard && (raw.includes('x') || raw.includes('X'))) {
    const major = Number(wildcard[1])
    const minorRaw = wildcard[2]
    if (minorRaw && minorRaw !== 'x') {
      return version.major === major && version.minor === Number(minorRaw)
    }
    return version.major === major
  }
  const target = parseSemver(raw)
  if (!target) return null
  switch (op) {
    case '':
    case '=':
      return compareSemver(version, target) === 0
    case '^': {
      if (compareSemver(version, target) < 0) return false
      // ^0.x.y allows only the same minor; ^1+ allows the same major
      if (target.major > 0) return version.major === target.major
      return version.major === 0 && version.minor === target.minor
    }
    case '~': {
      if (compareSemver(version, target) < 0) return false
      return version.major === target.major && version.minor === target.minor
    }
    case '>=':
      return compareSemver(version, target) >= 0
    case '>':
      return compareSemver(version, target) > 0
    case '<=':
      return compareSemver(version, target) <= 0
    case '<':
      return compareSemver(version, target) < 0
    default:
      return null
  }
}

/** Input of one main-process dependency decision */
export interface MainDependencyInput {
  /** Bare specifier imported by plugin main code (`echarts/charts` keeps its subpath) */
  spec: string
  /** Range declared in the draft's package.json (`undefined` = not declared) */
  declaredRange: string | undefined
  /** Version the host app resolves for this package (`null` = host does not have it) */
  hostVersion: string | null
  /** Version installed in the draft's own node_modules (`null` = not installed) */
  draftVersion: string | null
  /** Whether the installed copy is a native package (`*.node` / `binding.gyp`): esbuild cannot bundle it */
  nativePackage?: boolean
}

export interface MainDependencyDecision {
  action: 'host' | 'bundle' | 'runtime' | 'error'
  /** Version to record in the report (host or plugin copy) */
  version?: string
  /** Warning to surface by the build when the choice deserves the author's attention */
  warning?: string
  /** Error text when action is 'error' */
  error?: string
}

/**
 * Decide how a main-process bare import is satisfied.
 *
 * The "no duplicate packages" rule is enforced here:
 * - host has it + declared range accepts the host version → **host** (plugin's local copy is not
 *   bundled even if installed);
 * - host has it + declared range does not accept → **error** (bundling would mean two instances;
 *   the author must widen the range or drop the dependency);
 * - host has it + not declared → **host** (backward compatible: existing plugins import host deps
 *   without declaring them);
 * - host does not have it + installed in the draft → **bundle**;
 * - host does not have it + not installed → **error** with the `npm install` instruction.
 */
export function decideMainDependency(input: MainDependencyInput): MainDependencyDecision {
  const name = rootPackageName(input.spec)
  const { declaredRange, hostVersion, draftVersion, nativePackage } = input
  if (HOST_FORCED_PACKAGES.has(name)) {
    return { action: 'host', version: hostVersion ?? undefined }
  }
  if (declaredRange === undefined) {
    if (hostVersion) return { action: 'host', version: hostVersion }
    if (draftVersion) {
      return nativePackage
        ? {
            action: 'runtime',
            version: draftVersion,
            warning: `'${name}' is a native module but is missing from the draft package.json dependencies: it was copied into the output node_modules as a runtime dependency; declare it explicitly`
          }
        : {
            action: 'bundle',
            version: draftVersion,
            warning: `'${name}' is installed locally (${draftVersion}) but is missing from the draft package.json dependencies: it was bundled into the output; declare it explicitly`
          }
    }
    return {
      action: 'error',
      error:
        `Main-process dependency '${name}' is neither provided by the host app nor installed in the draft: ` +
        `run npm install ${name} in the plugin directory (and declare it in package.json dependencies), then rebuild.`
    }
  }
  if (hostVersion) {
    const compatible = satisfiesRange(hostVersion, declaredRange)
    if (compatible === false) {
      const local = draftVersion ? `installed locally: ${draftVersion}` : 'not installed locally'
      return {
        action: 'error',
        error:
          `Dependency conflict: the host provides '${name}@${hostVersion}', but the plugin declares '${declaredRange}' (${local}). ` +
          `To keep a single copy of each package, the build will not bundle another one: ` +
          `change the range to a host-compatible version (for example "${name}": "^${hostVersion}") or use the host-provided API.`
      }
    }
    const warning =
      compatible === null
        ? `'${name}' range '${declaredRange}' is outside the simplified resolver: treated as compatible and the host ${hostVersion} is reused; confirm manually`
        : draftVersion && draftVersion !== hostVersion
          ? `'${name}' is ${draftVersion} locally and ${hostVersion} in the host: the range allows it; the host copy is reused (no local copy is bundled)`
          : undefined
    return { action: 'host', version: hostVersion, warning }
  }
  if (draftVersion) {
    if (nativePackage) return { action: 'runtime', version: draftVersion }
    return { action: 'bundle', version: draftVersion }
  }
  return {
    action: 'error',
    error:
      `Main-process dependency '${name}' is declared as '${declaredRange}' but is not installed in the draft: ` +
      `run npm install in the plugin directory, then rebuild.`
  }
}

/** Input of one renderer dependency decision (host vendors are decided before this helper) */
export interface RendererDependencyInput {
  spec: string
  /** Version installed in the draft's own node_modules (`null` = not installed) */
  draftVersion: string | null
  /** Native package: the renderer is a browser environment and cannot load `.node` binaries */
  nativePackage?: boolean
}

export interface RendererDependencyDecision {
  action: 'bundle' | 'error'
  version?: string
  warning?: string
  error?: string
}

/**
 * Renderer bare imports: host vendors (`react`/`antd`/…) are handled by the existing bridge.
 * Everything else is **bundled into the plugin's own renderer chunks** — the renderer has no
 * node_modules resolution at runtime (blob import), so a package must be installed in the draft
 * at build time. Native packages are rejected: the renderer cannot load `.node` binaries.
 */
export function decideRendererDependency(
  input: RendererDependencyInput
): RendererDependencyDecision {
  const name = rootPackageName(input.spec)
  if (input.nativePackage) {
    return {
      action: 'error',
      error:
        `Renderer dependency '${name}' is a native module (contains .node / binding.gyp): a browser cannot load native binaries. ` +
        `Native dependencies must live in the plugin's main-process code (${name} is copied into the output node_modules and loaded by Node at runtime).`
    }
  }
  if (input.draftVersion) {
    return { action: 'bundle', version: input.draftVersion }
  }
  return {
    action: 'error',
    error:
      `Renderer dependency '${name}' is not installed in the draft. The renderer can only use host-provided packages: ` +
      `react / react-dom / antd / @remixicon/react / @ant-design/icons / dayjs and @host/renderer/**; ` +
      `for other packages run npm install ${name} in the plugin directory and rebuild (the package is bundled into the plugin's own chunk).`
  }
}
