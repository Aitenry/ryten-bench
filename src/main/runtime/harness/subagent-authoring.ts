import { tool, type StructuredToolInterface } from '../../ai/tools'
import { z } from 'zod'
import { mainFormat } from '../../i18n'
import { getAgentToolTexts } from '../../i18n/tool-results-agent'
import { createSubAgentDefinition } from '../../services/harness/subagents'
import {
  SUBAGENT_DESCRIPTION_MAX_LENGTH,
  SUBAGENT_NAME_MAX_LENGTH,
  SUBAGENT_NAME_PATTERN,
  SUBAGENT_PROMPT_MAX_LENGTH
} from '../../../shared/harness/subagent'

/**
 * Subagent authoring tool (`agent_create`) — the main agent can "delegate the construction" of a
 * reusable subagent config.
 *
 * It writes through the same service path as the Settings "Agents" page
 * (`services/harness/subagents.ts`):
 * - validation/normalization/persistence/cache invalidation are shared, so there is only one set of
 *   rules;
 * - after creation it writes an `agent_config` row (isolated per workspace, kept across restarts)
 *   that the user can see and edit in Settings;
 * - the `task` tool re-resolves the subagent list at call time, so a just-created subagent can be
 *   dispatched **within the same turn**;
 * - the tool is mounted only on the main agent (lead); subagents get no authoring ability, which
 *   prevents recursive agent creation.
 *
 * The model authors an `agent_config` row (its fields map one-to-one to the authoring inputs).
 */
export interface AgentAuthoringContext {
  /** Current workspace id: configs are isolated per workspace and it must already exist */
  workspaceId: number
  /** Main agent tool names this turn (a new subagent inherits this list when `tools` is omitted) */
  availableToolNames: string[]
  /**
   * Skill ids that exist under the configured skills root (every skill, not only the main agent's
   * enabled subset): `agent_create` must reject ids that a run could never load.
   */
  availableSkillIds: string[]
}

export function createAgentAuthoringTool(ctx: AgentAuthoringContext): StructuredToolInterface {
  /** Default toolset: inherits the main agent's real tools this turn (internal tools are filtered out by the registry when building subagent tools) */
  const defaultTools = Array.from(new Set(ctx.availableToolNames))

  const schema = z.object({
    name: z
      .string()
      .min(1)
      .max(SUBAGENT_NAME_MAX_LENGTH)
      .describe(
        `Unique identifier (matches ${SUBAGENT_NAME_PATTERN}); also the task(subagent_type=...) value; must not collide.`
      ),
    display_name: z
      .string()
      .optional()
      .describe('Human-readable display name (optional; falls back to name).'),
    description: z
      .string()
      .min(1)
      .max(SUBAGENT_DESCRIPTION_MAX_LENGTH)
      .describe('One-line capability summary; shown in the task catalog.'),
    system_prompt: z
      .string()
      .min(1)
      .max(SUBAGENT_PROMPT_MAX_LENGTH)
      .describe(
        'Complete system prompt: role, working rules, output expectations. The subagent has its own toolset/model and does not see this history.'
      ),
    tools: z
      .array(z.string())
      .optional()
      .describe(
        `Selectable panel tool names (e.g. "materials-tools", "schedule-tasks", "web-tools", "mcp@<server>"). Call list_capabilities (kind:"tools") for exact values; expanded group names (materials_docs_read, web_fetch, …) are accepted and collapsed. Built-in runtime tools (task, read_file, execute, …) cannot be named here and are rejected. Omit to inherit the main agent's panel selection (${defaultTools.length} tools). Every subagent always receives the core workspace baseline: read_file, read_image, read_document, ls, glob, grep, execute (permission-gated, no write/edit).`
      ),
    model: z
      .string()
      .optional()
      .describe(
        'Optional "provider:model" override. Call list_capabilities (kind:"models") first for the enabled routes, their capability summary and the default; omit to inherit the main model.'
      ),
    skills: z
      .array(z.string())
      .optional()
      .describe(
        "Enabled skill ids from the system prompt's skills section; unknown ids are rejected. Omit for none."
      )
  })

  return tool(
    async (args) => {
      const m = getAgentToolTexts()
      const requestedSkills = Array.from(
        new Set((args.skills ?? []).map((id) => id.trim()).filter(Boolean))
      )
      const unknownSkills = requestedSkills.filter((id) => !ctx.availableSkillIds.includes(id))
      if (unknownSkills.length > 0) {
        // Same rule as the settings page: only skills that exist under the skills root can be
        // declared. A stored ghost id would silently load no skill on every run.
        return mainFormat(m.agentAuthoring.unknownSkills, {
          ids: unknownSkills.join(', '),
          available: ctx.availableSkillIds.join(', ') || m.subagent.noneAvailable
        })
      }
      try {
        const result = await createSubAgentDefinition({
          workspaceId: ctx.workspaceId,
          name: args.name,
          displayName: args.display_name,
          description: args.description,
          systemPrompt: args.system_prompt,
          tools: args.tools ?? defaultTools,
          model: args.model,
          skills: requestedSkills.length > 0 ? requestedSkills : undefined
        })
        return mainFormat(m.agentAuthoring.created, {
          name: result.config.name,
          id: result.id
        })
      } catch (err) {
        // A validation failure is an input error the model can fix itself: return readable text so
        // it can retry instead of failing the whole turn
        return mainFormat(m.agentAuthoring.failed, {
          message: err instanceof Error ? err.message : String(err)
        })
      }
    },
    {
      name: 'agent_create',
      description:
        'Create a reusable subagent definition for this workspace when no configured subagent fits. It persists (Settings → Agents), and task(subagent_type=<name>) can use it immediately, even later this turn. Prefer existing subagents; do not recreate one.',
      schema
    }
  )
}
