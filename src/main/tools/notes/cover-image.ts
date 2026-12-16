/**
 * Pure cover-image input normalization for the library AI tools.
 *
 * Models generate covers themselves and pass the result as `cover`. Accepted forms:
 * - raw SVG markup (recommended: a clean 12:5 cover authored directly by the model);
 * - an image data URL (PNG/JPEG/WebP/GIF/SVG);
 * - a local image file path (absolute, `file://`, `~/...`, or relative to the process cwd).
 * Every cover must use the shared 12:5 canvas (recommended 1200×500) with all content inside it.
 *
 * The output is always a canonical image data URL ready for the `images` table. Error codes are
 * returned instead of localized strings so this module stays pure and testable offline; the
 * `materials-cover.ts` wrapper maps them to tool result messages.
 */
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  COVER_ASPECT,
  COVER_ASPECT_TOLERANCE,
  COVER_HEIGHT,
  COVER_WIDTH
} from '../../../shared/cover'
import { imageDimensions, sniffImageMime, type ImageMimeType } from '../../runtime/harness/image-tool'

export { COVER_ASPECT, COVER_HEIGHT, COVER_WIDTH }

/** Maximum accepted cover image size (bytes, after decoding). */
export const MAX_COVER_BYTES = 5 * 1024 * 1024
export const MAX_COVER_MB = Math.round(MAX_COVER_BYTES / (1024 * 1024))

export type CoverErrorCode =
  | 'required'
  | 'empty'
  | 'invalid-format'
  | 'invalid-svg'
  | 'invalid-aspect'
  | 'file-not-found'
  | 'unsupported-url'
  | 'too-large'

export type CoverImageResult =
  | { ok: true; provided: false }
  | { ok: true; provided: true; dataUrl: string | null }
  | { ok: false; code: CoverErrorCode; path?: string }

const RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const DATA_URL_PATTERN = /^data:(image\/[a-z0-9.+-]+)((?:;[^,]*)?),([\s\S]*)$/i

function failure(code: CoverErrorCode, filePath?: string): CoverImageResult {
  return filePath === undefined ? { ok: false, code } : { ok: false, code, path: filePath }
}

function stripXmlPreamble(input: string): string {
  return input
    .replace(/^\uFEFF/, '')
    .replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, '')
    .trim()
}

function aspectMatches(width: number, height: number): boolean {
  if (!(width > 0 && height > 0)) return false
  return Math.abs(width / height - COVER_ASPECT) / COVER_ASPECT <= COVER_ASPECT_TOLERANCE
}

function validateRaster(bytes: Buffer, mime: ImageMimeType): CoverImageResult | null {
  const dimensions = imageDimensions(bytes, mime)
  if (!dimensions) return failure('invalid-format')
  if (!aspectMatches(dimensions.width, dimensions.height)) return failure('invalid-aspect')
  return null
}

function parseSvgLength(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed.endsWith('%')) return undefined
  const match = /^([0-9]*\.?[0-9]+)(?:px)?$/i.exec(trimmed)
  if (!match) return undefined
  const parsed = Number(match[1])
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function svgCanvasMatches(svg: string): boolean {
  const openTag = /^<svg\b([^>]*)>/i.exec(svg)?.[1]
  if (openTag === undefined) return false
  const attributes = new Map<string, string>()
  const attributePattern = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  for (let match = attributePattern.exec(openTag); match; match = attributePattern.exec(openTag)) {
    attributes.set(match[1].toLowerCase(), match[2] ?? match[3] ?? '')
  }
  const widthAttr = attributes.get('width')
  const heightAttr = attributes.get('height')
  const width = parseSvgLength(widthAttr)
  const height = parseSvgLength(heightAttr)
  if (width !== undefined && height !== undefined) {
    if (!aspectMatches(width, height)) return false
  } else if (widthAttr !== undefined || heightAttr !== undefined) {
    // One-sided or non-pixel dimensions are only acceptable when a valid viewBox carries the ratio.
    if (attributes.get('viewbox') === undefined) return false
  }
  const viewBox = attributes.get('viewbox')
  if (viewBox !== undefined) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number)
    if (
      parts.length !== 4 ||
      parts.some((part) => !Number.isFinite(part)) ||
      parts[2] <= 0 ||
      parts[3] <= 0 ||
      !aspectMatches(parts[2], parts[3])
    ) {
      return false
    }
  }
  return widthAttr !== undefined || heightAttr !== undefined || viewBox !== undefined
}

function validateSvg(
  input: string
): { ok: true; svg: string } | { ok: false; code: 'invalid-svg' | 'invalid-aspect' } {
  const svg = stripXmlPreamble(input)
  if (!/^<svg(?:\s|>)/i.test(svg) || !/<\/svg>\s*$/i.test(svg)) {
    return { ok: false, code: 'invalid-svg' }
  }
  if (/<script\b|<foreignObject\b|\son[a-z]+\s*=|javascript:/i.test(svg)) {
    return { ok: false, code: 'invalid-svg' }
  }
  if (!svgCanvasMatches(svg)) return { ok: false, code: 'invalid-aspect' }
  return { ok: true, svg }
}

