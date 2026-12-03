/**
 * Portable identity of a `workspace` row.
 *
 * `workspace.id` is a machine-local serial key, so no synced payload may carry it: a payload must
 * identify a workspace in a device-independent way. The `workspace` table has no portable id column,
 * but it does have a **unique `path`** — the stable identity of a workspace within an installation.
 * Every dataset that references a workspace therefore carries
 *
 * ```
 * workspaceKey = uuidV5(namespace, normalizeWorkspacePath(workspace.path))
 * ```
 *
 * Normalisation is forward slashes and no trailing slash, plus lower-casing on Windows (paths are
 * case-insensitive there; POSIX paths stay case-sensitive). Two installations that use the same
 * workspace directory at the same path derive the same key, and an applier resolves it by hashing
 * every local workspace path — no new mapping table is needed.
 *
 * The helper lives in a neutral module instead of `appliers/topics.ts` because the
 * `assistant.schedules` applier also resolves workspace identities: it imports the topic applier or
 * vice versa would create a cycle (the topic applier replays deferred schedules). `appliers/topics.ts`
 * re-exports both names, so existing importers are unaffected.
 */
import { uuidV5 } from './uuid.ts'

/**
 * Namespace of the portable workspace keys. Changing it re-keys every workspace, so it is a
 * wire-contract constant and must never be edited.
 */
const WORKSPACE_KEY_NAMESPACE = '7d8e9f0a-1b2c-4d3e-9f4a-5b6c7d8e9f0a'

/** Path normalisation used by {@link workspaceKeyForPath}; see the file header for the rationale. */
export function normalizeWorkspacePath(path: string): string {
  let normalized = path.trim().replace(/\\/g, '/')
  while (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1)
  }
  // Windows paths are case-insensitive: the same directory must hash identically whatever the
  // drive-letter/path casing of the row that recorded it.
  if (process.platform === 'win32') normalized = normalized.toLowerCase()
  return normalized
}

/**
 * Canonical workspace key: a deterministic UUIDv5 of the workspace's normalised absolute path.
 *
 * This is the portable workspace identity a payload carries. It is intentionally derived from the
 * path rather than the display name, because names may collide and are renamed freely, while
 * `workspace.path` is unique and stable within an installation.
 */
export function workspaceKeyForPath(path: string): string {
  return uuidV5(WORKSPACE_KEY_NAMESPACE, normalizeWorkspacePath(path))
}
