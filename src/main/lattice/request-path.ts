/**
 * **Canonical Lattice request path / URL construction** (the single request choke point).
 *
 * Why this module exists: the allowlist in `plugin-api.ts` used to validate the **raw** path string
 * and the URL was only produced afterwards by `new URL(`${base}${path}`)` in `client.ts`. The WHATWG
 * URL parser normalizes dot segments, including percent-encoded ones (`%2e%2e`, `%2E%2E`, `.%2e`,
 * `%2e.`), so `/v1/me/%2e%2e/hub/installs` passed the raw check and was sent to `/v1/hub/installs`.
 * A security boundary must validate what will actually be requested, so every request path is now
 * parsed and canonicalized here before the URL is built:
 *
 * - the path must be a root-relative path (no scheme/host/fragment, no backslashes, no control
 *   characters, no whitespace);
 * - the URL parser must not change the path (normalized `pathname` must equal the raw path);
 * - no path segment may decode to `.`/`..`, a slash, a backslash, `?`, `#`, NUL, a percent sign
 *   (double encoding) or another control character.
 *
 * This module is deliberately pure (no `electron` / `electron-log` imports) so the offline suite can
 * exercise the real builder, and so `plugin-path.ts` can reuse it for the plugin allowlist.
 */

/** Query entries appended by the caller (`searchParams` encoding) */
export type LatticeRequestQuery = Record<string, string | number | boolean | undefined>

/** Placeholder origin used only to parse a root-relative path (never contacted) */
const PATH_PARSE_ORIGIN = 'http://lattice.invalid'

/** Generous upper bound: real Lattice paths are short; anything longer is abuse or a bug */
const MAX_LATTICE_PATH_LENGTH = 4096

const HEX_DIGIT_RE = /^[0-9A-Fa-f]$/

/** Control characters and spaces are never valid in the raw request path */
function hasControlOrSpace(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x20 || code === 0x7f) return true
  }
  return false
}

/** Control characters are never valid after percent-decoding either (a decoded space is inert) */
function hasControlChar(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/** Canonical form of a Lattice request path */
export interface CanonicalLatticeRequestPath {
  /** Path exactly as the URL parser sees it (must equal the raw path) */
  pathname: string
  /** Inline query string from the raw path (without `?`), or null when none was given */
  query: string | null
}

function invalidPath(pathname: string, reason: string): Error {
  return new Error(`Invalid Lattice request path '${pathname}': ${reason}`)
}

/** Reject malformed percent escapes (`%` must be followed by two hex digits) */
function assertValidPercentEncoding(text: string, pathname: string, context: string): void {
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '%') continue
    const high = text[index + 1] ?? ''
    const low = text[index + 2] ?? ''
    if (!HEX_DIGIT_RE.test(high) || !HEX_DIGIT_RE.test(low)) {
      throw invalidPath(pathname, `malformed percent encoding in the ${context}`)
    }
    index += 2
  }
}

/** Decode one path segment; invalid UTF-8 percent sequences are rejected */
function decodePathSegment(segment: string, pathname: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw invalidPath(pathname, 'a path segment is not valid percent-encoded UTF-8')
  }
}

/**
 * Reject segments whose decoded form can be re-interpreted as a different path once the server (or
 * an intermediary) decodes them: `/`, `\`, `?`, `#`, NUL/control characters, or a nested `%` (a
 * double-encoded dot segment such as `%252e%252e`).
 */
function assertSafeSegments(pathname: string): void {
  for (const segment of pathname.split('/')) {
    if (segment === '') continue
    const decoded = decodePathSegment(segment, pathname)
    if (decoded === '.' || decoded === '..') {
      throw invalidPath(pathname, 'dot segments are not allowed')
    }
    if (decoded.includes('/') || decoded.includes('\\')) {
      throw invalidPath(pathname, 'encoded path separators are not allowed')
    }
    if (decoded.includes('?') || decoded.includes('#')) {
      throw invalidPath(pathname, 'encoded query/fragment delimiters are not allowed')
    }
    if (decoded.includes('%')) {
      throw invalidPath(pathname, 'double-encoded path segments are not allowed')
    }
    if (hasControlChar(decoded)) {
      throw invalidPath(pathname, 'control characters are not allowed')
    }
  }
}

