/**
 * Dynamic `## Skill Loading` prompt.
 *
 * The section is generated every turn because the correct instruction depends on runtime state:
 *   - selected skills: the `skill` tool exists and the prompt explains TOC/section reads;
 *   - no selected skills but skills exist on disk: the model must discover and load one through
 *     the resident `tool_search` / `tool_load` panel tools (they apply on the next turn);
 *   - no skills on disk: emit nothing;
 *   - tool packs disabled (kill switch): do not name tools that are not mounted; ask the user.
 *
 * Kept dependency-free so all four states are regression-testable without Electron.
 */

export interface SkillLoadingState {
  /** At least one directory with SKILL.md exists under the configured skills root. */
  hasSkillsOnDisk: boolean
  /** Number of skills enabled for this turn (`this.skills.length`). */
  selectedCount: number
  /** Whether tool_search / tool_load are mounted (the normal build has them). */
  toolPacks: boolean
  /** Unattended turn: there is no next turn in which a tool_load selection could take effect. */
  nonInteractive?: boolean
}

export function buildSkillLoadingSection(state: SkillLoadingState): string {
  if (!state.hasSkillsOnDisk) return ''
  if (state.selectedCount > 0) {
    return `\n\n## Skill Loading
Selected skills are indexed below. Call \`skill({ name })\` first to get the table of contents. For long skills, read only the needed section with \`skill({ name, section })\`, or locate it with \`skill_search\`. Load the relevant instructions before acting; do not guess a skill body from its description.`
  }

  if (state.nonInteractive) {
    return `\n\n## Skill Loading
No skill is selected for this session. Continue without one; this is an unattended run, so do not call tool_load and do not claim to have read a skill body.`
  }

  if (state.toolPacks) {
    return `\n\n## Skill Loading
No skill is selected for this session. Do not claim or follow a skill body yet.

If the task likely matches a reusable skill:
1. Call \`tool_search({ queries: [...] })\` to find a \`skill:<id>\` panel pack, or \`list_capabilities({ kind: "skills" })\` to browse all available skills.
2. Call \`tool_load({ packs: ["skill:<id>"] })\`. This adds the skill to this session, but it takes effect on the next turn.
3. Tell the user the skill will be available next turn. Do not claim to have read its body in this turn.

If no skill matches, continue without one or ask the user to select a skill in the Skills menu.`
  }

  return `\n\n## Skill Loading
No skill is selected for this session, and dynamic skill loading is unavailable. If the task needs a reusable procedure, ask the user to select a skill in the composer's Skills menu.`
}
