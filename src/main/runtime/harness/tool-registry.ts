/**
 * Runtime workflow-pack registry.
 *
 * The registry owns the closed runtime catalog (53 tools). It starts with the core packs, lets the
 * turn-start router preload lazy packs, and lets the model load/unload more packs through the meta
 * tools. It never touches the composer selection: panel tools are outside this registry.
 */
import type { StructuredToolInterface } from '../../ai/tools.ts'
import { ALL_PACKS, CORE_PACKS, LAZY_PACKS, PACK_BY_ID, type ToolPack } from './tool-packs.ts'

export interface ToolPackRegistryOptions {
  /** Runtime tool instances; missing feature tools make their pack unavailable. */
  allTools: StructuredToolInterface[]
  /** Session key for in-memory runtime-pack persistence; 0 = ephemeral. */
  topicId?: number
  /** Called after a successful load/unload with the lazy pack ids (DB persistence hook). */
  onChanged?: (lazyPacks: string[]) => void
}

/**
 * In-memory per-topic lazy-pack selection. It survives turns in the same process; the database
 * column is the next step for restart persistence.
 */
const topicRuntimePacks = new Map<number, Set<string>>()

export function getTopicRuntimePacks(topicId: number): string[] {
  return [...(topicRuntimePacks.get(topicId) ?? [])]
}

export function clearTopicRuntimePacks(topicId: number): void {
  topicRuntimePacks.delete(topicId)
}

function persistTopicRuntimePacks(topicId: number, loaded: Set<string>): void {
  const lazy = [...loaded].filter((id) => !PACK_BY_ID.get(id)?.resident)
  topicRuntimePacks.set(topicId, new Set(lazy))
}

export interface PackLoadResult {
  ok: boolean
  loaded: string[]
  already: string[]
  addedTools: string[]
  errors: string[]
  revision: number
}

export interface PackUnloadResult {
  ok: boolean
  unloaded: string[]
  protectedIds: string[]
  errors: string[]
  revision: number
}

export interface PackSearchResult {
  pack: ToolPack
  score: number
}

function normalize(value: string): string {
  return value.trim().toLowerCase()
}

export class ToolPackRegistry {
  private readonly tools = new Map<string, StructuredToolInterface>()
  private readonly bound = new Set<string>()
  private readonly loaded = new Set<string>()
  /** Bound for this turn without loading a pack (team collaboration); never persisted. */
  private readonly pinned = new Set<string>()
  /** Packs hidden from tool_search while another feature keeps their tools bound. */
  private readonly hiddenPacks = new Set<string>()
  private readonly topicId: number
  private readonly onChanged?: (lazyPacks: string[]) => void
  private revisionValue = 0

  constructor(options: ToolPackRegistryOptions) {
    this.topicId = options.topicId ?? 0
    this.onChanged = options.onChanged
    for (const tool of options.allTools) this.tools.set(tool.name, tool)
    this.bindCorePacks()
    if (this.topicId > 0) {
      for (const id of getTopicRuntimePacks(this.topicId)) {
        const pack = PACK_BY_ID.get(id)
        if (pack && pack.members.every((member) => this.tools.has(member))) this.load([id])
      }
    }
  }

  get revision(): number {
    return this.revisionValue
  }

  get boundCount(): number {
    return this.bound.size
  }

  get loadedPackIds(): string[] {
    return [...this.loaded]
  }

  get boundToolNames(): string[] {
    return [...this.bound]
  }

  boundTools(): StructuredToolInterface[] {
    return [...this.tools.values()].filter((tool) => this.bound.has(tool.name))
  }

  isBound(name: string): boolean {
    return this.bound.has(name)
  }

  /** Add meta tools after construction (they need the registry to exist first). */
  attachTools(tools: StructuredToolInterface[], packId?: string): void {
    for (const tool of tools) this.tools.set(tool.name, tool)
    const pack = packId ? PACK_BY_ID.get(packId) : undefined
    if (pack) {
      this.loaded.add(pack.id)
      for (const member of pack.members) {
        if (this.tools.has(member)) this.bound.add(member)
      }
    }
    this.revisionValue += 1
  }

  /**
   * Bind tools for this turn without marking their pack loaded.
   *
   * Team collaboration uses this so the delegation tools are present immediately while the
   * lazy-pack state (and `runtime_packs` persistence) stays untouched; turning the mode off
   * returns them to their pack on the next turn.
   */
  pinTools(names: string[]): string[] {
    const added: string[] = []
    for (const name of names) {
      if (this.bound.has(name)) {
        this.pinned.add(name)
        continue
      }
      if (!this.tools.has(name)) continue
      this.bound.add(name)
      this.pinned.add(name)
      added.push(name)
    }
    if (added.length > 0) this.revisionValue += 1
    return added
  }

