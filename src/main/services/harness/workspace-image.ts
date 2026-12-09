/**
 * Workspace image resolution for Markdown rendering.
 *
 * Why this exists: assistant replies often reference a screenshot that was saved into the
 * conversation's workspace with a short path (`shot.png`, `./shots/a.png`, `/shot.png`, or an
 * absolute path). The chat body is rendered by the app, not by a file-server, so a root-relative
 * `/shot.png` resolves against the renderer's own origin (`file:///D:/shot.png` in a packaged
 * build) and the image is simply missing. The renderer asks this module (through the
 * `harness:workspace-read-image` channel) to resolve such a path **inside the active workspace**
 * and hand back a data URL, which the CSP already permits.
 *
 * The module is deliberately Electron-free so the path rules can be unit-tested under plain Node.
 */
import { isAbsolute, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_IMAGE_BYTES,
  sniffImageMime,
  type ImageMimeType
} from '../../runtime/harness/image-tool.ts'

/** Same 10 MB ceiling as `read_image`: one Markdown image must not stuff a data URL into every re-render. */
export const MAX_WORKSPACE_IMAGE_BYTES = MAX_IMAGE_BYTES

/** Strip a query/fragment and decode percent escapes; a malformed escape keeps the raw text. */
function cleanPathText(value: string): string {
  const withoutQuery = value.replace(/[?#].*$/, '')
  try {
    return decodeURIComponent(withoutQuery)
  } catch {
    return withoutQuery
  }
}

/**
 * Map a Markdown image `src` to a path that can be checked against the workspace.
 *
 * - `file://` URLs become filesystem paths;
 * - absolute paths (`D:\...`, `\\server\share\...`) stay absolute;
 * - a **single** leading separator is the Markdown root-relative form and maps to the workspace
 *   root on purpose: `/shot.png` in an assistant reply means "the file at the workspace root", not
 *   the drive/filesystem root;
 * - everything else is workspace-relative.
 *
 * Returns `null` for empty input. The caller still has to enforce the workspace boundary.
 */
export function resolveWorkspaceImagePath(input: unknown, workspaceRoot: string): string | null {
  if (typeof input !== 'string') return null
  const raw = cleanPathText(input.trim())
  if (!raw) return null
  let candidate = raw
  if (/^file:/i.test(candidate)) {
    try {
      candidate = fileURLToPath(candidate)
    } catch {
      return null
    }
  }
  // A single leading separator is the Markdown "root-relative" form (`/shot.png`). In a chat reply
  // it names the workspace root; it must not be handed to `isAbsolute`, which on Windows would
  // turn it into `\shot.png` (drive-relative) and on POSIX into `/shot.png` (the real filesystem
  // root). Absolute POSIX paths remain expressible as `file:///...`.
  const rootRelative =
    candidate.startsWith('/') || (candidate.startsWith('\\') && !candidate.startsWith('\\\\'))
  if (rootRelative) {
    if (!workspaceRoot) return null
    return resolve(workspaceRoot, candidate.replace(/^[/\\]+/, ''))
  }
  if (isAbsolute(candidate)) return normalize(candidate)
  if (!workspaceRoot) return null
  return resolve(workspaceRoot, candidate)
}

/**
 * Sniff the bytes and build a data URL.
 *
 * The extension is never trusted: a `.png` that is actually HTML (or an SVG with a script) must not
 * be inlined. Only the four raster formats `read_image` accepts are allowed, and the size ceiling
 * is enforced again here in case the file grew between `stat` and `readFile`.
 */
export function workspaceImageDataUrl(
  bytes: Buffer
): { dataUrl: string; mimeType: ImageMimeType; bytes: number } | null {
  if (!bytes || bytes.length === 0 || bytes.length > MAX_WORKSPACE_IMAGE_BYTES) return null
  const mimeType = sniffImageMime(bytes)
  if (!mimeType) return null
  return {
    dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`,
    mimeType,
    bytes: bytes.length
  }
}
