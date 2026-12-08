/**
 * Workflow-pack catalog for the 53 actively registered runtime tools.
 *
 * The router only covers five lazy runtime packs (delegate, goals, memory-admin, workflow, code).
 * Panel capabilities (system tools, plugins, skills, MCP) are not part of this catalog; they are
 * selected by the user or loaded through tool_search / tool_load / tool_unload.
 *
 * The catalog is closed: every registered tool belongs to exactly one runtime pack.
 */

export type ToolPlane = 'runtime' | 'panel'

export interface ToolPack {
  id: string
  title: string
  when: string
  plane: ToolPlane
  source: 'runtime'
  resident: boolean
  /** Feature-conditioned resident packs are present only when the feature is on. */
  condition?: 'mnemon' | 'writeSkills' | 'goal'
  members: string[]
  requires?: string[]
  /** Safe to preload with the turn-start router. */
  routable?: boolean
}

/** Core resident packs: 34 tools. */
export const CORE_PACKS: ToolPack[] = [
  {
    id: 'runtime:explore',
    title: 'File exploration',
    when: 'list, search, read or inspect files and documents',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    members: ['ls', 'glob', 'grep', 'read_file', 'read_document', 'read_image']
  },
  {
    id: 'runtime:edit',
    title: 'File editing',
    when: 'write, edit or patch files',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    members: ['write_file', 'edit_file', 'apply_patch']
  },
  {
    id: 'runtime:run',
    title: 'Commands and background jobs',
    when: 'run a command, read its output or manage a background job',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    members: ['execute', 'job_output', 'job_kill', 'job_list']
  },
  {
    id: 'runtime:terminal',
    title: 'Persistent terminal',
    when: 'keep an interactive terminal session open',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    members: ['terminal_open', 'terminal_send', 'terminal_read', 'terminal_close', 'terminal_list']
  },
  {
    id: 'runtime:history',
    title: 'Conversation history',
    when: 'search or read earlier conversations',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    members: ['session_search', 'conversation_read', 'conversation_list']
  },
  {
    id: 'runtime:todos',
    title: 'Todo board',
    when: 'track a multi-step task',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    members: ['write_todos', 'read_todos']
  },
  {
    id: 'runtime:ask',
    title: 'Ask the user',
    when: 'an answer needs a human decision',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    members: ['ask_user_question']
  },
  {
    id: 'runtime:memory-hot',
    title: 'Hot memory',
    when: 'read or write the injected working memory',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    condition: 'mnemon',
    members: ['memory_hot']
  },
  {
    id: 'runtime:catalog',
    title: 'Capability catalog',
    when: 'read exact tool, skill, MCP or model values',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    members: ['list_capabilities']
  },
  {
    id: 'runtime:meta',
    title: 'Workflow discovery',
    when: 'search, load or unload workflow packs',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    members: ['tool_search', 'tool_load', 'tool_unload']
  },
  {
    id: 'runtime:memory-recall',
    title: 'Memory recall and save',
    when: 'recall or store durable memory',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    condition: 'mnemon',
    members: ['memory_recall', 'memory_remember']
  },
  {
    id: 'runtime:memory-docs',
    title: 'Memory documents',
    when: 'search or manage memory documents',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    condition: 'mnemon',
    members: ['memory_document_search', 'memory_document_manage']
  },
  {
    id: 'runtime:learning',
    title: 'Skill authoring',
    when: 'create or patch a reusable skill',
    plane: 'runtime',
    source: 'runtime',
    resident: true,
    condition: 'writeSkills',
    members: ['skill_manage']
  }
]

/** Lazy packs: 19 tools. */
export const LAZY_PACKS: ToolPack[] = [
  {
    id: 'runtime:delegate',
    title: 'Delegation and subagents',
    when: 'create a subagent, delegate work, follow up or interrupt it',
    plane: 'runtime',
    source: 'runtime',
    resident: false,
    routable: true,
    requires: ['runtime:catalog'],
    members: ['agent_create', 'task', 'list_agents', 'send_message', 'interrupt_agent']
  },
  {
    id: 'runtime:goals',
    title: 'Long-running goals',
    when: 'create, inspect or update a goal that advances across turns',
    plane: 'runtime',
    source: 'runtime',
    resident: false,
    routable: true,
    condition: 'goal',
    members: ['create_goal', 'get_goal', 'update_goal']
  },
  {
    id: 'runtime:memory-admin',
    title: 'Memory Spaces admin',
    when: 'inspect or manage Memory Spaces',
    plane: 'runtime',
    source: 'runtime',
    resident: false,
    routable: true,
    members: [
      'memory_spaces',
      'memory_space_create',
      'memory_space_update',
      'memory_space_merge',
      'memory_evolution_status'
    ]
  },
  {
    id: 'runtime:memory-graph',
    title: 'Memory graph',
    when: 'traverse or edit relations between memories',
    plane: 'runtime',
    source: 'runtime',
    resident: false,
    members: ['memory_related', 'memory_link', 'memory_forget']
  },
  {
    id: 'runtime:workflow',
    title: 'Workflow orchestration',
    when: 'fan work out to many one-shot subagents',
    plane: 'runtime',
    source: 'runtime',
    resident: false,
    routable: true,
    members: ['workflow']
  },
  {
    id: 'runtime:code',
    title: 'Programmatic tool calls',
    when: 'loop, filter or aggregate read-only results in one call',
    plane: 'runtime',
    source: 'runtime',
    resident: false,
    routable: true,
    requires: ['runtime:explore'],
    members: ['run_code']
  },
  {
    id: 'runtime:ui',
    title: 'Next-step suggestions',
    when: 'offer optional next-step chips under the reply',
    plane: 'runtime',
    source: 'runtime',
    resident: false,
    members: ['suggest_actions']
  }
]

export const ALL_PACKS: ToolPack[] = [...CORE_PACKS, ...LAZY_PACKS]
export const PACK_BY_ID = new Map(ALL_PACKS.map((pack) => [pack.id, pack]))
export const ROUTABLE_PACK_IDS = LAZY_PACKS.filter((pack) => pack.routable).map((pack) => pack.id)
export const CORE_TOOL_NAMES = new Set(CORE_PACKS.flatMap((pack) => pack.members))
export const ALL_PACK_TOOL_NAMES = new Set(ALL_PACKS.flatMap((pack) => pack.members))

/** Validate the closed-catalog invariants. Throws on a programming error. */
export function validatePackCatalog(): void {
  const seen = new Map<string, string>()
  for (const pack of ALL_PACKS) {
    if (!pack.id.startsWith('runtime:')) throw new Error(`invalid runtime pack id: ${pack.id}`)
    for (const member of pack.members) {
      const owner = seen.get(member)
      if (owner) throw new Error(`tool ${member} belongs to both ${owner} and ${pack.id}`)
      seen.set(member, pack.id)
    }
  }
  if (CORE_TOOL_NAMES.size !== 34) {
    throw new Error(`core tool count is ${CORE_TOOL_NAMES.size}, expected 34`)
  }
  if (ALL_PACK_TOOL_NAMES.size !== 53) {
    throw new Error(`catalog tool count is ${ALL_PACK_TOOL_NAMES.size}, expected 53`)
  }
}

// Fail fast on a programming error instead of silently binding half a workflow.
validatePackCatalog()
