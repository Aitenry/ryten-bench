/**
 * Where a chat attachment lives inside the agent workspace.
 *
 * The composer hands the main process a real file path; `copyUploadedFiles` copies it into
 * `<workspace>/uploads/` and tells the agent to read the virtual path `/uploads/<name>`. The UI
 * needs the same mapping to make the attachment chip clickable (it opens the copied file in the
 * workspace viewer), so the rule lives here instead of being re-derived on either side.
 */

/** Directory inside the workspace that receives chat uploads (mounts as `/uploads`). */
export const UPLOAD_DIR_NAME = 'uploads'

/**
 * Storage name of an uploaded file: the last path segment of `fileName`, with both separators
 * treated the same so a renderer-supplied name can never escape the upload directory.
 *
 * Returns `null` when no usable name remains (empty, `.` or `..`): callers must skip the file
 * rather than write outside the upload directory.
 */
export function uploadStorageName(fileName: string): string | null {
  const base = fileName.replace(/\\/g, '/').split('/').filter(Boolean).pop()
  if (!base || base === '.' || base === '..') return null
  return base
}

/**
 * Virtual path of an uploaded file that was already sanitized by {@link uploadStorageName}:
 * exactly what the agent is told to read and what the workspace mount resolves.
 */
export function uploadVirtualPath(storageName: string): string {
  return `/${UPLOAD_DIR_NAME}/${storageName}`
}
