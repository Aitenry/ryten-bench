/**
 * Panel-plane workflow packs: system tools, plugin tools, skills and MCP servers.
 *
 * The router never selects these; the model reaches them through tool_search / tool_load, or the
 * user checks them in the composer. A panel pack is a *selection* value (a group entry, a plugin
 * tool, a skill id or mcp@server), not a runtime tool instance. Loading one writes the session
 * selection and applies on the next turn.
 */
import {
  MATERIALS_TOOL_GROUP,
  SCHEDULE_TOOL_GROUP,
  WEB_TOOL_GROUP,
  mcpNamespace,
  mcpServerGroupValue
} from '../../../shared/harness/mcp'
import { HARNESS_TOOL_CONTRIBUTION, type PluginToolContribution } from '../../plugins/tool-contract'
import { listContributionEntries } from '../../plugins/contributions'
import { mcpServerViews } from './mcp'
import { loadSkills } from './skills-core'

import type { PanelPack, PanelPackMember } from './panel-pack-core.ts'
export type { PanelPack, PanelPackMember } from './panel-pack-core.ts'

export interface PanelPackCatalogOptions {
  skillsPath?: string
}

function toolMember(value: string): PanelPackMember {
  return { dimension: 'tools', value }
}

export function listPanelPacks(options: PanelPackCatalogOptions = {}): PanelPack[] {
  // Chinese keywords are runtime matching data (users may query in Chinese); escaped as \uXXXX so code-facing source text stays English.
  const packs: PanelPack[] = [
    {
      id: 'system:web',
      title: 'Web search and fetch',
      when: 'search the web or fetch a page',
      plane: 'panel',
      source: 'system',
      keywords: ['web', 'search', 'fetch', '\u7F51\u9875', '\u641C\u7D22', '\u6293\u53D6'],
      members: [toolMember(WEB_TOOL_GROUP)]
    },
    {
      id: 'system:materials',
      title: 'Materials library',
      when: 'search or read the materials library',
      plane: 'panel',
      source: 'system',
      keywords: [
        'library',
        'materials',
        'documents',
        'todos',
        'knowledge base',
        'wiki',
        '\u8D44\u6599\u5E93',
        '\u6587\u6863',
        '\u5F85\u529E',
        '\u77E5\u8BC6\u5E93',
        '\u7B14\u8BB0'
      ],
      members: [toolMember(MATERIALS_TOOL_GROUP)]
    },
    {
      id: 'system:schedule',
      title: 'Scheduled tasks',
      when: 'create or manage recurring or fixed-time tasks',
      plane: 'panel',
      source: 'system',
      keywords: [
        'schedule',
        'reminder',
        'cron',
        '\u5B9A\u65F6',
        '\u63D0\u9192',
        '\u8BA1\u5212\u4EFB\u52A1'
      ],
      members: [toolMember(SCHEDULE_TOOL_GROUP)]
    },
    {
      id: 'system:local',
      title: 'Time and weather',
      when: 'read the current time or weather',
      plane: 'panel',
      source: 'system',
      keywords: ['time', 'weather', 'clock', '\u65F6\u95F4', '\u5929\u6C14', '\u65F6\u949F'],
      members: [toolMember('get_time'), toolMember('get_weather')]
    },
    {
      id: 'system:deliverables',
      title: 'Deliverables',
      when: 'declare finished files or knowledge-base documents',
      plane: 'panel',
      source: 'system',
      keywords: ['deliverable', 'present', '\u4EA4\u4ED8\u7269', '\u6587\u4EF6', '\u6210\u679C'],
      members: [toolMember('present')]
    }
  ]

  const pluginTools = new Map<string, string[]>()
  for (const entry of listContributionEntries<PluginToolContribution>(HARNESS_TOOL_CONTRIBUTION)) {
    const name = entry.value?.info?.name
    if (!name) continue
    const list = pluginTools.get(entry.pluginId) ?? []
    list.push(name)
    pluginTools.set(entry.pluginId, list)
  }
  for (const [pluginId, members] of pluginTools) {
    packs.push({
      id: `plugin:${pluginId}`,
      title: `Plugin: ${pluginId}`,
      when: 'use a tool contributed by this plugin',
      plane: 'panel',
      source: 'plugin',
      keywords: ['plugin', '\u63D2\u4EF6', pluginId],
      members: members.map(toolMember)
    })
  }

  for (const skill of loadSkills({ skillsPath: options.skillsPath, includeContent: false })) {
    packs.push({
      id: `skill:${skill.id}`,
      title: `Skill: ${skill.name}`,
      when: skill.description || 'load a reusable skill',
      plane: 'panel',
      source: 'skill',
      keywords: ['skill', '\u6280\u80FD', skill.id],
      members: [{ dimension: 'skills', value: skill.id }]
    })
  }

  for (const view of mcpServerViews()) {
    const name = view.config.name
    packs.push({
      id: `mcp:${name}`,
      title: `MCP: ${name}`,
      when: 'use a tool exposed by this MCP server',
      plane: 'panel',
      source: 'mcp',
      keywords: ['mcp', '\u670D\u52A1\u5668', name],
      members: [{ dimension: 'mcpTools', value: mcpServerGroupValue(mcpNamespace(name)) }]
    })
  }

  return packs
}

export function panelPackById(
  id: string,
  options: PanelPackCatalogOptions = {}
): PanelPack | undefined {
  return listPanelPacks(options).find((pack) => pack.id === id)
}
