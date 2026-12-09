/**
 * Meta tools for workflow packs and panel capabilities: tool_search / tool_load / tool_unload.
 *
 * Runtime packs bind immediately in the registry. Panel packs (skills / MCP / plugins) write the
 * session selection and therefore apply on the next turn; `tool_load` reports that explicitly.
 */
import { z } from 'zod'
import { tool, type StructuredToolInterface } from '../../ai/tools.ts'
import { ALL_PACKS } from './tool-packs.ts'
import { formatPackCard, type ToolPackRegistry } from './tool-registry.ts'
import { formatPanelCard, type PanelPack } from './panel-pack-core.ts'
import type { PanelLoadResult } from './panel-pack-loader.ts'

export interface ToolPackToolOptions {
  panel?: {
    catalog: () => PanelPack[]
    load: (ids: string[]) => Promise<PanelLoadResult>
    unload?: (ids: string[]) => Promise<{
      ok: boolean
      unloaded: string[]
      removed: string[]
      autoMembersRemoved?: string[]
      stillBoundThisTurn?: string[]
      userSelectionUntouched?: boolean
      appliesNextTurn?: boolean
      errors: string[]
    }>
  }
}

function searchPanelPacks(catalog: PanelPack[], queries: string[], limitPerQuery = 2): PanelPack[] {
  const out: PanelPack[] = []
  const seen = new Set<string>()
  for (const raw of queries) {
    const needle = raw.trim().toLowerCase()
    if (!needle) continue
    const words = needle.split(/\s+/).filter(Boolean)
    const matches = catalog
      .map((pack) => {
        const haystack = [
          pack.id,
          pack.title,
          pack.when,
          ...(pack.keywords ?? []),
          ...pack.members.map((member) => member.value)
        ]
          .join(' ')
          .toLowerCase()
        let score = 0
        if (pack.id.toLowerCase() === needle) score += 10
        for (const word of words) if (haystack.includes(word)) score += 1
        return { pack, score }
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.pack.id.localeCompare(b.pack.id))
    for (const entry of matches.slice(0, limitPerQuery)) {
      if (seen.has(entry.pack.id)) continue
      seen.add(entry.pack.id)
      out.push(entry.pack)
    }
  }
  return out
}

export const TOOL_SEARCH_NAME = 'tool_search'
export const TOOL_LOAD_NAME = 'tool_load'
export const TOOL_UNLOAD_NAME = 'tool_unload'

export function buildToolPackTools(
  registry: ToolPackRegistry,
  options: ToolPackToolOptions = {}
): StructuredToolInterface[] {
  return [
    tool(
      async ({ queries, includeResident }) => {
        const results = registry.search(queries, {
          includeResident: includeResident ?? false
        })
        const panel = options.panel ? searchPanelPacks(options.panel.catalog(), queries) : []
        if (results.length === 0 && panel.length === 0) {
          return `No workflow pack matched. Known runtime packs: ${ALL_PACKS.map((pack) => pack.id).join(', ')}`
        }
        return [
          ...results.map((result) => formatPackCard(result.pack)),
          ...panel.map((pack) => formatPanelCard(pack))
        ].join('\n\n')
      },
      {
        name: TOOL_SEARCH_NAME,
        description:
          'Search runtime workflow packs and panel packs. Runtime results show the pack id, when to use it, its ordered tool chain and dependencies. Panel results include `skill:<id>` (and MCP / plugin) packs; load those with tool_load, which updates the session selection for the next turn. Core workflows are already bound and omitted.',
        schema: z.object({
          queries: z
            .array(z.string())
            .min(1)
            .max(6)
            .describe('1-6 needs, natural language or pack ids'),
          includeResident: z
            .boolean()
            .optional()
            .describe('Include already-bound resident packs (default false)')
        })
      }
    ),
    tool(
      async ({ packs }) => {
        const panelCatalog = options.panel?.catalog() ?? []
        const panelIds = new Set(panelCatalog.map((pack) => pack.id))
        const requestedPanel = packs.filter((id) => panelIds.has(id))
        const requestedRuntime = packs.filter((id) => !panelIds.has(id))
        if (requestedPanel.length > 0 && requestedRuntime.length > 0) {
          return JSON.stringify({
            ok: false,
            errors: ['Load runtime packs and panel packs in separate tool_load calls.']
          })
        }
        if (requestedPanel.length > 0) {
          if (!options.panel) {
            return JSON.stringify({ ok: false, errors: ['Panel packs are not available.'] })
          }
          const result = await options.panel.load(requestedPanel)
          return JSON.stringify({
            ok: result.ok,
            panelPacks: result.loaded,
            addedSelection: result.added,
            appliesNextTurn: result.appliesNextTurn ?? true,
            errors: result.errors
          })
        }
        const result = registry.load(packs)
        if (!result.ok) {
          return JSON.stringify({
            ok: false,
            errors: result.errors,
            loaded: registry.loadedPackIds,
            revision: result.revision
          })
        }
        const boundTools = registry.boundCount
        return JSON.stringify({
          ok: true,
          loaded: result.loaded,
          already: result.already,
          addedTools: result.addedTools,
          boundTools,
          reminder:
            boundTools > 40
              ? `${boundTools} tools are bound. Unload packs you no longer need with tool_unload to keep the context small.`
              : undefined,
          revision: result.revision
        })
      },
      {
        name: TOOL_LOAD_NAME,
        description:
          'Load runtime workflow packs or panel packs returned by tool_search. Runtime loads bind immediately. Panel loads (including `skill:<id>`) update the session selection and apply on the next turn; tell the user, and do not claim to have read a skill body in the current turn. Mixing runtime and panel packs in one call is rejected.',
        schema: z.object({
          packs: z.array(z.string()).min(1).max(6).describe('1-6 pack ids from tool_search')
        })
      }
    ),
    tool(
      async ({ packs }) => {
        const panelIds = new Set((options.panel?.catalog() ?? []).map((pack) => pack.id))
        const requestedPanel = packs.filter((id) => panelIds.has(id))
        const requestedRuntime = packs.filter((id) => !panelIds.has(id))
        if (requestedPanel.length > 0 && requestedRuntime.length > 0) {
          return JSON.stringify({
            ok: false,
            errors: ['Unload runtime packs and panel packs in separate tool_unload calls.']
          })
        }
        if (requestedPanel.length > 0) {
          if (!options.panel?.unload) {
            return JSON.stringify({ ok: false, errors: ['Panel packs are not available.'] })
          }
          const result = await options.panel.unload(requestedPanel)
          return JSON.stringify({
            ok: result.ok,
            panelPacks: result.unloaded,
            removedSelection: result.removed,
            autoMembersRemoved: result.autoMembersRemoved ?? [],
            stillBoundThisTurn: result.stillBoundThisTurn ?? [],
            userSelectionUntouched: result.userSelectionUntouched ?? true,
            appliesNextTurn: result.appliesNextTurn ?? true,
            errors: result.errors
          })
        }
        const result = registry.unload(packs)
        if (!result.ok) {
          return JSON.stringify({
            ok: false,
            errors: result.errors,
            protectedIds: result.protectedIds,
            revision: result.revision
          })
        }
        return JSON.stringify({
          ok: true,
          unloaded: result.unloaded,
          boundTools: registry.boundCount,
          revision: result.revision
        })
      },
      {
        name: TOOL_UNLOAD_NAME,
        description:
          'Unload runtime workflow packs or panel packs that the model loaded. Resident runtime packs cannot be unloaded; the core set stays bound. Panel unloads also update the session selection and apply on the next turn.',
        schema: z.object({
          packs: z.array(z.string()).min(1).max(6).describe('Pack ids to unload')
        })
      }
    )
  ]
}
