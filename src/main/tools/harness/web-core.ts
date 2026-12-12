/**
 * Web tool core: URL/SSRF guard, fetching, content rendering and HTML text extraction.
 *
 * This file is deliberately a **single module with no electron / no i18n dependencies**: Node's
 * TS type stripping requires file extensions on relative imports, while project sources uniformly
 * use extensionless imports (bundler resolution), so the offline-testable pure logic has to live
 * in one file (tests import this file directly). Failures are returned as structured codes and
 * localized by tools/harness/web.ts.
 */
import * as cheerio from 'cheerio'
import * as dns from 'node:dns/promises'
import * as http from 'node:http'
import * as https from 'node:https'
import type { LookupFunction } from 'node:net'
import { brotliDecompress, gunzip, inflate, inflateRaw } from 'node:zlib'

// ============================================================================
// Detection and parsing (pure functions)
// ============================================================================

/** Parse a dotted IPv4 into 4 integers in 0-255; returns null when invalid */
function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const nums = parts.map((part) => (part === '' ? Number.NaN : Number(part)))
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return nums as [number, number, number, number]
}

/** Whether an IPv4 literal belongs to a private/reserved range */
export function isPrivateIpv4(ip: string): boolean {
  const parsed = parseIpv4(ip)
  if (!parsed) return false
  const [a, b, c] = parsed
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  // Carrier-grade NAT (100.64.0.0/10)
  if (a === 100 && b >= 64 && b <= 127) return true
  // IETF protocol assignments / documentation examples / benchmarking / multicast / reserved
  // blocks (these never host real public services)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

/**
 * Parse IPv6 into 8 16-bit groups (supports `::` compression, an embedded IPv4 tail and `%zone`).
 * Invalid input returns null, which the caller treats as "not private" (same as the old behavior).
 */
function parseIpv6(value: string): number[] | null {
  let text = value.split('%')[0]
  const ipv4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)
  if (ipv4Tail) {
    const v4 = parseIpv4(ipv4Tail[1])
    if (!v4) return null
    const high = ((v4[0] << 8) | v4[1]).toString(16)
    const low = ((v4[2] << 8) | v4[3]).toString(16)
    text = `${text.slice(0, -ipv4Tail[1].length).replace(/:$/, '')}:${high}:${low}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  if (halves.length === 1 && head.length !== 8) return null
  if (head.length + tail.length > 8) return null
  const groups = [...head, ...new Array<string>(8 - head.length - tail.length).fill('0'), ...tail]
  const nums = groups.map((group) =>
    /^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN
  )
  return nums.some((n) => Number.isNaN(n)) ? null : nums
}

/** Reassemble two 16-bit groups into a dotted IPv4 (only used for private-range checks) */
function ipv4FromGroups(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
}

/** Whether an IP literal (v4/v6) is private/reserved */
export function isPrivateIp(ip: string): boolean {
  const value = ip
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (!value.includes(':')) return isPrivateIpv4(value)
  const groups = parseIpv6(value)
  if (!groups) return false
  // `::` (unspecified address) and `::1` (loopback)
  if (groups.every((group) => group === 0)) return true
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true
  // fc00::/7 (unique local addresses, including fd00::/8) and fe80::/10 (link-local)
  if ((groups[0] & 0xfe00) === 0xfc00) return true
  if ((groups[0] & 0xffc0) === 0xfe80) return true
  // fec0::/10 (deprecated site-local addresses)
  if ((groups[0] & 0xffc0) === 0xfec0) return true
  // ff00::/8 (multicast, including link-scoped ff02::/16): no HTTP service lives on a multicast
  // group, and IPv4 multicast is already classified private above — keep both families consistent.
  if ((groups[0] & 0xff00) === 0xff00) return true
  // 2001:db8::/32 (documentation), 2001:2::/48 (benchmarking) and 100::/64 (discard-only): never
  // real public services.
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true
  if (groups[0] === 0x2001 && groups[1] === 0x0002 && groups[2] === 0) return true
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true
  // IPv4-mapped `::ffff:a.b.c.d` / `::ffff:7f00:1` and IPv4-compatible `::a.b.c.d`
  const v4Mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff
  const v4Compat =
    groups.slice(0, 6).every((group) => group === 0) && (groups[6] !== 0 || groups[7] > 1)
  if (v4Mapped || v4Compat) return isPrivateIpv4(ipv4FromGroups(groups[6], groups[7]))
  // IPv4 addresses embedded in 64:ff9b::/96 (NAT64) and 2002::/16 (6to4) are also checked
  // against the private ranges
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
    return isPrivateIpv4(ipv4FromGroups(groups[6], groups[7]))
  }
  if (groups[0] === 0x2002) return isPrivateIpv4(ipv4FromGroups(groups[1], groups[2]))
  return false
}

/** Whether the value is an IPv4/IPv6 literal (no DNS lookup needed) */
function isIpLiteral(value: string): boolean {
  return parseIpv4(value) !== null || parseIpv6(value) !== null
}

/** Private/reserved hostname (literal check: localhost, .local/.internal and private IP literals) */
export function isPrivateHostname(hostname: string): boolean {
  // One trailing root dot is the same FQDN (`localhost.`, `router.local.`) but `endsWith` never
  // matched it, so normalize it away before the suffix/literal checks. A hostname made of dots only
  // is empty after normalization and counts as private.
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    return true
  }
  return isPrivateIp(host)
}

/** Truncate to the limit; returns whether it was truncated and the original length */
export function truncateText(
  text: string,
  max: number
): { text: string; truncated: boolean; total: number } {
  if (text.length <= max) return { text, truncated: false, total: text.length }
  return { text: text.slice(0, max), truncated: true, total: text.length }
}

/** Determine the response type (falls back to the first bytes of the body when the header is missing) */
export function guessContentType(header: string | null, body: string): string {
  const declared = (header ?? '').split(';')[0].trim().toLowerCase()
  if (declared) return declared
  const head = body.trimStart().slice(0, 32).toLowerCase()
  if (head.startsWith('<!doctype') || head.startsWith('<html')) return 'text/html'
  if (head.startsWith('{') || head.startsWith('[')) return 'application/json'
  return 'text/plain'
}

/**
 * HTML -> model-facing Markdown text (drops scripts/navigation/footers, keeps headings,
 * paragraphs, lists and code blocks).
 *
 * Not reaching for Readability + jsdom: the project has no @types/jsdom, while cheerio ships its
 * own types and keeps memory more predictable; extraction follows the common body structure
 * (article/main/body), which is sufficient and testable offline.
 */
export function extractReadableHtml(html: string): { title: string; text: string } {
  const $ = cheerio.load(html)
  const title = (
    $('meta[property="og:title"]').attr('content') ||
    $('title').first().text() ||
    $('h1').first().text() ||
    ''
  )
    .replace(/\s+/g, ' ')
    .trim()

  $(
    'script, style, noscript, svg, iframe, canvas, form, button, nav, header, footer, aside'
  ).remove()

  const article = $('article').first()
  const main = $('main').first()
  const root = article.length > 0 ? article : main.length > 0 ? main : $('body')

  const lines: string[] = []
  const push = (line: string): void => {
    const trimmed = line.trim()
    if (!trimmed) return
    if (lines[lines.length - 1] === trimmed) return
    lines.push(trimmed)
  }

  root.find('h1, h2, h3, h4, h5, h6, p, li, pre, blockquote').each((_, element) => {
    const node = $(element)
    const tag = (element as { tagName?: string }).tagName?.toLowerCase() ?? ''
    if (!tag) return
    // For nested structures only keep the outermost node: a p inside pre or an li inside li
    // would duplicate the text
    if (tag !== 'pre' && node.parents('pre').length > 0) return
    if (tag === 'li' && node.parents('li').length > 0) return
    if (tag === 'p' && node.parents('li, blockquote').length > 0) return

    if (tag === 'pre') {
      const code = node.text().replace(/\s+$/, '')
      if (code.trim()) {
        push('```')
        for (const line of code.split('\n').slice(0, 200)) push(line)
        push('```')
      }
      return
    }
    const text = node.text().replace(/\s+/g, ' ').trim()
    if (!text) return
    if (tag === 'h1') push(`# ${text}`)
    else if (tag === 'h2') push(`## ${text}`)
    else if (tag === 'h3') push(`### ${text}`)
    else if (/^h[4-6]$/.test(tag)) push(`#### ${text}`)
    else if (tag === 'li') push(`- ${text}`)
    else if (tag === 'blockquote') push(`> ${text}`)
    else push(text)
  })

  // Fall back to the page's plain text when there is no block-level content (extreme page layout)
  const text = lines.length > 0 ? lines.join('\n') : $('body').text().replace(/\s+/g, ' ').trim()
  return { title, text }
}