function normalizeSvg(input: string): CoverImageResult {
  const checked = validateSvg(input)
  if (!checked.ok) return failure(checked.code)
  if (Buffer.byteLength(checked.svg, 'utf8') > MAX_COVER_BYTES) return failure('too-large')
  return {
    ok: true,
    provided: true,
    dataUrl: `data:image/svg+xml;base64,${Buffer.from(checked.svg, 'utf8').toString('base64')}`
  }
}

function decodeBase64Strict(body: string): Buffer | null {
  const compact = body.replace(/\s+/g, '')
  if (!compact) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null
  if (compact.length % 4 === 1) return null
  return Buffer.from(compact, 'base64')
}

function normalizeDataUrl(raw: string): CoverImageResult {
  const match = DATA_URL_PATTERN.exec(raw)
  if (!match) return failure('invalid-format')
  let mime = match[1].toLowerCase()
  if (mime === 'image/jpg') mime = 'image/jpeg'
  const params = match[2] ?? ''
  const body = match[3] ?? ''
  const isBase64 = /;base64(?:;|$)/i.test(params)
  if (mime === 'image/svg+xml') {
    let svgText: string
    if (isBase64) {
      const bytes = decodeBase64Strict(body)
      if (!bytes) return failure('invalid-format')
      if (bytes.length > MAX_COVER_BYTES) return failure('too-large')
      svgText = bytes.toString('utf8')
    } else {
      try {
        svgText = decodeURIComponent(body)
      } catch {
        return failure('invalid-format')
      }
      if (Buffer.byteLength(svgText, 'utf8') > MAX_COVER_BYTES) return failure('too-large')
    }
    return normalizeSvg(svgText)
  }
  if (!RASTER_MIMES.has(mime) || !isBase64) return failure('invalid-format')
  if (raw.length > MAX_COVER_BYTES * 2 + 1024) return failure('too-large')
  const bytes = decodeBase64Strict(body)
  if (!bytes || bytes.length === 0) return failure('invalid-format')
  if (bytes.length > MAX_COVER_BYTES) return failure('too-large')
  const sniffed = sniffImageMime(bytes)
  if (!sniffed) return failure('invalid-format')
  const aspectError = validateRaster(bytes, sniffed)
  if (aspectError) return aspectError
  return {
    ok: true,
    provided: true,
    dataUrl: `data:${sniffed};base64,${bytes.toString('base64')}`
  }
}

function expandPath(raw: string): string | null {
  let value = raw
  if (/^file:\/\//i.test(value)) {
    try {
      value = fileURLToPath(value)
    } catch {
      return null
    }
  }
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    value = path.join(os.homedir(), value.slice(1))
  }
  return path.isAbsolute(value) ? value : path.resolve(process.cwd(), value)
}

async function normalizeFilePath(raw: string): Promise<CoverImageResult> {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^file:\/\//i.test(raw)) {
    return failure('unsupported-url')
  }
  const resolved = expandPath(raw)
  if (!resolved) return failure('invalid-format')
  let stat: Awaited<ReturnType<typeof fs.stat>>
  try {
    stat = await fs.stat(resolved)
  } catch {
    return failure('file-not-found', raw)
  }
  if (!stat.isFile()) return failure('file-not-found', raw)
  if (stat.size > MAX_COVER_BYTES) return failure('too-large')
  let bytes: Buffer
  try {
    bytes = await fs.readFile(resolved)
  } catch {
    return failure('file-not-found', raw)
  }
  if (bytes.length === 0) return failure('invalid-format')
  if (bytes.length > MAX_COVER_BYTES) return failure('too-large')
  const sniffed = sniffImageMime(bytes)
  if (sniffed) {
    const aspectError = validateRaster(bytes, sniffed)
    if (aspectError) return aspectError
    return {
      ok: true,
      provided: true,
      dataUrl: `data:${sniffed};base64,${bytes.toString('base64')}`
    }
  }
  const text = bytes.toString('utf8')
  if (/<svg(?:\s|>)/i.test(text)) return normalizeSvg(text)
  return failure('invalid-format')
}

/**
 * Normalize a model-supplied cover value.
 *
 * `undefined` → not provided (allowed unless `required`); `null` → clear an existing cover
 * (allowed unless `required`); string → SVG markup, image data URL, or local file path.
 */
export async function normalizeCoverInput(
  raw: string | null | undefined,
  options: { required?: boolean } = {}
): Promise<CoverImageResult> {
  if (raw === undefined || raw === null) {
    if (options.required) return failure('required')
    if (raw === null) return { ok: true, provided: true, dataUrl: null }
    return { ok: true, provided: false }
  }
  if (typeof raw !== 'string') return failure('invalid-format')
  const value = raw.trim()
  if (!value) return options.required ? failure('required') : failure('empty')
  if (/^<(?:\?xml|svg)/i.test(value)) return normalizeSvg(value)
  if (/^data:/i.test(value)) return normalizeDataUrl(value)
  return normalizeFilePath(value)
}
