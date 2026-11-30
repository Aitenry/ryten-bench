/**
 * Abstract clipboard capability exposed to plugins by the host.
 *
 * Why plugins should not use `electron.clipboard` (or `navigator.clipboard`) directly:
 * - Electron 44 replaced the old synchronous clipboard API with an **asynchronous MIME API**
 *   (`read`/`write`/`readText`/`writeText`/`has`/`clear` + `ClipboardItem`); `readImage`,
 *   `writeImage`, `readBuffer`, `availableFormats` no longer exist. A plugin built against the old
 *   API believes the "host bridge is reduced" and every image path silently fails (measured
 *   2026-11-30 with the clip-nest plugin on Electron 44.1.1).
 * - Renderer `navigator.clipboard.write*` is gated by the host's page-permission policy: allowing
 *   only `clipboard-sanitized-write` is not enough in Electron 44 — the write path asks for the
 *   `clipboard-read` permission, so plugin UI copy buttons fail with "Write permission denied".
 *
 * The host therefore offers one stable, documented capability (`ctx.clipboard`) implemented in the
 * **main process** against the current Electron API: plain text + HTML, and images normalized to
 * PNG (the only image MIME the async clipboard reliably supports on Windows). Plugins should use
 * it instead of reaching for platform APIs; the host keeps the implementation up to date.
 *
 * Permission model: reading clipboard contents is sensitive, so it is declared and enforced
 * (`plugin.json` → `permissions`):
 * - `clipboard-read`: `readText`, `readImage`, `hasImage`
 * - `clipboard-write`: `writeText`, `writeImage`, `clear`
 */

/** One image read from / written to the OS clipboard (PNG bytes; the host normalizes other formats) */
export interface PluginClipboardImage {
  /** MIME type of the returned bytes (always `image/png` from `readImage`) */
  mime: string
  /** Raw image bytes (a PNG payload; main-process plugins can hand them to sharp/nativeImage/etc.) */
  bytes: Uint8Array
}

/** Input of `clipboard.writeImage` */
export interface PluginClipboardImageInput {
  /** Original MIME type (`image/png` is written as-is; other formats are converted to PNG by the host) */
  mime?: string
  /** Raw bytes (required unless `dataUrl` is given) */
  bytes?: Uint8Array
  /** `data:` URL alternative (convenient for renderer-captured images) */
  dataUrl?: string
}

/** Plain-text write options (HTML flavour keeps formatting when pasting into rich editors) */
export interface PluginClipboardWriteTextOptions {
  html?: string
}

/** Clipboard capability available on the main-process plugin context (`ctx.clipboard`) */
export interface PluginClipboardApi {
  /** Read plain text ('' when the clipboard holds no text) — requires `clipboard-read` */
  readText(): Promise<string>
  /** Write plain text (optionally with an HTML flavour) — requires `clipboard-write` */
  writeText(text: string, options?: PluginClipboardWriteTextOptions): Promise<void>
  /** Read an image (normalized to PNG) or null — requires `clipboard-read` */
  readImage(): Promise<PluginClipboardImage | null>
  /** Write an image; the host converts it to PNG — requires `clipboard-write` */
  writeImage(input: PluginClipboardImageInput): Promise<void>
  /** Whether the clipboard currently holds an image — requires `clipboard-read` */
  hasImage(): Promise<boolean>
  /** Clear the clipboard — requires `clipboard-write` */
  clear(): Promise<void>
}

/** Permission that guards clipboard reads (`plugin.json.permissions`) */
export const CLIPBOARD_READ_PERMISSION = 'clipboard-read'
/** Permission that guards clipboard writes (`plugin.json.permissions`) */
export const CLIPBOARD_WRITE_PERMISSION = 'clipboard-write'

/** Whether the plugin manifest declares `permission` */
export function hasClipboardPermission(
  permissions: readonly string[] | undefined,
  permission: string
): boolean {
  return Array.isArray(permissions) && permissions.includes(permission)
}

/**
 * Parse a `data:` URL into its MIME type and bytes (pure; used by the host clipboard adapter and
 * unit-tested offline). Returns null for malformed URLs / unsupported encodings.
 */
export function parseImageDataUrl(
  dataUrl: string
): { mime: string; bytes: Uint8Array } | null {
  if (typeof dataUrl !== 'string') return null
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl)
  if (!match) return null
  const mime = (match[1] ?? '').trim().toLowerCase() || 'application/octet-stream'
  const payload = match[3] ?? ''
  try {
    if (match[2]) {
      const binary = typeof atob === 'function' ? atob(payload) : ''
      if (!binary) return null
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      return { mime, bytes }
    }
    return { mime, bytes: new TextEncoder().encode(payload) }
  } catch {
    return null
  }
}