  /**
   * Hide packs whose tools are already pinned, so tool_search does not advertise them as
   * loadable and tool_load cannot persist them mid-turn.
   */
  hidePacks(ids: string[]): void {
    for (const id of ids) this.hiddenPacks.add(id)
  }

  /** Bind feature-only tools that are outside the catalog (plan exit, skill loader, team, ...). */
  bindExternalTools(names: string[]): void {
    let changed = false
    for (const name of names) {
      if (!this.tools.has(name) || this.bound.has(name)) continue
      this.bound.add(name)
      changed = true
    }
    if (changed) this.revisionValue += 1
  }

  /**
   * Search the catalog. Resident packs are omitted unless explicitly requested.
   * At most two packs per query, deduplicated.
   */
  search(
    queries: string[],
    options: { includeResident?: boolean; limitPerQuery?: number } = {}
  ): PackSearchResult[] {
    const includeResident = options.includeResident ?? false
    const limitPerQuery = options.limitPerQuery ?? 2
    const out: PackSearchResult[] = []
    const seen = new Set<string>()
    for (const raw of queries) {
      const needle = normalize(raw)
      if (!needle) continue
      const words = needle.split(/\s+/).filter(Boolean)
      const matches: PackSearchResult[] = []
      for (const pack of ALL_PACKS) {
        if (pack.resident && !includeResident) continue
        if (this.hiddenPacks.has(pack.id)) continue
        const haystack = [pack.id, pack.title, pack.when, ...pack.members, ...(pack.requires ?? [])]
          .join(' ')
          .toLowerCase()
        let score = 0
        if (normalize(pack.id) === needle) score += 10
        if (normalize(pack.title).includes(needle)) score += 4
        for (const word of words) {
          if (haystack.includes(word)) score += 1
        }
        if (score > 0) matches.push({ pack, score })
      }
      matches.sort((a, b) => b.score - a.score || a.pack.id.localeCompare(b.pack.id))
      for (const match of matches.slice(0, limitPerQuery)) {
        if (seen.has(match.pack.id)) continue
        seen.add(match.pack.id)
        out.push(match)
      }
    }
    return out
  }

  /** Atomically load one batch. Any invalid pack rejects the whole batch. */
  load(ids: string[]): PackLoadResult {
    const requested = [...new Set(ids.map((id) => id.trim()).filter(Boolean))]
    if (requested.length === 0) {
      return {
        ok: false,
        loaded: [],
        already: [],
        addedTools: [],
        errors: ['No pack id.'],
        revision: this.revisionValue
      }
    }
    if (requested.length > 6) {
      return {
        ok: false,
        loaded: [],
        already: [],
        addedTools: [],
        errors: ['At most six packs can be loaded in one batch.'],
        revision: this.revisionValue
      }
    }

    const errors: string[] = []
    // Pinned packs are already available for this turn: report them as loaded without
    // touching the loaded set or persisting the selection.
    const hiddenRequested = requested.filter((id) => this.hiddenPacks.has(id))
    const visibleRequested = requested.filter((id) => !this.hiddenPacks.has(id))
    if (visibleRequested.length === 0) {
      return {
        ok: true,
        loaded: [],
        already: hiddenRequested,
        addedTools: [],
        errors: [],
        revision: this.revisionValue
      }
    }
    const expanded: string[] = []
    const visit = (id: string, trail: string[]): void => {
      const pack = PACK_BY_ID.get(id)
      if (!pack) {
        errors.push(`Unknown pack: ${id}`)
        return
      }
      if (pack.plane !== 'runtime') {
        errors.push(`${id} is a panel pack; use the panel or tool_load for panel capabilities.`)
        return
      }
      if (trail.includes(id)) {
        errors.push(`Dependency cycle: ${[...trail, id].join(' -> ')}`)
        return
      }
      for (const required of pack.requires ?? []) visit(required, [...trail, id])
      if (!expanded.includes(id)) expanded.push(id)
    }
    for (const id of visibleRequested) visit(id, [])

    if (errors.length === 0) {
      for (const id of expanded) {
        const pack = PACK_BY_ID.get(id)
        if (!pack || pack.resident) continue
        const missing = pack.members.filter((member) => !this.tools.has(member))
        if (missing.length > 0) {
          errors.push(`${id} is unavailable (missing: ${missing.join(', ')}).`)
        }
      }
    }

    const already = [
      ...expanded.filter((id) => this.loaded.has(id)),
      ...hiddenRequested
    ]
    const toLoad = expanded.filter((id) => !this.loaded.has(id) && !PACK_BY_ID.get(id)?.resident)

    if (errors.length > 0) {
      return {
        ok: false,
        loaded: [],
        already,
        addedTools: [],
        errors,
        revision: this.revisionValue
      }
    }

    const addedTools: string[] = []
    for (const id of toLoad) {
      const pack = PACK_BY_ID.get(id)
      if (!pack) continue
      this.loaded.add(id)
      for (const member of pack.members) {
        if (this.bound.has(member)) continue
        this.bound.add(member)
        addedTools.push(member)
      }
    }
    if (toLoad.length > 0) {
      this.revisionValue += 1
      this.persist()
    }
    return {
      ok: true,
      loaded: toLoad,
      already,
      addedTools,
      errors: [],
      revision: this.revisionValue
    }
  }

