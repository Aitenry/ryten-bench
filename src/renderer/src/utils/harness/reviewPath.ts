/**
 * Path resolution shared by the change-review surfaces (`Harness.tsx` + `useWorkspaceChanges`).
 *
 * Why this lives in a util instead of the page/hook: both modules need the same normalization and
 * "is this file inside the workspace" decision for **event filtering**, **pending lookups** and
 * **opening a review**. The page used to keep its own copy of the normalization (against
 * `window.api.platform`) and its own `resolveReviewPath`, while the hook kept another one; a drift
 * between the two is exactly how a virtual tool-card path (`/src/App.tsx`) could be handed to the
 * explorer as if it were a real path (audit X02). The platform is an explicit parameter so the
 * functions are pure and testable without a renderer window.
 */

/** A review target resolved to the pair the workspace panel needs (either side may be null) */
export interface ResolvedReviewPath {
  /** Absolute path on disk, or null when the path only exists inside a virtual mount (memories) */
  realPath: string | null
  /** Virtual workspace path (`/rel/path`), or null when no virtual form exists */
  virtualPath: string | null
}

/**
 * Normalized comparison key: separators unified, trailing slash removed, lowercased on win32.
 *
 * The same file can be reported with different casing and separator styles by the model, the
 * explorer and the file watcher. The original path is never rewritten for display or IPC — this
 * key is only used for comparisons.
 */
export function normalizeReviewPathKey(filePath: string, platform: string): string {
  const slashed = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
  return platform === 'win32' ? slashed.toLowerCase() : slashed
}

/** Whether `filePath` is the root or inside it (normalized comparison; empty inputs -> false) */
export function isReviewPathInside(root: string, filePath: string, platform: string): boolean {
  if (!root || !filePath) return false
  const rootKey = normalizeReviewPathKey(root, platform)
  const target = normalizeReviewPathKey(filePath, platform)
  return target === rootKey || target.startsWith(`${rootKey}/`)
}

/**
 * Map a virtual or real path to the pair the workspace panel needs.
 *
 * Chat surfaces pass virtual paths from tool cards (`/src/App.tsx`, and the chip built from
 * `input.file_path`), while bridge/panel callers may already pass the real absolute path. Both
 * shapes are accepted here so callers never have to know which form they hold:
 * - inside the workspace -> real path + the equivalent virtual path (`/rel/path`);
 * - `/memories/...` -> no real path (open a read-only tab; the memory mount is resolved in main);
 * - a virtual workspace path -> the mapped real path (when the mount can be resolved);
 * - an absolute path outside the workspace -> kept as the real path, the panel's boundary check
 *   reports the error instead of silently opening a read-only copy;
 * - the workspace root itself -> the real root plus `/`;
 * - empty input -> `{ realPath: null, virtualPath: null }`.
 *
 * @param toRealPath Virtual-path -> real-path mapper supplied by the caller (needs the workspace
 *   root and the app's mount policy; `null` when the mount cannot be mapped, e.g. `/memories/`).
 */
export function resolveReviewPath(
  input: string,
  workspacePath: string,
  toRealPath: (virtualPath: string) => string | null,
  platform: string
): ResolvedReviewPath {
  if (!input) return { realPath: null, virtualPath: null }
  const root = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalized = input.replace(/\\/g, '/')
  if (root) {
    const rootKey = normalizeReviewPathKey(root, platform)
    const inputKey = normalizeReviewPathKey(normalized, platform)
    if (inputKey === rootKey) return { realPath: root, virtualPath: '/' }
    if (inputKey.startsWith(`${rootKey}/`)) {
      const suffix = normalized.slice(root.length)
      return { realPath: input, virtualPath: suffix.startsWith('/') ? suffix : `/${suffix}` }
    }
  }
  if (normalized === '/memories' || normalized.startsWith('/memories/')) {
    return { realPath: null, virtualPath: input }
  }
  // A virtual workspace path (the common case from tool cards / the chat chip)
  if (!/^[a-zA-Z]:[\\/]/.test(normalized) && !normalized.startsWith('//')) {
    return { realPath: toRealPath(input), virtualPath: input }
  }
  // Absolute path outside the workspace: no virtual form exists
  return { realPath: input, virtualPath: null }
}
