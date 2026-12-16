/**
 * `materials_graph` — knowledge-graph domain of the materials-organization tools.
 *
 * One of the four tools the single `manage_materials` entry was split into (2026-11-28). Graph
 * search returns entity IDs (not just names) so a hit can be opened with `graph.entity` or its
 * source document read with `materials_docs_read`. The UI still shows one selectable item
 * (`materials-tools`).
 */
import * as z from 'zod/v4'
import { tool } from '../../ai/tools'
import type { StructuredToolInterface } from '../../ai/tools'
import { getGraphEntityHandler, searchGraphHandler } from './graph'
import { missingParamText } from './materials-shared'

export const MATERIALS_GRAPH_TOOL = 'materials_graph'

const COMMANDS = ['graph.search', 'graph.entity'] as const

const DESCRIPTION = `Knowledge-graph entities and relations.

  graph.search      Ranked entity search across all libraries (or one library/folder scope), returning entity ID, type, aliases, confidence, description and source documents: query?, libraryId?, folderId?, type?, limit?
                    (omit query or pass an empty string to list entities; libraryId/folderId/type narrow the set)
  graph.entity      Entity detail with incoming/outgoing relations and source documents: entityId, includeRelations?, limit?

Search matches entity names, aliases and descriptions, and also uses semantic entity similarity when an embedding model is configured, so pass the concept the user remembers rather than an exact name. Open a hit with graph.entity to see relations, then read its source document body with materials_docs_read. Prefer this tool for "what is related to X" questions; use materials_docs_search for document content.`

const schema = z.object({
  command: z.enum(COMMANDS).describe('Operation to run; see the tool description'),
  entityId: z.number().int().positive().optional().describe('[graph.entity] Entity ID'),
  query: z
    .string()
    .optional()
    .describe('[graph.search] Search text; omit or leave empty to list entities'),
  libraryId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('[graph.search] Restrict the search to one library'),
  folderId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('[graph.search] Restrict the search to documents in one folder subtree'),
  type: z
    .string()
    .optional()
    .describe('[graph.search] Entity type filter (e.g. person/organization/concept)'),
  includeRelations: z
    .boolean()
    .optional()
    .describe('[graph.entity] Include incoming/outgoing relations (default true)'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('[graph.search/graph.entity] Max results/relations')
})

type GraphParams = z.infer<typeof schema>

async function dispatch(params: GraphParams): Promise<string> {
  const p = params as Record<string, unknown>
  switch (params.command) {
    case 'graph.search':
      return searchGraphHandler({
        query: params.query,
        libraryId: params.libraryId,
        folderId: params.folderId,
        type: params.type,
        limit: params.limit
      })
    case 'graph.entity':
      return (
        missingParamText(p, ['entityId']) ||
        getGraphEntityHandler({
          entityId: params.entityId!,
          includeRelations: params.includeRelations,
          limit: params.limit
        })
      )
    default:
      return `Unknown command: ${String(params.command)}`
  }
}

export function buildMaterialsGraphTool(): StructuredToolInterface {
  return tool(dispatch, {
    name: MATERIALS_GRAPH_TOOL,
    description: DESCRIPTION,
    schema
  })
}
