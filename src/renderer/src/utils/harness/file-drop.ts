/**
 * Parse a composer drop into a file/folder reference.
 *
 * Two drag sources exist:
 * - the workspace file explorer writes `application/json` with `{ path, isDirectory }` (folder
 *   drags need the explicit flag, otherwise the sent `@path` loses its trailing slash and comes
 *   back as a file chip);
 * - workspace tabs and the OS write only `text/plain`, where the kind is unknown.
 *
 * Malformed JSON falls back to `text/plain` instead of dropping the drag silently.
 */
export interface DroppedFileRef {
  path: string
  /** `true`/`false` when the drag source declared it; `null` for a plain path drop */
  isDirectory: boolean | null
}

export function parseDroppedFileRef(
  dataTransfer: Pick<DataTransfer, 'getData'>
): DroppedFileRef | null {
  const rawJson = dataTransfer.getData('application/json')
  if (rawJson) {
    try {
      const parsed: unknown = JSON.parse(rawJson)
      if (parsed && typeof parsed === 'object') {
        const record = parsed as { path?: unknown; isDirectory?: unknown }
        const path = typeof record.path === 'string' ? record.path.trim() : ''
        if (path) {
          return {
            path,
            isDirectory: typeof record.isDirectory === 'boolean' ? record.isDirectory : null
          }
        }
      }
    } catch {
      // Not our JSON payload: fall through to text/plain
    }
  }
  const path = dataTransfer.getData('text/plain').trim()
  return path ? { path, isDirectory: null } : null
}