  /** Atomically unload one batch. Resident packs and unknown ids are rejected. */
  unload(ids: string[]): PackUnloadResult {
    const requested = [...new Set(ids.map((id) => id.trim()).filter(Boolean))]
    if (requested.length === 0) {
      return {
        ok: false,
        unloaded: [],
        protectedIds: [],
        errors: ['No pack id.'],
        revision: this.revisionValue
      }
    }
    const errors: string[] = []
    const protectedIds: string[] = []
    for (const id of requested) {
      const pack = PACK_BY_ID.get(id)
      if (!pack) {
        errors.push(`Unknown pack: ${id}`)
        continue
      }
      if (pack.plane !== 'runtime') {
        errors.push(`${id} is a panel pack; it is managed by the panel, not tool_unload.`)
        continue
      }
      if (this.hiddenPacks.has(id) || pack.members.some((member) => this.pinned.has(member))) {
        protectedIds.push(id)
        errors.push(`${id} is kept resident by team collaboration for this turn.`)
        continue
      }
      if (pack.resident) protectedIds.push(id)
    }
    if (errors.length > 0 || protectedIds.length > 0) {
      return {
        ok: false,
        unloaded: [],
        protectedIds,
        errors,
        revision: this.revisionValue
      }
    }

    const unloaded: string[] = []
    for (const id of requested) {
      const pack = PACK_BY_ID.get(id)
      if (!pack || !this.loaded.has(id)) continue
      this.loaded.delete(id)
      for (const member of pack.members) {
        if (!this.isMemberOfLoadedPack(member)) this.bound.delete(member)
      }
      unloaded.push(id)
    }
    if (unloaded.length > 0) {
      this.revisionValue += 1
      this.persist()
    }
    return {
      ok: true,
      unloaded,
      protectedIds: [],
      errors: [],
      revision: this.revisionValue
    }
  }

  private persist(): void {
    const lazy = [...this.loaded].filter((id) => !PACK_BY_ID.get(id)?.resident)
    if (this.topicId > 0) persistTopicRuntimePacks(this.topicId, this.loaded)
    this.onChanged?.(lazy)
  }

  private isMemberOfLoadedPack(toolName: string): boolean {
    for (const id of this.loaded) {
      const pack = PACK_BY_ID.get(id)
      if (pack?.members.includes(toolName)) return true
    }
    return false
  }

  private bindCorePacks(): void {
    for (const pack of CORE_PACKS) {
      if (!this.packAvailable(pack)) continue
      this.loaded.add(pack.id)
      for (const member of pack.members) {
        if (this.tools.has(member)) this.bound.add(member)
      }
    }
    // The meta pack is attached after the meta tools are built.
    this.loaded.delete('runtime:meta')
    for (const member of PACK_BY_ID.get('runtime:meta')?.members ?? []) this.bound.delete(member)
  }

  private packAvailable(pack: ToolPack): boolean {
    if (pack.members.length === 0) return false
    return pack.members.every((member) => this.tools.has(member))
  }
}

/** Human-readable card used by tool_search. */
export function formatPackCard(pack: ToolPack): string {
  const chain = pack.members.length > 0 ? pack.members.join(' -> ') : '(no tools)'
  const requires = pack.requires?.length ? `\n  requires: ${pack.requires.join(', ')}` : ''
  return [
    `[${pack.id}] ${pack.title} — ${pack.members.length} tools (runtime)`,
    `  when: ${pack.when}`,
    `  chain: ${chain}${requires}`,
    `  load: tool_load({ packs: ["${pack.id}"] })`
  ].join('\n')
}

/** Packs exposed to the turn-start router. */
export const ROUTABLE_PACKS = LAZY_PACKS.filter((pack) => pack.routable)
