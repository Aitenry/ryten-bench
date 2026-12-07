/**
 * `suggest_actions`: renders optional next-step suggestion chips under the reply; clicking one
 * inserts its reply text into the composer, and the user edits/sends it themselves.
 *
 * This is deliberately **not** a question tool: suggestions are optional shortcuts, the user may
 * ignore them and reply freely, and the model must not wait for a pick. Questions that block the
 * turn belong to `ask_user_question`.
 *
 * The tool itself has no side effects: it only returns the suggestion list to the renderer
 * (persisted with the tool input) and gives the model a "shown, no need to wait" confirmation.
 */
import { z } from 'zod'
import { tool, type StructuredToolInterface } from '../../ai/tools'
import { mainFormat } from '../../i18n'
import { getSuggestActionsTexts } from '../../i18n/tool-results-suggest'
import {
  MAX_SUGGESTED_ACTIONS,
  MAX_SUGGESTION_DESCRIPTION_CHARS,
  MAX_SUGGESTION_LABEL_CHARS,
  MAX_SUGGESTION_REPLY_CHARS,
  formatSuggestedActions,
  normalizeSuggestedActions
} from './suggest-actions-core'

/** Build the suggest_actions tool */
export function buildSuggestActionsTool(): StructuredToolInterface {
  return tool(
    async ({ actions }) => {
      const texts = getSuggestActionsTexts()
      const normalized = normalizeSuggestedActions(actions)
      if (!normalized) return texts.empty
      return formatSuggestedActions(mainFormat, texts, normalized)
    },
    {
      name: 'suggest_actions',
      isConcurrencySafe: () => true,
      timeoutMs: 10_000,
      description:
        `Offer up to ${MAX_SUGGESTED_ACTIONS} optional next-step suggestions under this reply. These are shortcuts, not questions: the user may click one to insert its text into the composer (and edit it before sending), or ignore them and reply freely. Do not wait for a pick, and do not use this tool to ask for a decision or missing information — use ask_user_question when you need an answer to continue. Nothing is sent until the user presses send. Use short labels (max ${MAX_SUGGESTION_LABEL_CHARS} chars), an optional one-line description, and an optional reply when the chip text should not be the inserted message.`,
      schema: z.object({
        actions: z
          .array(
            z.object({
              label: z
                .string()
                .min(1)
                .max(MAX_SUGGESTION_LABEL_CHARS)
                .describe(
                  'Suggestion chip text; also the default text inserted into the composer'
                ),
              description: z
                .string()
                .max(MAX_SUGGESTION_DESCRIPTION_CHARS)
                .optional()
                .describe('Optional one-line explanation included in the tool result'),
              reply: z
                .string()
                .max(MAX_SUGGESTION_REPLY_CHARS)
                .optional()
                .describe('Optional text inserted into the composer instead of the label')
            })
          )
          .min(1)
          .max(MAX_SUGGESTED_ACTIONS)
          .describe('Optional next steps the user can pick from')
      })
    }
  )
}