/**
 * Validate and canonicalize one Lattice request path (root-relative, may carry an inline query).
 *
 * Throws a readable error for any path whose meaning could change between validation and the
 * request: fragment/backslash/control characters, absolute URLs, protocol-relative forms, dot
 * segments (plain or percent-encoded) and double encoding. The returned `pathname` is exactly what
 * the URL parser produced, so a caller that allowlists it allowlists the requested path.
 */
export function canonicalizeLatticeRequestPath(input: unknown): CanonicalLatticeRequestPath {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw === '') throw new Error('The Lattice request path cannot be empty')
  if (raw.length > MAX_LATTICE_PATH_LENGTH) {
    throw new Error(`The Lattice request path is too long (${raw.length} > ${MAX_LATTICE_PATH_LENGTH})`)
  }
  if (raw.includes('#')) throw invalidPath(raw, 'fragments are not allowed')
  if (hasControlOrSpace(raw)) {
    throw invalidPath(raw, 'whitespace and control characters are not allowed')
  }

  const queryIndex = raw.indexOf('?')
  const rawPath = queryIndex < 0 ? raw : raw.slice(0, queryIndex)
  const rawQuery = queryIndex < 0 ? null : raw.slice(queryIndex + 1)
  if (!rawPath.startsWith('/')) {
    throw invalidPath(raw, 'the path must be root-relative (start with "/")')
  }
  if (rawPath.includes('\\')) throw invalidPath(raw, 'backslashes are not allowed')

  let parsed: URL
  try {
    parsed = new URL(rawPath, PATH_PARSE_ORIGIN)
  } catch {
    throw invalidPath(raw, 'the path cannot be parsed as a URL path')
  }
  // Protocol-relative input (`//host/...`) swaps the host; any change after parsing (dot-segment
  // normalization, percent re-encoding, whitespace trimming, ...) is a normalization mismatch.
  if (parsed.origin !== PATH_PARSE_ORIGIN || parsed.pathname !== rawPath) {
    throw invalidPath(raw, 'the path changes meaning after URL parsing (dot-segment normalization)')
  }

  assertValidPercentEncoding(rawPath, raw, 'path')
  assertSafeSegments(parsed.pathname)
  if (rawQuery !== null) {
    // The query never affects which route is reached (so `..` inside a value is inert), but it must
    // still be well-formed: valid escapes, valid UTF-8 and no encoded control characters.
    assertValidPercentEncoding(rawQuery, raw, 'query')
    let decodedQuery: string
    try {
      decodedQuery = decodeURIComponent(rawQuery.replace(/\+/g, ' '))
    } catch {
      throw invalidPath(raw, 'the query is not valid percent-encoded UTF-8')
    }
    if (hasControlChar(decodedQuery)) {
      throw invalidPath(raw, 'control characters are not allowed in the query')
    }
  }
  return { pathname: parsed.pathname, query: rawQuery }
}

/**
 * **The single Lattice URL builder**: resolve the configured base URL, then append a canonical
 * request path. Every request send path (`sendLatticeRequest`, uploads, login/refresh) goes through
 * here, so a path that survives this function cannot be re-interpreted later.
 *
 * Also validates the parsed result (scheme, credentials, origin, pathname) as defense in depth: a
 * base URL with a path prefix (reverse-proxy mount, e.g. `https://host/lattice`) is supported and
 * the resulting pathname must be exactly `basePath + canonicalPath`.
 */
