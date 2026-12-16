/**
 * Small helpers shared by the materials-organization tools (`materials_docs_search` / `_read` /
 * `_write` / `_edit`, `materials_todos_search` / `_read` / `_write` / `_edit`, and
 * `materials_folders` / `materials_graph`).
 *
 * The tools are split by domain (2026-11-28, user feedback: a single 36-command entry made both
 * the model and the user guess which command belonged to which task, and every parameter was
 * flattened into one schema). The result texts stay in `i18n/tool-results-*`; only the
 * argument-guard copy is shared here.
 */
import { mainFormat } from '../../i18n'
import { getDocsToolTexts } from '../../i18n/tool-results-docs'
import * as z from 'zod/v4'

/** Tags accepted by write tools: JSON array string or a plain string array. */
export const tagsInputSchema = z.union([z.string(), z.array(z.string())])

/**
 * Normalize tool-supplied tags to the canonical JSON array string stored in document/todo/folder
 * columns. `undefined` means "leave unchanged"; null/empty clears the column.
 */
export function normalizeTagsInput(
  raw: string | string[] | null | undefined
): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  let items: string[]
  if (Array.isArray(raw)) {
    items = raw
  } else {
    const trimmed = raw.trim()
    if (trimmed === '') return null
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
          items = parsed as string[]
        } else {
          items = trimmed.split(',')
        }
      } catch {
        items = trimmed.split(',')
      }
    } else {
      items = trimmed.split(',')
    }
  }
  const cleaned = [...new Set(items.map((item) => item.trim()).filter((item) => item !== ''))]
  return cleaned.length > 0 ? JSON.stringify(cleaned) : null
}

/**
 * First missing required parameter → localized "missing param" text; `null` when all are present.
 *
 * `undefined` / `null` / a blank string count as missing, mirroring the previous unified tool.
 * Note: commands where an empty string is meaningful (e.g. `doc.replace_lines` with `newText: ""`
 * to delete lines) simply do not list that parameter here.
 */
export function missingParamText(params: Record<string, unknown>, names: string[]): string | null {
  for (const name of names) {
    const value = params[name]
    if (
      value === undefined ||
      value === null ||
      (typeof value === 'string' && value.trim() === '')
    ) {
      return mainFormat(getDocsToolTexts().docs.missingParam, { param: name })
    }
  }
  return null
}