// ============================================================================
// Fetching (structured failures, no localized text)
// ============================================================================

/** Maximum duration of one fetch (including all manually followed redirects) */
export const FETCH_TIMEOUT_MS = 20_000
/** Maximum manual redirect hops (each hop re-runs the private-network check so a 302 to an internal host cannot slip through) */
const MAX_REDIRECTS = 5
/** Status codes treated as redirects */
const REDIRECT_STATUS_CODES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])
/** Response body limit (bytes): anything larger is rejected so big files are never read into memory */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
/** Content limit returned to the model (characters) */
export const MAX_CONTENT_CHARS = 24_000
/** Public UA: many sites reject an empty UA or an obviously scripted one */
export const WEB_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 RytenBenchWebTool/1.0'

/** Structured fetch failure reasons (localization is the caller's job) */
export type WebFetchFailure =
  | { code: 'invalid-url'; url: string }
  | { code: 'blocked-private'; host: string }
  | { code: 'request-failed'; url: string; message: string }
  | { code: 'http-status'; url: string; status: number; statusText: string }
  | { code: 'too-large'; url: string; limit: number }
  | { code: 'unsupported-type'; url: string; type: string }

/**
 * Minimal response shape the fetch loop needs. The global `Response` satisfies it structurally, and
 * the pinned `node:http(s)` transport below implements it without pulling in a dispatcher package.
 *
 * `arrayBuffer()` resolves to the **decoded** body: a transport normalizes `content-encoding` the way
 * the global `Response` does, so callers never see compressed bytes.
 */
