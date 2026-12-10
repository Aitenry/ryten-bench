import type { StructuredToolInterface } from '../../ai/tools'
import type {
  InteractionPolicy,
  ToolCapability
} from '../../../shared/harness/interaction/types'

/**
 * Capability registry for built-in tools.
 *
 * Tool construction sites stay focused on behavior; this table is the single declarative source of
 * "what a tool can do" for the interaction policy. Unknown tools (plugins / MCP / future builtins)
 * fall back to `external`, which Plan mode denies, so a new mutating tool cannot silently bypass
 * the plan gate.
 */
const BY_TOOL_NAME: Readonly<Record<string, readonly ToolCapability[]>> = {
  // File exploration (read-only)
  ls: ['fs.read'],
  glob: ['fs.read'],
  grep: ['fs.read'],
  read_file: ['fs.read'],
  read_document: ['fs.read'],
  read_image: ['fs.read'],
  session_search: ['fs.read'],
  conversation_read: ['fs.read'],
  conversation_list: ['fs.read'],
  list_capabilities: ['fs.read'],
  tool_search: ['fs.read'],
  skill: ['fs.read'],
  skill_search: ['fs.read'],

  // File mutation
  write_file: ['fs.write'],
  edit_file: ['fs.write'],
  apply_patch: ['fs.write'],

  // Process / terminal / code execution
  execute: ['process.exec'],
  run_code: ['process.exec'],
  job_output: ['process.exec'],
  job_kill: ['process.exec'],
  job_list: ['process.exec'],
  terminal_open: ['process.exec'],
  terminal_send: ['process.exec'],
  terminal_read: ['process.exec'],
  terminal_close: ['process.exec'],
  terminal_list: ['process.exec'],

  // Network
  web_search: ['network'],
  web_fetch: ['network'],

  // Task state
  read_todos: ['state.todo'],
  write_todos: ['state.todo'],

  // Durable memory writes are not read-only, even if the tool also reads.
  memory_hot: ['external'],

  // User interaction
  ask_user_question: ['question'],
  suggest_actions: ['question'],

  // Plan review
  exit_plan_mode: ['plan.review'],

  // Goal lifecycle (read and mutation are both gated while planning)
  get_goal: ['goal.lifecycle'],
  create_goal: ['goal.lifecycle'],
  update_goal: ['goal.lifecycle']
}

/** Capabilities of a tool; explicit metadata wins, then the registry, then a safe fallback. */
export function capabilitiesOf(tool: StructuredToolInterface): readonly ToolCapability[] {
  if (tool.capabilities && tool.capabilities.length > 0) return tool.capabilities
  const registered = BY_TOOL_NAME[tool.name]
  if (registered) return registered
  // The concurrency classifier is the existing "read-only/idempotent" signal; anything else is
  // treated as external and is therefore denied while Plan mode gates execution.
  return tool.isConcurrencySafe ? ['fs.read'] : ['external']
}

/** Whether every capability required by the tool is allowed by the policy. */
export function isToolAllowed(
  tool: StructuredToolInterface,
  policy: InteractionPolicy
): boolean {
  return capabilitiesOf(tool).every((capability) =>
    policy.allowedCapabilities.has(capability)
  )
}

/** Filter a tool list for the current interaction policy (visibility + hard gate at assembly). */
export function filterToolsByPolicy(
  tools: readonly StructuredToolInterface[],
  policy: InteractionPolicy
): StructuredToolInterface[] {
  return tools.filter((tool) => isToolAllowed(tool, policy))
}
