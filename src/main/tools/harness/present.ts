/**
 * `present` tool: declares the deliverables of this turn.
 *
 * Two kinds of deliverables are accepted:
 * - **workspace files** (`path`): validated for existence, file-ness and workspace boundary;
 * - **knowledge-base documents** (`documentId`): validated against the documents table, so the card
 *   opens the document in the library page instead of inventing a `/knowledge/...` workspace path.
 *
 * Nothing is copied or modified. The validated list is recorded as structured tool facts and the
 * frontend projection (service/tool-presentation.ts) builds the card from **that list only** — the
 * raw input never drives the UI, so a path that failed validation (missing file, invented mount,
 * a bare `/` placeholder) cannot render a card the user is unable to open.
 */
import { z } from 'zod'
import { tool, type StructuredToolInterface } from '../../ai/tools'
import { mainFormat } from '../../i18n'
import { getPresentToolTexts } from '../../i18n/tool-results-present'
import { recordToolFacts } from '../../runtime/harness/tool-result-facts'
import type { PresentedDeliverable } from '../../../shared/harness/types'
import { normalizePresentPath } from './present-core'

/** Maximum number of deliverables declared at once (usually 1-2, hard limit 4) */
export const MAX_PRESENT_FILES = 4

/** Only the workspace root and this call's id matter from the tool invoke config (injected by Runtime) */
interface PresentInvokeConfig {
  configurable?: { workspaceRoot?: unknown; toolCallId?: unknown }
}

/** Build the present tool */
export function buildPresentTool(): StructuredToolInterface {
  return tool(
    async ({ files }, config) => {
      const texts = getPresentToolTexts()
      const list = Array.isArray(files) ? files : []

      const cfg = config as PresentInvokeConfig | undefined
      const callId =
        typeof cfg?.configurable?.toolCallId === 'string'
          ? cfg.configurable.toolCallId
          : undefined
      /**
       * Every failure path records the structured error before returning the model-facing text:
       * the projection uses this fact (not the text) to mark the call as failed, so a failed
       * declaration never produces a deliverable card.
       */
      const fail = (message: string): string => {
        recordToolFacts(callId, { error: message })
        return message
      }

      if (list.length === 0) return fail(texts.empty)
      if (list.length > MAX_PRESENT_FILES) {
        return fail(mainFormat(texts.tooMany, { max: MAX_PRESENT_FILES, count: list.length }))
      }

      const workspaceRoot =
        typeof cfg?.configurable?.workspaceRoot === 'string'
          ? cfg.configurable.workspaceRoot
          : undefined

      const deliverables: PresentedDeliverable[] = []
      const lines: string[] = []
      for (const file of list) {
        const rawPath = typeof file?.path === 'string' ? file.path.trim() : ''
        const documentId =
          typeof file?.documentId === 'number' &&
          Number.isInteger(file.documentId) &&
          file.documentId > 0
            ? file.documentId
            : undefined
        const description =
          typeof file?.description === 'string' ? file.description.trim() : ''
        const suffix = description ? ` — ${description}` : ''

        if (rawPath && documentId !== undefined) return fail(texts.both)
        if (!rawPath && documentId === undefined) return fail(texts.empty)

        if (documentId !== undefined) {
          // Lightweight lookup (titles only): the document body is not needed to validate or label
          const { getDocTitlesByIds } = await import('../../database/mapper/notes/document')
          let title: string | undefined
          try {
            title = (await getDocTitlesByIds([documentId])).get(documentId)
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            return fail(mainFormat(texts.docLookupFailed, { id: documentId, message }))
          }
          if (!title) return fail(mainFormat(texts.missingDoc, { id: documentId }))
          deliverables.push({ documentId, title, description: description || undefined })
          lines.push(mainFormat(texts.docItem, { id: documentId, title, description: suffix }))
          continue
        }

        const resolved = normalizePresentPath(rawPath, workspaceRoot)
        if (!resolved.ok) {
          const failure = resolved.failure
          const message =
            failure.code === 'empty'
              ? texts.empty
              : failure.code === 'no-workspace'
                ? texts.noWorkspace
                : failure.code === 'missing'
                  ? mainFormat(texts.missing, { path: failure.path })
                  : failure.code === 'not-file'
                    ? mainFormat(texts.notFile, { path: failure.path })
                    : mainFormat(texts.escape, { path: failure.path })
          return fail(`${message}\n${texts.hint}`)
        }
        deliverables.push({ path: resolved.virtualPath, description: description || undefined })
        lines.push(mainFormat(texts.item, { path: resolved.virtualPath, description: suffix }))
      }

      recordToolFacts(callId, { deliverables })
      return mainFormat(texts.presented, {
        count: list.length,
        list: lines.join('\n')
      })
    },
    {
      name: 'present',
      isConcurrencySafe: () => true,
      description:
        'Declare the deliverables of this turn, so the UI shows clickable cards under your reply. Pass 1-4 items: an existing workspace file (`path`, e.g. /docs/report.md) or a knowledge-base document (`documentId`, as returned by materials_docs_write / materials_docs_read); each may carry a one-line `description`. Use `documentId` for documents that live in the library — never invent a workspace path such as /knowledge/... for them. Files must already exist inside the workspace (present does not create or copy anything). If the turn produced no file or document, do not call present at all. The user only sees the cards after your turn ends.',
      schema: z.object({
        files: z
          .array(
            z.object({
              path: z
                .string()
                .optional()
                .describe(
                  'Workspace virtual path of an existing file, e.g. /docs/a.md. Omit when presenting a knowledge-base document.'
                ),
              documentId: z.coerce
                .number()
                .int()
                .positive()
                .optional()
                .describe(
                  'Knowledge-base document id, e.g. the ID printed by materials_docs_write. Omit when presenting a workspace file.'
                ),
              description: z
                .string()
                .optional()
                .describe('One short line telling the user what this deliverable is')
            })
          )
          .min(1)
          .describe(
            'Deliverables, usually 1-2 and at most 4 (workspace files and/or knowledge-base documents)'
          )
      })
    }
  )
}
