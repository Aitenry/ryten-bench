/**
 * Team-mode prompts and the delegation tools pinned while the mode is on.
 *
 * This module deliberately has no electron/database imports: the offline regression
 * suite asserts the exact resident-tool list and prompt wording without booting the app.
 */

/**
 * Delegation tools bound directly for the turn while team collaboration is enabled.
 *
 * They are NOT loaded through `runtime:delegate`: binding only marks them as present in
 * this turn's tool list, so turning the mode off returns them to their lazy pack.
 */
export const TEAM_RESIDENT_TOOL_NAMES = [
  'task',
  'agent_create',
  'list_agents',
  'send_message',
  'interrupt_agent'
] as const

/** Guidance appended outside team mode: delegation is still a lazy runtime pack there. */
export function delegationToolsLoadNote(): string {
  return `\n\n## Delegation tools
Call tool_search("delegate") and tool_load the returned pack before using task / agent_create.`
}

/** Team task board flow for the main agent (empty when disabled, adding no tokens). */
export function teamModePromptSection(
  enabled: boolean,
  options: { workspace?: boolean } = {}
): string {
  if (!enabled) return ''
  const hasWorkspace = options.workspace !== false
  const delegation = hasWorkspace
    ? 'task, agent_create, list_agents, send_message, interrupt_agent'
    : 'task, list_agents, send_message, interrupt_agent'
  return `\n\n## Team workflow (enabled)
You are the lead; every subagent is a member. In this conversation the delegation tools are already bound
and ready: ${delegation}. Do not call tool_search or
tool_load for delegation. tool_search / tool_load stay available for other capabilities (skills,
MCP/plugin packs, other runtime packs) — use them only when you need those.

All of you share one task board. For any multi-step or delegated work, follow this sequence:
1. Read the board first: team_task_list. Reuse existing tasks; never duplicate them.
2. Plan one task per deliverable with team_task_create: subject = the deliverable, description = instructions
   and acceptance criteria, blockedBy = real dependencies, writeScopes = paths this task may write
   (advisory, not a lock).
3. Choose the worker: task(subagent_type=...) for a configured subagent.${hasWorkspace ? ' If none fits, call\n   list_capabilities, then agent_create once, then task.' : ''} In the delegation prompt include the task id:
   "Your task id is task-3; claim it with team_task_claim before starting."
4. Dispatch without blocking: task returns a session id. Keep working on independent tasks; call
   job_output(job_id, wait=true) only when blocked on that result. Use send_message to add instructions
   or continue an agent, and interrupt_agent when it is off track.
5. Reconcile before finishing: team_task_list again. Every task must be completed or explicitly reported
   blocked; release or reassign stale in_progress tasks (team_task_update with ownerId=""). An in_progress
   task nobody is working on reads as stuck in the top bar.

Rules: claim before work; complete as soon as the deliverable exists; the lead may update any task and
reassign owners, a member only its own; pass expectedRevision from the list and re-read on a mismatch;
at most 200 active tasks.${hasWorkspace ? '' : '\nNo workspace is attached, so agent_create is unavailable: keep the board for your own plan and tell the user delegation needs a workspace.'}`
}

/** Team collaboration guidance for subagents (they are members, not leads). */
export function subagentTeamPromptSection(enabled: boolean): string {
  return enabled
    ? `\n\n## Team task board
You are a member of a team led by the main agent; you cannot delegate further. If your instructions name a
task id, claim it with team_task_claim before working. Otherwise call team_task_list and claim the task that
matches your assignment. When the deliverable is ready, mark it completed with team_task_update. If you cannot
finish, report the blocker in your final answer; do not claim work you will not do.`
    : ''
}