export interface WebFetchResponse {
  readonly status: number
  readonly statusText: string
  readonly ok: boolean
  readonly headers: { get(name: string): string | null }
  readonly body: { cancel(): Promise<void> } | null
  arrayBuffer(): Promise<ArrayBuffer>
}

/** One request the fetch loop makes; tests replace it to stay offline */
export type WebFetchImplementation = (
  url: string,
  init: { redirect: 'manual'; signal: AbortSignal; headers: Record<string, string> }
) => Promise<WebFetchResponse>

export interface WebFetchOptions {
  /** Replace the HTTP transport (offline tests); production uses the pinned transport below */
  fetchImpl?: WebFetchImplementation
  /** For tests: allow local/internal addresses (denied by default to prevent SSRF) */
  allowPrivateHosts?: boolean
  /** For tests: replace DNS resolution */
  lookup?: (host: string) => Promise<string[]>
}

/**
 * Headers for every `web_fetch` request.
 *
 * `accept-encoding` advertises exactly the codings the pinned transport decodes (see
 * {@link decodeContentEncoding}); the transport also decodes brotli defensively because some origins
 * send it regardless of the request, and the old global-fetch transport decoded it as well.
 */
const FETCH_HEADERS: Record<string, string> = {
  'user-agent': WEB_USER_AGENT,
  accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.5',
  'accept-encoding': 'gzip, deflate'
}

