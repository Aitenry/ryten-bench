/**
 * Panel-pack loader: writes a panel pack into the session's existing selection dimensions.
 *
 * Panel tools are built by the main process before the turn starts, so a mid-turn panel load
 * applies on the next turn. The result says so explicitly; the model does not get a schema it
 * cannot call yet.
 */
import type { AgentSelection } from '../../../shared/harness/agent-config'
import { getTopicToolPacks, setTopicPanelPacks } from '../../database/mapper/topic-agent-config'
import { listPanelPacks, type PanelPack, type PanelPackCatalogOptions } from './panel-packs'

export interface PanelLoadResult {
  ok: boolean
  loaded: string[]
  added: string[]
  errors: string[]
  /** True when at least one member (skill/MCP) cannot bind until the next turn. */
  appliesNextTurn?: boolean
}

export interface PanelUnloadResult {
  ok: boolean
  unloaded: string[]
  /** Members removed from the user layer (normally empty: the user layer is preserved). */
  removed: string[]
  /** Members removed from the panel auto layer. */
  autoMembersRemoved?: string[]
  /** Members that remain callable in the current turn because tools were built at turn start. */
  stillBoundThisTurn?: string[]
  userSelectionUntouched?: boolean
  errors: string[]
  /** True when a skill/MCP member cannot be removed until the next turn. */
  appliesNextTurn?: boolean
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))]
}

/**
 * Effective turn selection = the user layer + the auto panel layer. The auto values are never
 * written back to the user selection, so unchecking a pack cannot erase a user's own choice.
 */
export async function mergePanelPacksIntoSelection(
  topicId: number,
  selection: AgentSelection,
  options: PanelPackCatalogOptions = {}
): Promise<AgentSelection> {
  const ids = (await getTopicToolPacks(topicId)).panelPacks ?? []
  if (ids.length === 0) return selection
  const byId = new Map(listPanelPacks(options).map((pack) => [pack.id, pack]))
  const next: AgentSelection = {
    tools: selection.tools === null ? null : [...selection.tools],
    skills: selection.skills === null ? null : [...selection.skills],
    mcpTools: selection.mcpTools === null ? null : [...selection.mcpTools]
  }
  for (const id of ids) {
    const pack = byId.get(id)
    for (const member of pack?.members ?? []) {
      const existing = next[member.dimension]
      if (existing === null) next[member.dimension] = [member.value]
      else if (!existing.includes(member.value)) existing.push(member.value)
    }
  }
  return next
}

export async function loadPanelPacks(
  topicId: number,
  ids: string[],
  options: PanelPackCatalogOptions = {}
): Promise<PanelLoadResult> {
  const catalog = listPanelPacks(options)
  const byId = new Map(catalog.map((pack) => [pack.id, pack]))
  const packs: PanelPack[] = []
  const errors: string[] = []
  for (const id of ids) {
    const pack = byId.get(id)
    if (!pack) errors.push(`Unknown panel pack: ${id}`)
    else packs.push(pack)
  }
  if (errors.length > 0) return { ok: false, loaded: [], added: [], errors }
  if (packs.length === 0) return { ok: false, loaded: [], added: [], errors: ['No pack id.'] }

  const previousPacks = (await getTopicToolPacks(topicId)).panelPacks ?? []
  const added = unique(packs.flatMap((pack) => pack.members.map((member) => member.value)))
  await setTopicPanelPacks(topicId, unique([...previousPacks, ...packs.map((pack) => pack.id)]))
  return { ok: true, loaded: packs.map((pack) => pack.id), added, errors: [] }
}

export async function unloadPanelPacks(
  topicId: number,
  ids: string[],
  options: PanelPackCatalogOptions = {}
): Promise<PanelUnloadResult> {
  const catalog = listPanelPacks(options)
  const byId = new Map(catalog.map((pack) => [pack.id, pack]))
  const packs: PanelPack[] = []
  const errors: string[] = []
  for (const id of ids) {
    const pack = byId.get(id)
    if (!pack) errors.push(`Unknown panel pack: ${id}`)
    else packs.push(pack)
  }
  if (errors.length > 0) return { ok: false, unloaded: [], removed: [], errors }
  if (packs.length === 0) return { ok: false, unloaded: [], removed: [], errors: ['No pack id.'] }

  const previousPacks = (await getTopicToolPacks(topicId)).panelPacks ?? []
  const stillLoaded = previousPacks.filter((id) => !ids.includes(id))
  await setTopicPanelPacks(topicId, stillLoaded)
  const autoMembersRemoved = unique(
    packs.flatMap((pack) => pack.members.map((member) => member.value))
  )
  // The user layer is never rewritten by an unload; only the auto layer changes. Tools that were
  // merged into the turn at its start remain bound until the next turn (the external tool
  // instances cannot be removed from the running graph), so panel unload is always deferred.
  return {
    ok: true,
    unloaded: packs.map((pack) => pack.id),
    removed: [],
    autoMembersRemoved,
    stillBoundThisTurn: autoMembersRemoved,
    userSelectionUntouched: true,
    appliesNextTurn: true,
    errors: []
  }
}