export function buildLatticeRequestUrl(
  baseUrl: string,
  pathname: string,
  query?: LatticeRequestQuery
): string {
  const canonical = canonicalizeLatticeRequestPath(pathname)
  let base: URL
  try {
    base = new URL(baseUrl)
  } catch {
    throw new Error(`The plugin hub base URL is not a valid URL: ${baseUrl}`)
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new Error(`The plugin hub base URL must use http or https: ${baseUrl}`)
  }
  if (base.username !== '' || base.password !== '') {
    throw new Error('The plugin hub base URL must not contain credentials')
  }
  if (base.search !== '' || base.hash !== '') {
    throw new Error('The plugin hub base URL must not contain a query string or fragment')
  }
  const basePath = base.pathname.replace(/\/+$/, '')
  const suffix = canonical.query === null ? '' : `?${canonical.query}`
  let url: URL
  try {
    url = new URL(`${base.origin}${basePath}${canonical.pathname}${suffix}`)
  } catch {
    throw new Error(`The Lattice request URL could not be built for path '${pathname}'`)
  }
  if (url.origin !== base.origin || url.username !== '' || url.password !== '') {
    throw new Error(`The Lattice request URL escaped the configured hub origin: ${url.origin}`)
  }
  const expectedPathname = `${basePath}${canonical.pathname}`
  if (url.pathname !== expectedPathname) {
    throw new Error(
      `The Lattice request path changes meaning after URL parsing: '${pathname}' -> '${url.pathname}'`
    )
  }
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === '') continue
      url.searchParams.set(key, String(value))
    }
  }
  return url.toString()
}

/** A server-provided transfer target resolved to the URL that will actually be requested */
export interface ResolvedLatticeTransferTarget {
  /** Absolute URL to request (hub-origin path or a presigned/absolute object-store URL) */
  url: string
  /** Whether the request goes to the configured hub origin (only then may the access token be sent) */
  sendsAuthorization: boolean
}

/** Scheme prefix check without parsing (`https://…`, `file:…`, `mailto:…`) */
function hasUrlScheme(raw: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)
}

/**
 * Resolve a **server-provided transfer target** (`upload.path`, `source_upload.path`, a redirect
 * `Location`) into the URL to request. This is the upload counterpart of
 * `canonicalizeLatticeRequestPath`: it never silently reinterprets the target.
 *
 * Why it exists (NEW-6): `uploadLatticeBytes` used to pass the server's path to `buildLatticeUrl`,
 * which prepends `/` to anything not starting with `/`. A future platform response with an
 * absolute presigned URL (`https://storage…/x?signature=…`) would then be requested as the
 * hub-origin path `/https://storage…/x` and fail with a confusing 404. The supported forms are now:
 * - root-relative (`/v1/...`, the current lattice-dev shape): appended to the hub base URL and
 *   canonicalized like every other request path (same origin → token sent);
 * - bare relative (`v1/...`, tolerated for compatibility): treated as root-relative;
 * - absolute `http(s)` URL: requested as-is (presigned object-store URLs carry their own
 *   signature); the access token is **only** attached on the configured hub origin, because
 *   leaking the JWT to another origin is both unnecessary and a credential risk.
 *
 * Protocol-relative (`//host/...`), non-http(s) schemes and URLs with embedded credentials are
 * rejected with a readable error instead of being rewritten.
 */
export function resolveLatticeTransferUrl(
  baseUrl: string,
  target: unknown
): ResolvedLatticeTransferTarget {
  const raw = typeof target === 'string' ? target.trim() : ''
  if (raw === '') {
    throw new Error('The Lattice transfer target is empty')
  }
  if (raw.startsWith('//')) {
    throw new Error(
      `Invalid Lattice transfer target '${raw}': protocol-relative URLs are not supported; use a root-relative path or an absolute http(s) URL`
    )
  }
  if (hasUrlScheme(raw)) {
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      throw new Error(`Invalid Lattice transfer URL '${raw}'`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(
        `Invalid Lattice transfer URL '${raw}': only http(s) URLs are supported (got '${parsed.protocol}')`
      )
    }
    if (parsed.username !== '' || parsed.password !== '') {
      throw new Error(`Invalid Lattice transfer URL '${raw}': embedded credentials are not allowed`)
    }
    let baseOrigin = ''
    try {
      baseOrigin = new URL(baseUrl).origin
    } catch {
      // buildLatticeRequestUrl below reports the base URL error for root-relative targets; an
      // absolute target does not need the base, so treat an unparsable base as "not same origin".
    }
    return { url: parsed.toString(), sendsAuthorization: parsed.origin === baseOrigin }
  }
  const path = raw.startsWith('/') ? raw : `/${raw}`
  return { url: buildLatticeRequestUrl(baseUrl, path), sendsAuthorization: true }
}