export type WebFetchResult =
  | {
      ok: true
      /** Final URL (after following redirects) */
      url: string
      /** HTML <title>/og:title; empty for other types */
      title: string
      contentType: string
      /** Rendered model-readable body (already truncated) */
      content: string
      truncated: boolean
      total: number
    }
  | { ok: false; failure: WebFetchFailure }

/** Whether this is a content type the model can read */
export function isReadableContentType(contentType: string): boolean {
  if (contentType.startsWith('text/')) return true
  if (contentType === 'application/json' || contentType.endsWith('+json')) return true
  if (contentType === 'application/xml' || contentType === 'application/xhtml+xml') return true
  return false
}

/** Render the response body: HTML -> Markdown-style text; JSON -> indented; others as-is */
export function renderBody(contentType: string, body: string): string {
  if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
    return extractReadableHtml(body).text
  }
  if (contentType === 'application/json' || contentType.endsWith('+json')) {
    try {
      return JSON.stringify(JSON.parse(body), null, 2)
    } catch {
      return body
    }
  }
  return body
}

/**
 * Build the DNS `lookup` hook used for the real connection.
 *
 * It returns the addresses the SSRF guard already validated, so undici/Node cannot resolve the
 * hostname a second time (the DNS-rebinding TOCTOU: the guard used to resolve once and `fetch` then
 * re-resolved on its own). Valid all-address requests get the list; single-address sockets get the
 * first validated address. An empty list is a hard error (fail closed).
 */
export function createPinnedLookup(addresses: string[]): LookupFunction {
  const resolved: Array<{ address: string; family: number }> = addresses.map((address) => ({
    address,
    family: address.includes(':') ? 6 : 4
  }))
  return (_hostname, options, callback) => {
    if (resolved.length === 0) {
      const error: NodeJS.ErrnoException = new Error('No validated address available for this host')
      error.code = 'ENOTFOUND'
      callback(error, '')
      return
    }
    if (options.all) {
      callback(null, resolved)
      return
    }
    callback(null, resolved[0].address, resolved[0].family)
  }
}

/** Exact `ArrayBuffer` for a Buffer's visible bytes (a Buffer may be a view into a pooled allocation) */
function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  const copy = new Uint8Array(buffer.byteLength)
  copy.set(buffer)
  return copy.buffer
}

/** Read a Node response body, stopping at `MAX_RESPONSE_BYTES` (the caller reports `too-large`) */
async function readCappedBody(response: http.IncomingMessage): Promise<ArrayBuffer> {
  return await new Promise<ArrayBuffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    const finish = (): void => {
      resolve(toArrayBuffer(Buffer.concat(chunks)))
    }
    response.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      total += buffer.byteLength
      chunks.push(buffer)
      if (total > MAX_RESPONSE_BYTES) {
        response.removeAllListeners('data')
        response.removeAllListeners('end')
        response.destroy()
        finish()
      }
    })
    response.on('end', finish)
    response.on('error', reject)
  })
}

/**
 * Body-read failure that a transport adapter can raise; the fetch loop converts it into the matching
 * structured failure (`too-large` or `request-failed`) instead of leaking a raw throw.
 */
class WebResponseBodyError extends Error {
  readonly reason: 'too-large' | 'decode-failed'

  constructor(reason: 'too-large' | 'decode-failed', message: string) {
    super(message)
    this.name = 'WebResponseBodyError'
    this.reason = reason
  }
}

/** One capped zlib decode step */
type CappedDecoder = (body: Buffer) => Promise<Buffer>

/** Whether a zlib failure is the output cap rather than corrupted input */
function isOutputTooLarge(error: unknown): boolean {
  return error instanceof RangeError && (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
}

/** `zlib.gunzip` with the decoded size capped at {@link MAX_RESPONSE_BYTES} */
function gunzipCapped(body: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    gunzip(body, { maxOutputLength: MAX_RESPONSE_BYTES }, (error, decoded) => {
      if (error) reject(error)
      else resolve(decoded)
    })
  })
}

