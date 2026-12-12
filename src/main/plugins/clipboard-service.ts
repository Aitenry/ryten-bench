import { clipboard, ClipboardItem, nativeImage } from 'electron'
import {
  CLIPBOARD_READ_PERMISSION,
  CLIPBOARD_WRITE_PERMISSION,
  hasClipboardPermission,
  parseImageDataUrl,
  type PluginClipboardApi,
  type PluginClipboardImage,
  type PluginClipboardImageInput,
  type PluginClipboardWriteTextOptions
} from '../../shared/plugin/clipboard'

/**
 * Host implementation of the abstract clipboard capability (`ctx.clipboard`).
 *
 * Built against Electron 44's **asynchronous MIME clipboard**: `read()`/`write()` with
 * `ClipboardItem` + `Blob`, `readText`/`writeText`/`has`/`clear`. The legacy synchronous API
 * (`readImage`, `writeImage`, `readBuffer`, `availableFormats`) no longer exists — that is exactly
 * what made plugins believe the host clipboard was "reduced" and fall back to renderer APIs that
 * this host denies.
 *
 * Images are normalized to PNG (the only image MIME the async clipboard reliably supports on
 * Windows); other formats go through `nativeImage`. Errors are thrown with an actionable message —
 * a clipboard failure is never silently swallowed here (plugins decide how to surface it).
 */

/** Upper bound for a single clipboard image (guards against a plugin writing a huge buffer) */
export const MAX_CLIPBOARD_IMAGE_BYTES = 64 * 1024 * 1024

/** Throw the same actionable message for every missing permission */
function assertPermission(
  pluginId: string,
  permissions: readonly string[] | undefined,
  permission: string
): void {
  if (hasClipboardPermission(permissions, permission)) return
  throw new Error(
    `Plugin '${pluginId}' lacks the ${permission} permission: declare "${permission}" in plugin.json's permissions to use the matching ctx.clipboard method`
  )
}

/** Convert arbitrary image bytes/MIME to PNG (the format the async clipboard writes reliably) */
function toPngBytes(bytes: Uint8Array, mime: string | undefined): Buffer {
  const buffer = Buffer.from(bytes)
  if (!buffer.length) throw new Error('Image data is empty')
  if (buffer.length > MAX_CLIPBOARD_IMAGE_BYTES) {
    throw new Error(
      `Image is too large (${Math.round(buffer.length / 1024 / 1024)}MB > ${MAX_CLIPBOARD_IMAGE_BYTES / 1024 / 1024}MB)`
    )
  }
  if ((mime ?? '').toLowerCase() === 'image/png' || buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return buffer
  }
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) throw new Error(`Unsupported image format: ${mime || 'unknown'}`)
  const png = image.toPNG()
  if (!png.length) throw new Error('Failed to convert the image to PNG')
  return png
}

/** PNG file signature (`\x89PNG\r\n\x1a\n`) */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Wrap PNG bytes as a `ClipboardItem` blob for `clipboard.write([...])` */
function pngBlob(png: Buffer): Blob {
  // Copy into a plain ArrayBuffer-backed view: a Node Buffer is backed by `ArrayBufferLike` and is
  // not accepted as a `BlobPart` by the DOM typings.
  const copy = new Uint8Array(png.byteLength)
  copy.set(png)
  return new Blob([copy.buffer], { type: 'image/png' })
}

function pngClipboardItem(png: Buffer): ClipboardItem {
  return new ClipboardItem({ 'image/png': pngBlob(png) })
}

/**
 * Create the clipboard capability for one plugin (the manifest permissions are captured once, so
 * a disable/enable cycle re-creates it with the current manifest).
 */
export function createPluginClipboard(
  pluginId: string,
  permissions: readonly string[] | undefined
): PluginClipboardApi {
  return {
    async readText(): Promise<string> {
      assertPermission(pluginId, permissions, CLIPBOARD_READ_PERMISSION)
      return clipboard.readText()
    },

    async writeText(text: string, options?: PluginClipboardWriteTextOptions): Promise<void> {
      assertPermission(pluginId, permissions, CLIPBOARD_WRITE_PERMISSION)
      const plain = typeof text === 'string' ? text : String(text ?? '')
      const html =
        typeof options?.html === 'string' && options.html.length > 0 ? options.html : null
      await clipboard.write([
        new ClipboardItem(
          html ? { 'text/plain': plain, 'text/html': html } : { 'text/plain': plain }
        )
      ])
    },

    async readImage(): Promise<PluginClipboardImage | null> {
      assertPermission(pluginId, permissions, CLIPBOARD_READ_PERMISSION)
      const items = await clipboard.read()
      for (const item of items) {
        const imageType = item.types.find((type) => type.startsWith('image/'))
        if (!imageType) continue
        const blob = (await item.getType(imageType)) as Blob
        const bytes = Buffer.from(await blob.arrayBuffer())
        if (!bytes.length) continue
        if (imageType === 'image/png') return { mime: 'image/png', bytes }
        const converted = nativeImage.createFromBuffer(bytes)
        if (converted.isEmpty()) continue
        return { mime: 'image/png', bytes: converted.toPNG() }
      }
      return null
    },

    async writeImage(input: PluginClipboardImageInput): Promise<void> {
      assertPermission(pluginId, permissions, CLIPBOARD_WRITE_PERMISSION)
      if (!input || typeof input !== 'object')
        throw new Error('writeImage requires { bytes } or { dataUrl }')
      let mime = input.mime
      let bytes = input.bytes
      if (!bytes && input.dataUrl) {
        const parsed = parseImageDataUrl(input.dataUrl)
        if (!parsed) throw new Error('writeImage could not parse the dataUrl')
        mime = mime ?? parsed.mime
        bytes = parsed.bytes
      }
      if (!bytes || bytes.length === 0)
        throw new Error('writeImage is missing image bytes (bytes / dataUrl)')
      await clipboard.write([pngClipboardItem(toPngBytes(bytes, mime))])
    },

    async hasImage(): Promise<boolean> {
      assertPermission(pluginId, permissions, CLIPBOARD_READ_PERMISSION)
      return clipboard.has('image/png')
    },

    async clear(): Promise<void> {
      assertPermission(pluginId, permissions, CLIPBOARD_WRITE_PERMISSION)
      clipboard.clear()
    }
  }
}
