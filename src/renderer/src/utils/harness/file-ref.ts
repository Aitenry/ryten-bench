/**
 * Text and label forms of a file-reference chip.
 *
 * Files serialize to an explicit mention (`@src/foo.ts`); folders keep a trailing slash so the
 * sent message can still tell them apart without persisting extra metadata. The `@` marker is what
 * the user asked for in the model prompt (2026-12-12): it distinguishes a referenced file from an
 * ordinary path-shaped word and matches the composer's `@` picker. The bubble parser strips the
 * marker again for the visible chip.
 *
 * The visible label is the last path segment for files and folders alike (no trailing slash; the
 * folder icon and `isDirectory` attribute carry the kind), the same text the composer chip shows;
 * the full path stays in the chip's tooltip. Kept outside `FileRefNode.tsx` because that file is a
 * React component module (fast-refresh rule: a component file must only export components).
 */

/** Display label of a chip: the last path segment (folders show no trailing `/`). */
export function fileRefLabel(path: string, isDirectory: boolean | null): string {
  const clean = path.replace(/[\\/]+$/, '')
  const base = clean.split(/[\\/]/).filter(Boolean).pop()
  if (!base) return isDirectory === true ? '/' : path
  return base
}

/**
 * Virtual workspace path for a workspace-relative path (`src/a.ts` → `/src/a.ts`).
 *
 * Chips from the `@` picker must use the same virtual spelling as drop and the agent mount; the
 * index's own `path` field is an absolute OS path and must not leak into the prompt.
 */
export function virtualWorkspacePath(relPath: string): string {
  return `/${relPath.replace(/^\/+/, '')}`
}

/** Text form written to the sent message / model prompt: `@<path>` (folders keep the slash). */
export function fileRefText(path: string, isDirectory: boolean | null): string {
  const clean = path.replace(/[\\/]+$/, '')
  const mention = `@${clean}`
  return isDirectory === true ? `${mention}/` : mention
}

/** Attributes of one composer file chip, shared by drop / `@` pick / mention restore paths. */
export interface FileRefChip {
  path: string
  label: string
  isDirectory: boolean | null
}

/**
 * Build the chip data for a file or folder.
 *
 * `labelOverride` is used by the `@` picker (its entry already knows the display name); a raw drop
 * has no label, so the last path segment is used. `isDirectory` must be explicit for folders: the
 * serialized mention needs the trailing slash to round-trip as a folder chip.
 */
export function fileRefChip(
  path: string,
  labelOverride?: string,
  isDirectory?: boolean | null
): FileRefChip {
  const directory = isDirectory ?? null
  return {
    path,
    label: labelOverride || fileRefLabel(path, directory),
    isDirectory: directory
  }
}
