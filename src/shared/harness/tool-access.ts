/**
 * Tool-name classification shared by the permission gate, tool packs and presentation.
 *
 * These lists are **security inputs**: the permission plane decides whether a call may write,
 * execute or run model-written code based on the tool name, while the workflow packs decide which
 * tools are resident. They used to be copy-pasted literals in `runtime/harness/permission.ts`,
 * `tool-packs.ts` and `services/harness/tool-presentation.ts`, so a rename could silently drop a
 * tool out of the gate. Keep the names here and derive the sets from these arrays.
 *
 * Names not listed here are classified as `external` (unknown = conservative: MCP and plugin tools
 * take this path and require capability checks).
 */

/** Tools that modify the user's workspace (or open a shell that can). */
export const WRITE_TOOL_NAMES = [
  'write_file',
  'edit_file',
  'apply_patch',
  // Plugin workshop draft edits happen in the workshop directory but still count as writes.
  'plugin_draft'
] as const

/**
 * Tools the tool layer only offers in the `danger-full-access` permission mode.
 *
 * - `terminal_open` / `terminal_send` drive a persistent shell that runs arbitrary commands as the
 *   user and is **not sandboxed**;
 * - `run_code` executes model-written JavaScript inside the app process (`node:vm` is not a
 *   security boundary).
 *
 * The tool implementations refuse these calls in every other mode. The permission plane must use
 * the **same** mode rule (a dedicated access category + `danger-only` denial) instead of treating
 * them as ordinary workspace writes: otherwise the policy says "allow" and the tool then hard-refuses,
 * so no approval prompt is ever shown and the model reads two different refusal wordings.
 */
export const DANGER_FULL_ACCESS_TOOL_NAMES = [
  'terminal_open',
  'terminal_send',
  'run_code'
] as const

/** True when the tool layer only allows this tool in `danger-full-access`. */
export function requiresDangerFullAccessTool(toolName: string): boolean {
  return (DANGER_FULL_ACCESS_TOOL_NAMES as readonly string[]).includes(toolName)
}

/**
 * Tools that build or execute **model-written code** (the plugin workshop). `plugin_verify`
 * `require`s and runs the draft's `main.cjs` in the main process, so these need per-call approval
 * under restricted modes.
 */
export const CODE_EXEC_TOOL_NAMES = ['plugin_build', 'plugin_verify', 'plugin_publish'] as const

/** Tools that execute shell commands. */
export const EXEC_TOOL_NAMES = ['execute'] as const

/** Model-side persistent terminal tools (line-mode sessions; observed by the terminal panel and chat cards) */
export const TERMINAL_TOOL_NAMES = [
  'terminal_open',
  'terminal_send',
  'terminal_read',
  'terminal_close',
  'terminal_list'
] as const

/**
 * Read-only / side-effect-free allowlist.
 *
 * Deliberately enumerated instead of guessed by name prefix (`read_*`/`get_*`): tools such as
 * `memory_remember` and `write_todos` contain write verbs but write the app's own data, not the
 * user's files, so they belong to this plane. Anything not listed becomes `external`.
 */
export const READ_TOOL_NAMES = [
  // File reading and search
  'read_file',
  'read_image',
  'read_document',
  'ls',
  'glob',
  'grep',
  // Historical session search
  'session_search',
  'conversation_read',
  'conversation_list',
  // Persistent terminal reads/cleanup
  'terminal_read',
  'terminal_close',
  'terminal_list',
  // Capability catalog
  'list_capabilities',
  // Suggestion chips
  'suggest_actions',
  // Local tools
  'get_time',
  'get_weather',
  // Network reads
  'web_fetch',
  'web_search',
  // MCP resources
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
  // Skills
  'skill',
  'skill_search',
  // Deliverable declaration
  'present',
  // App-owned scheduling data
  'schedule_create',
  'schedule_list',
  'schedule_view',
  'schedule_edit',
  // Interaction and orchestration
  'ask_user_question',
  'exit_plan_mode',
  'write_todos',
  'read_todos',
  'create_goal',
  'get_goal',
  'update_goal',
  'job_list',
  'job_output',
  'job_kill',
  'send_message',
  'interrupt_agent',
  'list_agents',
  'task',
  'workflow',
  // Team task board (app-owned data)
  'team_task_create',
  'team_task_claim',
  'team_task_get',
  'team_task_list',
  'team_task_update',
  // Memory (app-owned data)
  'memory_spaces',
  'memory_recall',
  'memory_related',
  'memory_document_search',
  'memory_hot',
  'memory_document_manage',
  'memory_remember',
  'memory_link',
  'memory_forget',
  'memory_space_create',
  'memory_space_update',
  'memory_space_merge',
  'memory_evolution_status'
] as const

/** Union of every explicitly classified tool name. */
export const CLASSIFIED_TOOL_NAMES = [
  ...WRITE_TOOL_NAMES,
  ...DANGER_FULL_ACCESS_TOOL_NAMES,
  ...CODE_EXEC_TOOL_NAMES,
  ...EXEC_TOOL_NAMES,
  ...READ_TOOL_NAMES
] as const

/**
 * Built-in tools whose verbose results are projected before they reach the renderer (the chat
 * card only needs metadata; the body is opened in the right-side panel or the details store).
 */
export const PROJECTED_TOOL_NAMES = [
  'read_file',
  'read_image',
  'write_file',
  'edit_file',
  'apply_patch',
  'str_replace_editor',
  'ls',
  'glob',
  'grep',
  'execute',
  ...TERMINAL_TOOL_NAMES,
  'present'
] as const

/** Projected tools whose result details are stored separately and opened from the card. */
export const DETAIL_TOOL_NAMES = ['ls', 'glob', 'grep', 'execute', ...TERMINAL_TOOL_NAMES] as const

export type ClassifiedToolName = (typeof CLASSIFIED_TOOL_NAMES)[number]
