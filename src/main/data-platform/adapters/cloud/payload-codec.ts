/**
 * Wire-only payload codec: compresses a large canonical payload before it is sealed.
 *
 * ## Why the compression lives here
 *
 * `plugins.state` (and a few other datasets) can carry a whole entity snapshot in one payload, and
 * the account server accepts at most 1 MiB of base64 wire payload per change (see
 * `MAX_PAYLOAD_BYTES` in the server's `/v1/data` contract). The vault envelope and the transport's
 * own base64 encoding both grow the bytes again, so a JSON snapshot of roughly 0.55 MiB already
 * cannot be pushed. Compressing a highly repetitive JSON snapshot shrinks it by an order of
 * magnitude and keeps the whole entity in one entity payload, so the dataset — the canonical
 * payload, its hash and the backup/outbox bytes — stays uncompressed and byte-identical.
 *
 * ## Format
 *
 * The codec is applied by `EncryptedCloudTransport` **before** sealing, so the cipher encrypts one
 * opaque string either way and the AAD/hash contract does not change:
 *
 * - a payload whose UTF-8 length is below {@link PAYLOAD_COMPRESSION_THRESHOLD_BYTES} is returned
 *   unchanged, byte for byte (this keeps old records and the common small payload on the wire
 *   exactly as before);
 * - a larger payload becomes `gz1:` followed by the standard base64 of a deterministic gzip stream
 *   (fixed level, no filename, zero mtime), so the same input always produces the same marker and
 *   the server still stores a single opaque value. When gzip would produce a **larger wire form**
 *   (incompressible data), the raw payload is kept instead: wire compression must never turn a
 *   payload that fits the server cap into one that does not. The comparison is made on **UTF-8
 *   bytes**, not on string lengths: the marker is pure ASCII (one byte per character) while the raw
 *   payload can be up to three bytes per character, so a multibyte payload can be smaller on the
 *   wire after gzip even when the marker string is longer than the raw string.
 *
 * On the way in, {@link decodePayloadFromWire} detects the marker and gunzips it back to the exact
 * original string. Decoding is deliberately strict: an unknown marker version (or a marker that is
 * not a valid gzip stream) is a non-retryable `server` data error, never silently treated as
 * plaintext, and the decompressed size is bounded by {@link MAX_DECOMPRESSED_PAYLOAD_BYTES} so a
 * malicious account cannot turn a small stored payload into a decompression bomb.
 *
 * Marker collision: every dataset payload is canonical JSON (`canonicalJson`), which always starts
 * with a JSON token (`{`, `[`, `"`, a digit, `-`, `t`, `f` or `n`) and never with the ASCII letter
 * `g`, so a raw payload can never be mistaken for a marker.
 */
import { constants, gunzipSync, gzipSync } from 'node:zlib'

/** Payloads at or above this UTF-8 size are gzip-compressed for the wire (16 KiB). */
export const PAYLOAD_COMPRESSION_THRESHOLD_BYTES = 16 * 1024

/**
 * Hard upper bound on a decompressed payload (64 MiB).
 *
 * A plugin snapshot is normally a few MiB at most; anything this large is either a decompression
 * bomb from a hostile account or a corrupted row, and both must fail closed instead of exhausting
 * memory.
 */
export const MAX_DECOMPRESSED_PAYLOAD_BYTES = 64 * 1024 * 1024

/** Marker prefix of the gzip wire format; the trailing digit is its version. */
export const COMPRESSED_PAYLOAD_PREFIX = 'gz1:'

/** Matches any versioned marker, so an unknown version can be reported instead of skipped. */
const MARKER_RE = /^gz(\d+):/

/** Compression level used for the wire format. Fixed so the same payload compresses identically. */
const GZIP_LEVEL = constants.Z_BEST_COMPRESSION

export type PayloadCodecErrorCode = 'unknown-marker' | 'corrupt' | 'decompressed-too-large'

/**
 * A wire payload could not be decoded.
 *
 * The transport maps this to a non-retryable `CloudTransportError('server')`: corrupted or hostile
 * account data must fail closed and must not be retried forever.
 */
