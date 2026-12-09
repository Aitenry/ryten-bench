/**
 * Which Markdown image `src` values are "workspace paths" worth asking the main process to read.
 *
 * Kept separate from the component so the rule is unit-testable and so a plain web image keeps its
 * normal `<img src>` behaviour (the resolver must not turn every URL into an IPC call).
 *
 * Recognised:
 * - `file:///D:/workspace/shot.png` - an absolute file URL;
 * - `D:\workspace\shot.png` / `\\server\share\shot.png` - an absolute OS path;
 * - `/shot.png` - root-relative, deliberately treated as **workspace-relative** (the assistant
 *   writes this meaning "a file at the workspace root"; in a packaged app it would otherwise mean
 *   the drive root);
 * - `shot.png`, `./shots/a.png`, `shots/a.png` - relative to the workspace.
 *
 * Everything else (`data:`, `blob:`, `http(s):`, `plugin:`, anchors, …) is left alone.
 */

/** Raster formats the main-process reader accepts (magic bytes are still the final authority). */
const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i

/** Schemes that must never be routed through the workspace reader. */
const EXTERNAL_SCHEME = /^(?:data|blob|https?|plugin|mailto|tel|javascript|chrome-extension):/i

/** Strip a query/fragment so `shot.png?raw=1` still resolves to the file. */
function stripQuery(value: string): string {
  return value.replace(/[?#].*$/, '')
}

/**
 * Return the path to resolve, or `null` when the source is not a workspace image.
 *
 * The caller passes the result to `harnessApi.workspace.readImage`; the main process performs the
 * actual workspace-boundary check.
 */
export function workspaceImagePath(src: unknown): string | null {
  if (typeof src !== 'string') return null
  const value = stripQuery(src.trim())
  if (!value) return null
  if (EXTERNAL_SCHEME.test(value)) return null

  // file:// is resolved by the main process (it has node:url); keep the URL intact here.
  if (/^file:/i.test(value)) return value

  // Absolute Windows path (`C:\…`, `C:/…`) or UNC path.
  if (/^[a-z]:[\\/]/i.test(value) || /^\\\\/.test(value)) {
    return IMAGE_EXTENSION.test(value) ? value : null
  }

  // Root-relative or plain relative path: only treat it as an image when it has an image extension.
  // This keeps `/api/thing` or an unknown relative link from becoming an IPC probe.
  return IMAGE_EXTENSION.test(value) ? value : null
}
