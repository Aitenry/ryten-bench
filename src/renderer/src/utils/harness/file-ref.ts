/**
 * Text form of a file-reference chip.
 *
 * Files serialize to the path itself (tools expect a path, not a mention). Folders get a trailing
 * slash: it is the conventional spelling for a directory and it lets a sent user message render
 * the same folder chip without persisting any extra metadata.
 *
 * Kept outside `FileRefNode.tsx` because that file is a React component module (fast-refresh rule:
 * a component file must only export components).
 */
export function fileRefText(path: string, isDirectory: boolean | null): string {
  const clean = path.replace(/[\\/]+$/, '')
  return isDirectory === true ? `${clean}/` : clean
}