/** `zlib.inflate` (zlib-wrapped deflate) with the decoded size capped */
function inflateCapped(body: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    inflate(body, { maxOutputLength: MAX_RESPONSE_BYTES }, (error, decoded) => {
      if (error) reject(error)
      else resolve(decoded)
    })
  })
}

/** `zlib.inflateRaw` (raw deflate, no zlib wrapper) with the decoded size capped */
function inflateRawCapped(body: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    inflateRaw(body, { maxOutputLength: MAX_RESPONSE_BYTES }, (error, decoded) => {
      if (error) reject(error)
      else resolve(decoded)
    })
  })
}

/** `zlib.brotliDecompress` with the decoded size capped */
function brotliCapped(body: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    brotliDecompress(body, { maxOutputLength: MAX_RESPONSE_BYTES }, (error, decoded) => {
      if (error) reject(error)
      else resolve(decoded)
    })
  })
}

/** `deflate` coding: RFC 9110 says zlib-wrapped, but real servers also send raw deflate */
async function inflateDeflate(body: Buffer): Promise<Buffer> {
  try {
    return await inflateCapped(body)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'Z_DATA_ERROR' && code !== 'Z_BUF_ERROR') throw error
    return await inflateRawCapped(body)
  }
}

/**
 * Undo the response's `content-encoding` (review-fix-1 NEW-2).
 *
 * Only a decoded body is useful to the model: the old global-fetch transport sent
 * `accept-encoding: gzip, deflate` and decoded gzip/deflate/brotli transparently, while the pinned
 * transport initially returned compressed bytes to the UTF-8 renderer (mojibake). Body bytes are
 * already capped on the wire; the decoded size is capped as well because a small compressed payload
 * can expand past the memory budget (a compression bomb). Unknown codings fail readably rather than
 * returning binary garbage.
 */
async function decodeContentEncoding(
  body: ArrayBuffer,
  contentEncoding: string | null
): Promise<ArrayBuffer> {
  const codings = (contentEncoding ?? '')
    .split(',')
    .map((coding) => coding.trim().toLowerCase())
    .filter((coding) => coding !== '' && coding !== 'identity')
  // An empty body carries nothing to decode; zlib would reject an empty stream as truncated.
  if (codings.length === 0 || body.byteLength === 0) return body

  let decoded: Buffer = Buffer.from(body)
  // Codings are listed in the order they were applied, so undo them from the last one.
  for (const coding of [...codings].reverse()) {
    let decode: CappedDecoder
    if (coding === 'gzip' || coding === 'x-gzip') decode = gunzipCapped
    else if (coding === 'deflate') decode = inflateDeflate
    else if (coding === 'br') decode = brotliCapped
    else {
      throw new WebResponseBodyError(
        'decode-failed',
        `Unsupported content-encoding "${coding}"`
      )
    }
    try {
      decoded = await decode(decoded)
    } catch (error) {
      if (isOutputTooLarge(error)) {
        throw new WebResponseBodyError(
          'too-large',
          `Decoded response body exceeds ${MAX_RESPONSE_BYTES} bytes`
        )
      }
      const message = error instanceof Error ? error.message : String(error)
      throw new WebResponseBodyError(
        'decode-failed',
        `Failed to decode content-encoding "${coding}": ${message}`
      )
    }
  }
  return toArrayBuffer(decoded)
}

/**
 * `node:http(s)` response adapter that implements {@link WebFetchResponse}.
 *
 * Unlike the raw stream it wraps, the adapter returns the **decoded** body (gzip/deflate/brotli),
 * matching the global `Response` contract the fetch loop was written against.
 */
class PinnedHttpResponse implements WebFetchResponse {
  private readonly response: http.IncomingMessage

  constructor(response: http.IncomingMessage) {
    this.response = response
  }

  get status(): number {
    return this.response.statusCode ?? 0
  }

  get statusText(): string {
    return this.response.statusMessage ?? ''
  }

