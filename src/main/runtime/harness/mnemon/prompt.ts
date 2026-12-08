import type { RuntimeMemoryController } from './runtime-memory'
import { RUNTIME_ENTRY_DELIMITER } from './types'

/**
 * Mnemon system prompt injection
 *
 * Two prompt sections:
 * - `mnemon:routing`: layered query boundaries (when to use which memory layer);
 * - `mnemon:runtime-memory`: USER.md / MEMORY.md content + saving rules.
 */

/** Layered query boundaries (routing section) */
export function buildRoutingSection(): string {
  return `\n\n## Memory System (Mnemon)
Three memory layers:
1. **Hot memory**: compact USER profile and project MEMORY, injected into every turn — immediately usable.
2. **Project Documents**: complete Markdown designs/procedures/handovers; read in full with memory_document_search.
3. **Long-term Memory Spaces**: stable insights accumulated across sessions; recall on demand with memory_recall.

Query order: current conversation and repository facts → hot memory (already in context) → project documents → long-term recall → cold references only when you need the full text.
If the user supplied the facts or the repository answers directly, do not recall just to "show memory".`
}

/** Hot memory content + saving rules (runtime-memory section) */
export function buildRuntimeMemorySection(controller: RuntimeMemoryController): string {
  const snapshot = controller.snapshot()
  const userEntries = snapshot.entries.filter((e) => e.target === 'user')
  const memoryEntries = snapshot.entries.filter((e) => e.target === 'memory')

  let section = `\n\n## Runtime Memory (injected every turn; check for duplicates before saving)
### User Profile (USER, capacity ${snapshot.targets.user.used}/${snapshot.targets.user.limit} bytes)`
  if (userEntries.length === 0) {
    section += `\n(none yet)`
  } else {
    section += `\n` + userEntries.map((e) => `- ${e.content}`).join('\n')
  }
  section += `\n\n### Project Memory (MEMORY, capacity ${snapshot.targets.memory.used}/${snapshot.targets.memory.limit} bytes)`
  if (memoryEntries.length === 0) {
    section += `\n(none yet)`
  } else {
    section += `\n` + memoryEntries.map((e) => `- ${e.content}`).join('\n')
  }
  section += `\n\n### Saving Rules
- **Hot memory (memory_hot)**: explicit preferences, stable conventions, environment facts, frequently reused lessons. target=user: identity/role/long-term preferences/communication style; target=memory: project/environment/decisions/conventions/lessons. importance=critical|normal|low sets compaction priority. Never add a verbatim duplicate; replace/remove need a unique substring.
- **Project Documents (memory_document_manage)**: designs, investigations, procedures, handovers with complete structure and rationale.
- **Long-term spaces (memory_remember)**: stable insights that must persist across tasks or benefit from graph relations and deep recall.
- **Skip**: questions, guesses, temporary progress, completed-work logs, raw dumps, secrets, and easily rediscovered repository facts.`
  return section
}

export { RUNTIME_ENTRY_DELIMITER }
