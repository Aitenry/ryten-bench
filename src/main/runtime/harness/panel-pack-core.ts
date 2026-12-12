/** Pure panel-pack types and card formatting (no Electron / tool-registry imports). */
export type PanelDimension = 'tools' | 'skills' | 'mcpTools'

export interface PanelPackMember {
  dimension: PanelDimension
  value: string
}

export interface PanelPack {
  id: string
  title: string
  when: string
  plane: 'panel'
  source: 'system' | 'plugin' | 'mcp' | 'skill'
  /** Bilingual search aliases (e.g. the Chinese term for "library") for tool_search. */
  keywords?: string[]
  members: PanelPackMember[]
}

export function formatPanelCard(pack: PanelPack): string {
  return [
    `[${pack.id}] ${pack.title} — ${pack.members.length} selection(s) (panel/${pack.source})`,
    `  when: ${pack.when}`,
    `  members: ${pack.members.map((member) => member.value).join(', ')}`,
    `  load: tool_load({ packs: ["${pack.id}"] }) — applies next turn`
  ].join('\n')
}