  get ok(): boolean {
    return this.status >= 200 && this.status < 300
  }

  get headers(): { get(name: string): string | null } {
    const response = this.response
    return {
      get: (name: string): string | null => {
        const value = response.headers[name.toLowerCase()]
        if (Array.isArray(value)) return value.join(', ')
        return value ?? null
      }
    }
  }

  get body(): { cancel(): Promise<void> } {
    const response = this.response
    return {
      cancel: async () => {
        response.destroy()
      }
    }
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const raw = await readCappedBody(this.response)
    // An over-cap raw body is rejected by the fetch loop (`too-large`); never spend memory decoding it.
    if (raw.byteLength > MAX_RESPONSE_BYTES) return raw
    return await decodeContentEncoding(raw, this.headers.get('content-encoding'))
  }
}

/**
 * Pinned HTTP(S) request: connect to one of the validated addresses while keeping the original
 * hostname for the Host header and TLS SNI/certificate verification.
 *
 * `node:http`/`node:https` accept a custom `lookup`, which is the no-new-dependency way to pin the
 * connection target. An empty address list throws (the guard must never hand over an unvalidated
 * host). The returned response decodes `content-encoding` like the global `Response` did.
 */
export async function pinnedFetch(
  rawUrl: string,
  addresses: string[],
  signal: AbortSignal,
  headers: Record<string, string>
): Promise<WebFetchResponse> {
  if (addresses.length === 0) {
    throw new Error('Refusing to connect: no validated address for the host')
  }
  const url = new URL(rawUrl)
  const requestOptions: http.RequestOptions = {
    method: 'GET',
    headers,
    signal,
    lookup: createPinnedLookup(addresses)
  }
  return await new Promise<WebFetchResponse>((resolve, reject) => {
    const onResponse = (response: http.IncomingMessage): void => {
      resolve(new PinnedHttpResponse(response))
    }
    const request =
      url.protocol === 'https:'
        ? https.request(url, requestOptions, onResponse)
        : http.request(url, requestOptions, onResponse)
    request.on('error', reject)
    request.end()
  })
}

/**
 * Resolve the host once and validate the *same* list that the connection will be pinned to.
 *
 * Failure is closed: a literal private host, a resolved private address, an empty resolver answer and
 * a resolver error all stop the request (the old code let a DNS failure defer to `fetch`, which then
 * resolved on its own — the DNS-rebinding window).
 */
async function resolvePublicAddresses(
  url: URL,
  options: WebFetchOptions
): Promise<{ failure: WebFetchFailure } | { addresses: string[] }> {
  const host = url.hostname
  if (!options.allowPrivateHosts && isPrivateHostname(host)) {
    return { failure: { code: 'blocked-private', host } }
  }
  // An IP literal needs no DNS: validating and pinning it directly keeps public IPv6 literal URLs
  // working (a bracketed literal would make `dns.lookup` fail and previously deferred to fetch).
  const literal = host.replace(/^\[|\]$/g, '')
  if (isIpLiteral(literal)) {
    return { addresses: [literal] }
  }
  let addresses: string[]
  try {
    addresses = options.lookup
      ? await options.lookup(host)
      : (await dns.lookup(host, { all: true })).map((entry) => entry.address)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      failure: {
        code: 'request-failed',
        url: url.toString(),
        message: `DNS resolution failed: ${message}`
      }
    }
  }
  if (addresses.length === 0) {
    return {
      failure: {
        code: 'request-failed',
        url: url.toString(),
        message: 'DNS resolution returned no address'
      }
    }
  }
  if (!options.allowPrivateHosts) {
    for (const address of addresses) {
      if (isPrivateIp(address)) {
        return { failure: { code: 'blocked-private', host: `${host} → ${address}` } }
      }
    }
  }
  return { addresses }
}

/**
 * Fetch one URL and return model-readable text.
 *
 * @param rawUrl absolute URL (http/https)
 * @param options test injection points (fetch / DNS / private-address allowlist)
 */
