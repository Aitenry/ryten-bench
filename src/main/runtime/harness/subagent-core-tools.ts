/**
 * Core workspace tools every subagent receives even when `agent_create.tools` is omitted.
 *
 * `agent_create.tools` selects panel capabilities (web / schedule / materials / MCP / plugins);
 * it cannot name runtime-internal tools. Keeping this baseline separate makes the inheritance
 * contract explicit and testable: files can be inspected, commands can verify behavior, but write
 * tools stay out so an omitted `tools` cannot silently grant mutation.
 */
export const SUBAGENT_CORE_TOOL_NAMES = [
  'read_file',
  'read_image',
  'read_document',
  'ls',
  'glob',
  'grep',
  'execute'
] as const

export const SUBAGENT_CORE_TOOL_NAME_SET = new Set<string>(SUBAGENT_CORE_TOOL_NAMES)
