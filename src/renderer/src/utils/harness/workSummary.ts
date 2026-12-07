/**
 * "What this reply changed" data extraction (rendered by MessageWorkSummary).
 *
 * Pure (no React) so the row/aggregate rules can be unit-tested:
 * - one row per normalized file path, stats accumulated when the same file was written several
 *   times in one turn;
 * - `apply_patch` cards carry the aggregate +/- (header total) plus, on new cards, per-file stats
 *   (`pathStats`) so every row can show its own numbers. Older persisted cards have only `paths`:
 *   their rows keep `undefined` stats instead of a misleading "+0 −0".
 */
import type { MessageBlock, ToolCardPathStat } from '../../../../shared/harness/types'

/** File-writing tools whose cards carry a path (and usually line stats) */
const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'apply_patch', 'str_replace_editor'])

export interface ChangedFile {
  path: string
  /** Line stats for this file; undefined when no card for it carried per-file numbers */
  added?: number
  removed?: number
  /** false = at least one contributing card had a rough estimate (large rewrite) */
  exact?: boolean
}

export interface ChangedFilesSummary {
  rows: ChangedFile[]
  /** Aggregate +/- of patch cards whose per-file numbers are unavailable; header-only */
  aggregateAdded: number
  aggregateRemoved: number
}

/** Path → store format (separators normalized, no trailing slash) for de-duplication */
export function pathKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '')
}

export function collectChangedFiles(blocks: MessageBlock[]): ChangedFilesSummary {
  const byPath = new Map<string, ChangedFile>()
  let aggregateAdded = 0
  let aggregateRemoved = 0

  const addRow = (rawPath: string, added?: number, removed?: number, exact?: boolean): void => {
    const key = pathKey(rawPath)
    const prev = byPath.get(key)
    if (!prev) {
      byPath.set(key, { path: rawPath, added, removed, exact })
      return
    }
    if (added !== undefined || removed !== undefined) {
      prev.added = (prev.added ?? 0) + (added ?? 0)
      prev.removed = (prev.removed ?? 0) + (removed ?? 0)
      if (exact === false) prev.exact = false
    }
  }

  const visit = (list: MessageBlock[]): void => {
    for (const block of list) {
      // A reply's subagent work is still part of "what this reply changed": walk the nested
      // children so an edit made by a subagent is not silently missing from the summary.
      if (block.type === 'subAgent') {
        if (Array.isArray(block.children)) visit(block.children)
        continue
      }
      if (block.type !== 'tool') continue
      const tool = block.tool
      if (!tool || !EDIT_TOOLS.has(tool.name)) continue
      const card = tool.card
      // Failed calls changed nothing
      if (card?.status === 'error') continue
      const input = (tool.input ?? {}) as Record<string, unknown>
      // str_replace_editor 'view' only reads the file; it is not a change
      if (tool.name === 'str_replace_editor' && input.command === 'view') continue
      const cardAdded = typeof card?.added === 'number' ? card.added : undefined
      const cardRemoved = typeof card?.removed === 'number' ? card.removed : undefined
      const cardExact = typeof card?.exact === 'boolean' ? card.exact : undefined

      if (tool.name === 'apply_patch') {
        // One patch can write several files. New cards carry per-file stats; the card's aggregate is
        // only used for files the per-file list does not cover, so the header total stays exact and
        // no row is double-counted.
        const paths = Array.isArray(card?.paths)
          ? card.paths.filter((path): path is string => typeof path === 'string')
          : []
        const pathStats = Array.isArray(card?.pathStats)
          ? card.pathStats.filter(
              (stat): stat is ToolCardPathStat =>
                Boolean(stat) &&
                typeof stat.path === 'string' &&
                typeof stat.added === 'number' &&
                typeof stat.removed === 'number'
            )
          : []
        if (paths.length > 0 || pathStats.length > 0) {
          const statsByKey = new Map<string, ToolCardPathStat>()
          for (const stat of pathStats) statsByKey.set(pathKey(stat.path), stat)
          const handled = new Set<string>()
          let coveredAdded = 0
          let coveredRemoved = 0
          const addPatchedPath = (path: string): void => {
            const key = pathKey(path)
            if (handled.has(key)) return
            handled.add(key)
            const stat = statsByKey.get(key)
            if (stat) {
              coveredAdded += stat.added
              coveredRemoved += stat.removed
              if (stat.netZero) {
                // The delete cancelled an unreviewed create: the file never entered the workspace.
                // Drop any row the creation card added earlier in this same reply.
                byPath.delete(key)
                return
              }
              addRow(path, stat.added, stat.removed, stat.exact)
            } else {
              addRow(path)
            }
          }
          for (const path of paths) addPatchedPath(path)
          // A partial projection could carry a stat without its path: still list the file.
          for (const stat of pathStats) addPatchedPath(stat.path)
          aggregateAdded += Math.max(0, (cardAdded ?? 0) - coveredAdded)
          aggregateRemoved += Math.max(0, (cardRemoved ?? 0) - coveredRemoved)
          continue
        }
        // Older cards only carry the first path: fall through to the single-file extraction
      }

      const fallbackInputPath = tool.name === 'str_replace_editor' ? input.path : input.file_path
      const rawPath =
        typeof card?.path === 'string' && card.path
          ? card.path
          : typeof fallbackInputPath === 'string'
            ? fallbackInputPath
            : ''
      if (!rawPath.trim()) continue
      addRow(rawPath, cardAdded, cardRemoved, cardExact)
    }
  }

  visit(blocks)
  return { rows: [...byPath.values()], aggregateAdded, aggregateRemoved }
}