export class PayloadCodecError extends Error {
  readonly code: PayloadCodecErrorCode

  constructor(code: PayloadCodecErrorCode, message: string) {
    super(message)
    this.name = 'PayloadCodecError'
    this.code = code
  }
}

/**
 * Encodes one plaintext payload for the wire.
 *
 * Below the threshold the exact input string is returned; above it the deterministic gzip marker is
 * returned, unless gzip would make the payload **larger on the wire** (incompressible data, for
 * example a snapshot that embeds a base64 blob) — then the raw payload is kept, so wire compression
 * can never turn a payload that fits the server cap into one that does not. The decision compares
 * UTF-8 byte lengths, which is what the account server counts: a wide payload whose gzip form is
 * smaller in bytes must be compressed even when its marker string is longer than the raw string
 * (DATA-01: comparing UTF-16 string lengths kept large CJK snapshots raw and stalled them as
 * `payload-too-large`). The result is always valid UTF-8.
 */
export function encodePayloadForWire(payload: string): string {
  if (typeof payload !== 'string') {
    throw new TypeError('A sync payload must be a string')
  }
  if (Buffer.byteLength(payload, 'utf8') < PAYLOAD_COMPRESSION_THRESHOLD_BYTES) return payload
  // Deterministic output: a fixed level, and Node's gzipSync without `filename`/`mtime` writes a
  // zero timestamp and no filename, so the same input always produces the same marker. The client
  // that wrote a payload is the only writer of its gzip stream; determinism keeps retries
  // byte-comparable.
  const compressed = gzipSync(Buffer.from(payload, 'utf8'), { level: GZIP_LEVEL })
  const marker = `${COMPRESSED_PAYLOAD_PREFIX}${compressed.toString('base64')}`
  return Buffer.byteLength(marker, 'utf8') < Buffer.byteLength(payload, 'utf8') ? marker : payload
}

/**
 * Decodes one wire payload back to the exact plaintext it was encoded from.
 *
 * A string without a marker is returned unchanged. An unknown marker version or an invalid gzip
 * body throws {@link PayloadCodecError}; a decompressed payload above
 * {@link MAX_DECOMPRESSED_PAYLOAD_BYTES} is refused as `decompressed-too-large`.
 */
export function decodePayloadFromWire(payload: string): string {
  if (typeof payload !== 'string') {
    throw new PayloadCodecError('corrupt', 'A sync payload must be a string')
  }
  const match = MARKER_RE.exec(payload)
  if (match === null) return payload
  const marker = `gz${match[1]}:`
  if (marker !== COMPRESSED_PAYLOAD_PREFIX) {
    throw new PayloadCodecError(
      'unknown-marker',
      `Unsupported sync payload compression marker "${marker}" (this build understands ` +
        `"${COMPRESSED_PAYLOAD_PREFIX}")`
    )
  }
  const body = payload.slice(marker.length)
  if (body.length === 0) {
    throw new PayloadCodecError('corrupt', 'The compressed sync payload is empty')
  }
  const compressed = Buffer.from(body, 'base64')
  if (compressed.length === 0) {
    throw new PayloadCodecError('corrupt', 'The compressed sync payload is not valid base64')
  }
  let plaintext: Buffer
  try {
    // `maxOutputLength` makes zlib abort while inflating, so the bomb never fully materialises.
    plaintext = gunzipSync(compressed, { maxOutputLength: MAX_DECOMPRESSED_PAYLOAD_BYTES })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ERR_BUFFER_TOO_LARGE') {
      throw new PayloadCodecError(
        'decompressed-too-large',
        `The compressed sync payload expands beyond ${MAX_DECOMPRESSED_PAYLOAD_BYTES} bytes`
      )
    }
    throw new PayloadCodecError(
      'corrupt',
      `The compressed sync payload is not a valid gzip stream: ${errorMessage(error)}`
    )
  }
  return plaintext.toString('utf8')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