export async function fetchReadable(
  rawUrl: string,
  options: WebFetchOptions = {}
): Promise<WebFetchResult> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { ok: false, failure: { code: 'invalid-url', url: rawUrl } }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, failure: { code: 'invalid-url', url: rawUrl } }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  let response: WebFetchResponse
  let finalUrl = url
  try {
    // Follow redirects manually: fetch's redirect:'follow' validates the host only once before
    // starting, so a public page could 302 to http://127.0.0.1/ or cloud metadata and bypass the
    // SSRF guard. Here every hop re-resolves once, validates the answer and pins the connection to
    // the validated addresses, and the hop count and protocol are limited.
    for (let hop = 0; ; hop += 1) {
      if (hop > MAX_REDIRECTS) {
        return {
          ok: false,
          failure: {
            code: 'request-failed',
            url: rawUrl,
            message: `too many redirects (>${MAX_REDIRECTS})`
          }
        }
      }
      const resolved = await resolvePublicAddresses(finalUrl, options)
      if ('failure' in resolved) return { ok: false, failure: resolved.failure }

      const requestInit = {
        redirect: 'manual' as const,
        signal: controller.signal,
        headers: FETCH_HEADERS
      }
      response = options.fetchImpl
        ? await options.fetchImpl(finalUrl.toString(), requestInit)
        : await pinnedFetch(
            finalUrl.toString(),
            resolved.addresses,
            controller.signal,
            FETCH_HEADERS
          )
      if (!REDIRECT_STATUS_CODES.has(response.status)) break
      const location = response.headers.get('location')
      if (!location) break
      // The redirect body is no longer needed: cancel it explicitly to avoid holding the connection
      await response.body?.cancel().catch(() => undefined)
      let next: URL
      try {
        next = new URL(location, finalUrl)
      } catch {
        return { ok: false, failure: { code: 'invalid-url', url: rawUrl } }
      }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        return { ok: false, failure: { code: 'invalid-url', url: next.toString() } }
      }
      finalUrl = next
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, failure: { code: 'request-failed', url: rawUrl, message } }
  } finally {
    clearTimeout(timer)
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return {
      ok: false,
      failure: {
        code: 'http-status',
        url: rawUrl,
        status: response.status,
        statusText: response.statusText
      }
    }
  }

  const declaredLength = Number(response.headers.get('content-length') ?? 0)
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined)
    return { ok: false, failure: { code: 'too-large', url: rawUrl, limit: MAX_RESPONSE_BYTES } }
  }

  let buffer: Buffer
  try {
    buffer = Buffer.from(await response.arrayBuffer())
  } catch (error) {
    if (error instanceof WebResponseBodyError) {
      if (error.reason === 'too-large') {
        return { ok: false, failure: { code: 'too-large', url: rawUrl, limit: MAX_RESPONSE_BYTES } }
      }
      return { ok: false, failure: { code: 'request-failed', url: rawUrl, message: error.message } }
    }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, failure: { code: 'request-failed', url: rawUrl, message } }
  }
  if (buffer.byteLength > MAX_RESPONSE_BYTES) {
    return { ok: false, failure: { code: 'too-large', url: rawUrl, limit: MAX_RESPONSE_BYTES } }
  }

  const raw = buffer.toString('utf8')
  const contentType = guessContentType(response.headers.get('content-type'), raw)
  if (!isReadableContentType(contentType)) {
    return { ok: false, failure: { code: 'unsupported-type', url: rawUrl, type: contentType } }
  }

  const title =
    contentType === 'text/html' || contentType === 'application/xhtml+xml'
      ? extractReadableHtml(raw).title
      : ''
  const rendered = renderBody(contentType, raw)
  const clipped = truncateText(rendered, MAX_CONTENT_CHARS)

  return {
    ok: true,
    url: finalUrl.toString(),
    title,
    contentType,
    content: clipped.text,
    truncated: clipped.truncated,
    total: clipped.total
  }
}
