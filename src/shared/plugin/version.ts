/**
 * Plugin version comparison (locally installed version vs the latest version in the plugin
 * repository).
 *
 * Why it is needed: "update available" cannot be decided with `latest_version !== localVersion`.
 * Version numbers are just **strings**: when the local one is v0.4.1 and the repository's latest is
 * v0.3.0, `!==` holds, so the UI would flag "update available" and offer a **downgrade** entry
 * saying "update to v0.3.0" (user feedback on 2026-11-23: "why update when my local version is
 * clearly higher").
 *
 * Version source: workshop validation requires semver (`1.2.0`, optionally with a `-beta.1`
 * prerelease and `+build` metadata), and the plugin repository's version list follows semver as
 * well; the list may also contain prefixed forms such as `v0.4.1`, which are accepted here too.
 * The implementation follows the semver 2.0 grammar and precedence rules: exactly three numeric
 * core segments (no leading zeroes), optional prerelease identifiers (compare per rule 11), build
 * metadata ignored; a version with a prerelease identifier is **lower than** the release with the
 * same numbers.
 *
 * **Date-style versions**: a core that reads as a calendar date (`2026.11.23`, also with a
 * prerelease suffix such as `2026.11.23-rc`) is a build stamp, not a precedence-comparable version.
 * Mixing dates with semver releases cannot be decided honestly (a 2026 date would outrank every real
 * plugin release), so such forms are **unparsable** here: `compareVersions` returns null and the
 * caller treats it as "no update" instead of offering a downgrade/upgrade it cannot justify.
 */

interface ParsedVersion {
  /** Major / minor / patch */
  core: number[]
  /** Prerelease identifiers (empty array = release) */
  pre: string[]
}

/**
 * Strict semver 2.0 grammar (`v` prefix tolerated for repository lists).
 *
 * Capture groups: 1 = major, 2 = minor, 3 = patch, 4 = prerelease (optional), 5 = build (optional).
 */
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

/** A core that falls in this range is read as a calendar date (`YYYY.MM.DD`), not as semver */
const DATE_STYLE_YEAR_MIN = 1900
const DATE_STYLE_YEAR_MAX = 2999
const DATE_STYLE_MONTH_MAX = 12
const DATE_STYLE_DAY_MAX = 31

/**
 * Whether the three numeric segments read as a calendar date (year.month.day).
 *
 * Kept as one documented predicate instead of scattering magic ranges: the contract above reserves
 * `null` for date-style stamp versions, and the only way to recognize them is the date shape.
 */
function looksLikeCalendarDate(core: number[]): boolean {
  const [year, month, day] = core
  return (
    year >= DATE_STYLE_YEAR_MIN &&
    year <= DATE_STYLE_YEAR_MAX &&
    month >= 1 &&
    month <= DATE_STYLE_MONTH_MAX &&
    day >= 1 &&
    day <= DATE_STYLE_DAY_MAX
  )
}

/** Parse a version number; returns null unless it is a strict semver 2.0 version (date-style forms return null) */
function parseVersion(input: unknown): ParsedVersion | null {
  const parsed = parseSemverGrammar(input, { allowVersionPrefix: true })
  if (!parsed || looksLikeCalendarDate(parsed.core)) return null
  return parsed
}

/**
 * Parse the semver 2.0 grammar only (no date-style decision); `v` prefix is tolerated only when
 * asked for (repository version lists use it, the platform/publish contract does not).
 */
function parseSemverGrammar(
  input: unknown,
  options: { allowVersionPrefix: boolean }
): ParsedVersion | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  const raw = options.allowVersionPrefix ? trimmed.replace(/^v/i, '') : trimmed
  const match = SEMVER_RE.exec(raw)
  if (!match) return null
  const prerelease = match[4] ?? ''
  return {
    core: [
      Number.parseInt(match[1], 10),
      Number.parseInt(match[2], 10),
      Number.parseInt(match[3], 10)
    ],
    pre: prerelease === '' ? [] : prerelease.split('.')
  }
}

/**
 * Whether the value is a strict semver 2.0 version per the **platform manifest/publish grammar**
 * (exactly `major.minor.patch`, optional prerelease and build metadata, no `v` prefix).
 *
 * This is the grammar-only check the shared manifest contract (`./manifest.ts`) uses: it is
 * stricter than the old ad-hoc plugin.json checks (no empty/non-numeric/extra-segment versions) and
 * is single-sourced with `compareVersions`. Note that a date-style core passes this grammar (it is
 * semver-shaped); `compareVersions` intentionally refuses to order those (see the module docs).
 */
export function isStrictSemverVersion(value: unknown): value is string {
  return parseSemverGrammar(value, { allowVersionPrefix: false }) !== null
}

/** Compare prerelease identifiers (semver 2.0 rule 11) */
function comparePrerelease(a: string[], b: string[]): number {
  // Having prerelease identifiers < having none
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  const max = Math.max(a.length, b.length)
  for (let i = 0; i < max; i += 1) {
    const left = a[i]
    const right = b[i]
    // A shorter prefix (fewer identifiers) has lower precedence
    if (left === undefined) return -1
    if (right === undefined) return 1
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric) {
      const diff = Number.parseInt(left, 10) - Number.parseInt(right, 10)
      if (diff !== 0) return diff < 0 ? -1 : 1
      continue
    }
    // A numeric identifier < an alphanumeric identifier
    if (leftNumeric) return -1
    if (rightNumeric) return 1
    if (left !== right) return left < right ? -1 : 1
  }
  return 0
}

/**
 * Compare two version numbers: -1 = `a` is older, 0 = identical, 1 = `a` is newer.
 * Returns null when either side cannot be parsed as strict semver (empty, malformed, or a
 * date-style stamp such as `2026.11.23-rc`), and the caller decides how to degrade — do not treat
 * it as "different means an update is available".
 */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return null
  const max = Math.max(left.core.length, right.core.length)
  for (let i = 0; i < max; i += 1) {
    const x = left.core[i] ?? 0
    const y = right.core[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return comparePrerelease(left.pre, right.pre)
}

/**
 * Whether `candidate` is **strictly newer than** `base` (the sole criterion for "update
 * available").
 *
 * Returns false when either side is missing or unparsable: better to miss one update notice than
 * to hand the user a downgrade button.
 */
export function isVersionNewer(
  candidate: string | null | undefined,
  base: string | null | undefined
): boolean {
  if (!candidate || !base) return false
  return compareVersions(candidate, base) === 1
}
