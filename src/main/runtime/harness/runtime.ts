import { BaseChatModel } from '../../ai/chat-model'
import { BaseMessage, HumanMessage } from '../../ai/messages'
import type { StructuredToolInterface } from '../../ai/tools'
import logger from 'electron-log'
import type { SubAgentConfig } from '../../services/harness/types'
import {
  buildAgentGraph,
  buildGraphInput,
  MAX_TOOL_CALLS,
  MIN_TOOL_CALLS,
  type QueueRef
} from './agent'
import type { ModelUsageRecord } from './usage'
import { buildFsTools } from './fs-backend'
import { buildTodoTools, todoStore } from './todo'
import { buildGoalTools, goalStore } from './goal'
import { buildExitPlanModeTool, planModeStore } from './plan-mode'
import { buildJobTools, jobsRegistry } from './jobs'
import { buildAskUserTool, questionService } from './ask'
import { buildSubagentControlTools, subagentSessions } from './subagent-sessions'
import { SUBAGENT_CORE_TOOL_NAME_SET } from './subagent-core-tools.ts'
import { buildTeamTools, teamStore } from './team'
import { buildWorkflowTool } from './workflow'
import { buildSkillsPromptSection, hasSkillFiles, loadSkills, type SkillInfo } from './skills-core'
import { buildSkillTool } from './skill-tool'
import { buildSkillSearchTool } from './skill-search-tool'
import { buildSkillLoadingSection } from './skill-loading'
import { buildSkillExperienceSection, type SkillExperienceResult } from './skill-experience'
import { buildSessionSearchTools } from './session-search'
import { buildTerminalTools } from './terminal-tools'
import { buildRunCodeTool } from './run-code-tool'
import { buildSuggestActionsTool } from './suggest-actions'
import {
  buildSubAgentTools as buildSubAgentToolsFromRegistry,
  buildTools,
  expandSelectionToolNames,
  listAvailableTools
} from '../../tools/harness/builders'
import { buildListCapabilitiesTool } from '../../tools/harness/capabilities'
import { LIST_CAPABILITIES_TOOL_NAME } from '../../../shared/harness/mcp'
import { createTaskTool } from './subagent'
import { createAgentAuthoringTool } from './subagent-authoring'
import { resolveSubAgentModelSpec } from './subagent-model'
import {
  TEAM_RESIDENT_TOOL_NAMES,
  delegationToolsLoadNote,
  teamModePromptSection,
  teamModeStore
} from './team-mode'
import {
  buildWorkStateSection,
  buildWorkStateSnapshot,
  getWorkStatePromptMode,
  recordWorkStateMetrics
} from './work-state-prompt'
import { listEnabledSubAgents } from '../../services/harness/subagents'
import { permissionGate } from './permission-gate'
import { guardTools } from './permission-guard'
import { sandboxPromptSection } from './permission'
import { RecordQueue, startGraphStream, invokeGraph, type GraphRunOptions } from './graph'
import { SpillStore } from './spill'
import type { MnemonComponent } from './mnemon'
import { buildEvolutionStatusTool, buildSkillManageTool } from './evolution/tool'
import { buildEvolutionPromptSection } from './evolution/prompt'
import { scanContent } from './evolution/security'
import { SkillStore } from './evolution/skills'
import { getEvolutionStateStore } from './evolution/state'
import { normalizeEvolutionConfig, type EvolutionConfig } from './evolution/types'
import { setTopicRuntimePacks } from '../../database/mapper/topic-agent-config'
import { ToolPackRegistry } from './tool-registry.ts'
import { buildToolPackTools } from './tool-pack-tools.ts'
import { listPanelPacks } from './panel-packs.ts'
import { buildInteractionSystemPrompt } from './prompts/sections'
import { filterToolsByPolicy } from './tool-capabilities'
import { resolveInteractionPolicy } from '../../../shared/harness/interaction/policy'
import type {
  InteractionPolicy,
  InteractionState,
  TurnIntent
} from '../../../shared/harness/interaction/types'
import { PLAN_REVIEW_KIND } from '../../../shared/harness/types'
import { loadPanelPacks, unloadPanelPacks } from './panel-pack-loader.ts'
import { routeRuntimePacks } from './tool-router.ts'
import { ALL_PACK_TOOL_NAMES } from './tool-packs.ts'
import type { RuntimeStream } from './types'
import type {
  MemoryInjection,
  TurnMeta,
  AgentInjection,
  SubAgentMainModelDescriptor
} from '../../services/harness/types'

/**
 * AgentRuntime — declarative component assembly entry point (declarative configuration plus
 * coordination)
 *
 * Component dependencies (inject):
 * - file toolset <- workspacePath / memoryPath (not active without a mount)
 * - memory <- memoryPath + workspaceId (not injected when unconfigured)
 * - skills <- skillsPath + enabledSkills (not injected when unconfigured)
 * - subagents <- subAgents + model resolver (the task tool is always mounted; without config its
 *   description guides the agent to build one with agent_create)
 *
 * One Runtime instance per request (good isolation).
 */

/** Rita base persona (unchanged from the previous version) */
const RITA_BASE_PROMPT = `Your name is Rita. You are a helpful assistant.

You are in a continuous conversation with the user; every message in the harness history is a genuine prior exchange with this user.
- "Previous"/"last time" questions: use the conversation history. Never claim you cannot see or remember earlier messages.
- Multi-step work: keep write_todos current — complete items as you finish, and end the turn with no item left in_progress. Exception: you are deliberately handing back mid-work, e.g. waiting for an answer.
- Processes that never exit (dev servers, watchers, long builds): call execute with run_in_background=true; keep working or summarize, read output with job_output, stop with job_kill when done.
- Reply in the user's language; stay concise and natural.`

export interface AgentRuntimeOptions {
  /** An already created BaseChatModel instance (provided by ProviderService) */
  model: BaseChatModel
  /** Business tool list (the 8 built-in AI tools) */
  tools: StructuredToolInterface[]
  /** Agent definition list */
  subAgents: SubAgentConfig[]
  /** Skills directory (a subdirectory containing SKILL.md is a skill); empty disables skills */
  skillsPath?: string
  /** Enabled skill ids; undefined means all are enabled */
  enabledSkills?: string[]
  /** AI workspace directory (mounted as the virtual /) */
  workspacePath?: string
  /** Memory storage root; empty disables memory */
  memoryPath?: string
  /** Current workspace id */
  workspaceId: number
  /** Main model descriptor at spawn time (persisting background subagent sessions, cold resume; default = current default provider) */
  modelDescriptor?: SubAgentMainModelDescriptor
  /**
   * Unattended turn (scheduled task): no human is present to answer or approve anything.
   *
   * Suppresses the interactive tools (`ask_user_question`, plan approval, suggestion chips) and makes
   * the permission gate deny approval-required calls immediately instead of suspending the turn
   * forever. A scheduled run must always reach a reply on its own.
   */
  nonInteractive?: boolean
  /** Mnemon memory component (process-level singleton, injected by HarnessService) */
  mnemon?: MnemonComponent
  /** Self-evolution settings (nudge intervals, write permissions); defaults apply when omitted */
  evolution?: EvolutionConfig
  /** Total tool-call cap (the model-level "tool call rounds"; defaults to the built-in value) */
  maxToolCalls?: number
  /**
   * Opt-in workflow packs: bind the 34-tool core plus routed/loaded runtime packs instead of all
   * built-ins. Default false preserves the pre-pack behaviour during rollout.
   */
  toolPacks?: boolean
  /** Lazy runtime packs restored from topic_agent_config (restart persistence). */
  initialRuntimePacks?: string[]
  /**
   * Whether the model routed for this turn declares image input support (models-profile's
   * supports_image_input).
   * Passed to the file toolset as the runtime gate for read_image (false = refuse).
   */
  supportsImageInput?: boolean
  /**
   * Called every time real usage is sampled during generation (the accumulated records of the
   * turn).
   *
   * Not the same as `onUsage` at stream end (used for persistence): this fires once per model
   * round-trip, and the IPC layer uses it to push "N calls / X tokens so far this turn" to the
   * input footer for live display; without it usage is collected but not pushed (non-streaming
   * paths, background subagents, etc.).
   */
  onUsageRecord?: (records: ModelUsageRecord[]) => void
}

function dedupeTools(tools: StructuredToolInterface[]): StructuredToolInterface[] {
  const map = new Map<string, StructuredToolInterface>()
  for (const tool of tools) if (!map.has(tool.name)) map.set(tool.name, tool)
  return [...map.values()]
}

/** Text of the last human message; the router sees the request, not tool results. */
function lastUserText(messages: BaseMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!(message instanceof HumanMessage)) continue
    if (typeof message.content === 'string') return message.content
    if (Array.isArray(message.content)) {
      return message.content
        .map((block) =>
          block && typeof block === 'object' && 'text' in block ? String(block.text ?? '') : ''
        )
        .join(' ')
    }
    return ''
  }
  return ''
}

export class Runtime {
  private readonly opts: AgentRuntimeOptions
  private readonly fsTools: StructuredToolInterface[]
  private readonly queueRef: QueueRef = {}
  /** Spill-store reference: created per topicId on stream/invoke (subagent graphs share the same request's instance through it) */
  private readonly spillRef: { current?: SpillStore } = {}
  /** This turn's model usage collection (one real usage_metadata pushed per model call) */
  private usageRecords: ModelUsageRecord[] = []
  private readonly taskTool?: StructuredToolInterface
  /** Authoring tool exclusive to the main agent: delegates building reusable subagent configs (not mounted in subagent graphs) */
  private readonly authoringTool?: StructuredToolInterface
  private readonly workflowTool: StructuredToolInterface
  private readonly systemPrompt: string
  /** Skills enabled this turn (the system prompt only indexes them; the skill tool loads bodies on demand) */
  private readonly skills: SkillInfo[]
  /** Whether any SKILL.md exists on disk (drives the no-selection dynamic-loading prompt) */
  private readonly skillsOnDisk: boolean
  /** Cached per-turn experience digest (prompt + memoryInjection must show the same content) */
  private skillExperienceCache?: SkillExperienceResult
  /** Agent-managed skill store (only when a skills root is configured) */
  private readonly skillStore?: SkillStore
  private readonly mnemon?: MnemonComponent
  /** Normalized self-evolution config (drives skill_manage/status tools and prompt guidance) */
  private readonly evolution: EvolutionConfig
  /** Graph recursion cap: far wider than the tool-call guard (about 2 node steps per round plus
   *  wrap-up headroom), so the tool guard fires first; even if it is hit, graph.ts wraps up
   *  gracefully (no error). */
  private readonly recursionLimit: number
  /** Total tool-call cap (the model-level "tool call rounds") */
  private readonly maxToolCalls: number
  /**
   * Topic id for this turn (reassigned on every stream/invoke).
   *
   * Why keep a copy on Runtime: tool wrapping (the permission gate) needs a fallback topic at
   * assembly time — subagent subgraphs carry no configurable, so tool calls cannot see topicId and
   * must fall back to this.
   */
  private currentTopicId = 0
  /** Workflow-pack registry for the current turn (undefined when the opt-in is off). */
  private toolRegistry?: ToolPackRegistry
  /** Panel tools built mid-turn from a model tool_load (system/plugin tools bind immediately). */
  private dynamicPanelTools: StructuredToolInterface[] = []
  private panelRevision = 0
  /** Last human message of this turn, used by the turn-start router. */
  private currentTurnText = ''
  /** Packs forced by turn state (goal round), independent of the router. */
  private forcedRuntimePacks: string[] = []
  /** Explicit turn intent (set before tool assembly; prompt sections and policy read it). */
  private currentIntent: TurnIntent = { kind: 'chat' }
  /** Resolved interaction policy for this turn (single source of truth for prompt/tool gating). */
  private currentPolicy: InteractionPolicy = resolveInteractionPolicy({
    planActive: false,
    planReviewPending: false,
    goal: null
  })
  /** Unfiltered tools assembled for this turn; dynamic gating filters them on each model call. */
  private rawTools: StructuredToolInterface[] = []

  constructor(opts: AgentRuntimeOptions) {
    this.opts = opts
    this.maxToolCalls = Math.max(MIN_TOOL_CALLS, Math.floor(opts.maxToolCalls ?? MAX_TOOL_CALLS))
    this.recursionLimit = this.maxToolCalls * 2 + 20
    this.mnemon = opts.mnemon
    this.evolution = normalizeEvolutionConfig(opts.evolution)
    this.skillStore = opts.skillsPath
      ? new SkillStore({ root: opts.skillsPath, scan: scanContent })
      : undefined
    this.fsTools = buildFsTools({
      workspacePath: opts.workspacePath,
      memoryPath: opts.memoryPath,
      // File change history is owned by the workspace (every model write leaves a traceable,
      // revertible record)
      workspaceId: opts.workspaceId,
      // Vision gate: read_image only runs when the model declares image input support
      supportsImageInput: opts.supportsImageInput
    })
    this.skillsOnDisk = hasSkillFiles(opts.skillsPath)
    this.skills = loadSkills({
      skillsPath: opts.skillsPath,
      enabledSkills: opts.enabledSkills
    })
    this.systemPrompt = this.buildSystemPrompt()

    // The task tool is always mounted: with no configured subagents its description guides the
    // main agent to build one with agent_create; reloadSubAgents re-resolves the config **at call
    // time**, so a just-created agent can be dispatched immediately within the same turn.
    this.taskTool = createTaskTool({
      subAgents: opts.subAgents,
      mainModel: opts.model,
      resolveModel: (spec) => this.resolveSubAgentModel(spec),
      buildTools: (sa) => this.buildSubAgentTools(sa),
      queue: this.queueRef,
      spillRef: this.spillRef,
      recursionLimit: this.recursionLimit,
      maxToolCalls: this.maxToolCalls,
      mainModelDescriptor: opts.modelDescriptor,
      // Per-subagent memory root:
      // <memoryPath>/workspace-<wsId>/sub-agents/<name>/memories/AGENTS.md
      memoryPath: opts.memoryPath,
      // Skills directory: subagents get skills filtered by their declared list
      skillsPath: opts.skillsPath,
      reloadSubAgents: () => listEnabledSubAgents(opts.workspaceId)
    })

    // The authoring tool is main-agent only: it turns "create a subagent config" into a delegable
    // tool call (same service layer as the settings page). Without a workspace, agent_config has
    // no owner, so it is not mounted.
    if (opts.workspaceId > 0) {
      this.authoringTool = createAgentAuthoringTool({
        workspaceId: opts.workspaceId,
        // Mounted names (groups already expanded): the service maps them back to selector values
        availableToolNames: opts.tools.map((tool) => tool.name),
        // Validation source for agent_create.skills: every skill on disk, not only the main agent's
        // enabled subset (a subagent's skill list is independent of the session selection)
        availableSkillIds: loadSkills({
          skillsPath: opts.skillsPath,
          includeContent: false
        }).map((skill) => skill.id)
      })
    }

    // Workflow tool: script-driven multi-agent fan-out (subagents get business + file tools, which
    // prevents recursive nesting)
    this.workflowTool = buildWorkflowTool({
      mainModel: opts.model,
      resolveModel: (spec) => this.resolveSubAgentModel(spec),
      // Workflow subagents are also gated by the permission gate (tools are assembled only when
      // actually invoked, using the current this.currentTopicId as the topic)
      buildAgentTools: () => this.guard([...this.opts.tools, ...this.fsTools]),
      recursionLimit: this.recursionLimit,
      maxToolCalls: this.maxToolCalls,
      spillRef: this.spillRef
    })

    logger.info(
      `[Runtime] initialized (recursionLimit=${this.recursionLimit}, maxToolCalls=${this.maxToolCalls}, fsTools=${this.fsTools.length}, subAgents=${opts.subAgents.length}, taskTool=${this.taskTool ? 'yes' : 'no'}, authoringTool=${this.authoringTool ? 'yes' : 'no'}, mnemon=${this.mnemon ? `yes(${this.mnemon.tools.length} tools)` : 'no'}, workspacePath=${opts.workspacePath ?? 'disabled'}, memoryPath=${opts.memoryPath ?? 'disabled'}, skillsPath=${opts.skillsPath ?? 'disabled'})`
    )
  }

  /** Resolve the shared interaction state from the stores for one topic. */
  private interactionState(topicId: number): InteractionState {
    const pending = questionService.getPending(topicId)
    return {
      // Unattended turns cannot approve a plan, so plan mode is not active for them.
      planActive: !this.opts.nonInteractive && planModeStore.isActive(topicId),
      planReviewPending:
        pending?.questions.some((question) => question.kind === PLAN_REVIEW_KIND) ?? false,
      goal: goalStore.peek(topicId)
    }
  }

  /** Resolve intent/policy once per turn, before tools and prompts are assembled. */
  private prepareInteraction(topicId: number, turnMeta?: TurnMeta): void {
    this.currentIntent =
      turnMeta?.intent ??
      (turnMeta?.source === 'goal-round'
        ? { kind: 'goal-round' }
        : turnMeta?.source === 'queue'
          ? { kind: 'queue' }
          : turnMeta?.source === 'schedule'
            ? { kind: 'schedule' }
            : { kind: 'chat' })
    this.currentPolicy = resolveInteractionPolicy(
      this.interactionState(topicId),
      this.currentIntent
    )
  }

  /** Filter tools through the current policy (assembly-time visibility + hard gate). */
  private applyInteractionPolicy(
    tools: readonly StructuredToolInterface[]
  ): StructuredToolInterface[] {
    return filterToolsByPolicy(tools, this.currentPolicy)
  }

  /**
   * Filter tools through the **live** policy.
   *
   * Plan mode can end inside a turn (`exit_plan_mode` approval). The tool list is therefore
   * recomputed for every model call: the plan turn starts read-only, and after approval the next
   * model request can see the write tools and implement the approved plan without a new turn.
   */
  private applyLiveInteractionPolicy(
    tools: readonly StructuredToolInterface[]
  ): StructuredToolInterface[] {
    const policy = resolveInteractionPolicy(
      this.interactionState(this.currentTopicId),
      this.currentIntent
    )
    return filterToolsByPolicy(tools, policy)
  }

  /**
   * Assemble the main agent toolset
   * (business tools + file tools + todo + goal + background jobs + ask + subagent resume control
   * + workflow + Mnemon + task)
   *
   * All tools go through the permission gate: every call (including MCP / plugin-contributed /
   * future tools) must be wrapped at the assembly point, otherwise "adding one tool" would
   * silently bypass the sandbox.
   */
  private buildAllTools(topicId: number): StructuredToolInterface[] {
    this.dynamicPanelTools = []
    this.panelRevision = 0
    // Built-in runtime tools only; the user's panel selection is appended below.
    const builtins: StructuredToolInterface[] = [
      ...this.fsTools,
      // Session history search (cross-topic search + read by topic): mounted only with a workspace
      ...(this.opts.workspaceId > 0 ? buildSessionSearchTools(this.opts.workspaceId) : []),
      // Persistent terminal: mounted only with a workspace; open/send are restricted to the
      // danger-full-access mode by the tool layer
      ...buildTerminalTools({ workspacePath: this.opts.workspacePath }),
      ...buildTodoTools(todoStore, topicId),
      ...buildGoalTools(goalStore, topicId),
      // Plan mode: the exit tool is exposed while active, and stays mounted after the first entry
      // for the rest of the process so the tool declarations stop changing on every toggle
      // (`everEntered`). Unattended turns never expose it: nobody can approve the plan. Autonomous
      // goal rounds obey the same gate; when plan mode is on, the goal driver does not dispatch them.
      ...(!this.opts.nonInteractive &&
      (planModeStore.isActive(topicId) || planModeStore.everEntered(topicId))
        ? [buildExitPlanModeTool(topicId)]
        : []),
      ...buildJobTools(jobsRegistry, topicId),
      // Nobody can answer an in-turn question during a scheduled run
      ...(!this.opts.nonInteractive ? [buildAskUserTool(topicId)] : []),
      ...buildSubagentControlTools(subagentSessions, topicId),
      // Shared task board (opt-in): injected only when team collaboration is enabled for the topic
      ...(teamModeStore.isEnabled(topicId) ? buildTeamTools(teamStore, topicId) : []),
      this.workflowTool,
      ...(this.mnemon ? this.mnemon.tools : []),
      // Skills: the system prompt only indexes them. The `skill` tool exposes a TOC / section view;
      // `skill_search` returns snippets. The full body is never dumped for long skills. A use is
      // recorded only when a section/full body is actually read (not on TOC or search).
      ...(this.skills.length > 0
        ? [
            buildSkillTool(this.skills, (id) => {
              if (this.mnemon)
                getEvolutionStateStore(this.mnemon.service.storageRoot).recordSkillUse(id)
            }),
            buildSkillSearchTool(this.skills)
          ]
        : []),
      // Agent-managed procedural memory: create/patch/delete skills from experience
      ...(this.skillStore && this.evolution.writeSkills
        ? [
            buildSkillManageTool({
              store: this.skillStore,
              onWrite: (name, kind) => {
                if (this.mnemon) {
                  getEvolutionStateStore(this.mnemon.service.storageRoot).recordSkillWrite(
                    name,
                    kind
                  )
                }
              }
            })
          ]
        : []),
      // Learning-loop observability: counters, review history, memory hygiene and skill usage
      ...(this.mnemon
        ? [
            buildEvolutionStatusTool({
              state: getEvolutionStateStore(this.mnemon.service.storageRoot),
              runtimeMemory: this.mnemon.runtimeMemory,
              skills: this.skillStore,
              config: this.evolution
            })
          ]
        : []),
      ...(this.taskTool ? [this.taskTool] : []),
      ...(this.authoringTool ? [this.authoringTool] : []),
      // Capability catalog: a runtime built-in, always mounted in the main conversation. The
      // subagent-creation form (`agent_create`) and the schedule form (`schedule_create` /
      // `schedule_edit.agentConfig`) only accept exact tool / skill / MCP / model values, and this
      // is where the model reads them. Rebuilt per turn so plugin enable/disable and MCP changes apply;
      // skipped when a dirty old config already mounted it (avoid a duplicate tool name).
      ...(this.opts.tools.some((tool) => tool.name === LIST_CAPABILITIES_TOOL_NAME)
        ? []
        : [buildListCapabilitiesTool(listAvailableTools())]),
      // Suggestions: optional next-step chips under the reply; clicking only fills the composer
      // (no side effects). Kept mounted for the existing UX; the ui pack remains lazy in the catalog.
      ...(!this.opts.nonInteractive ? [buildSuggestActionsTool()] : [])
    ]
    // PTC (run_code) must be built **after all tools are assembled**: it bridges read-only tools
    // to model code and must see the final list (excluding itself). Mounted only with a workspace,
    // same as terminal.
    if (this.opts.workspacePath) {
      builtins.push(buildRunCodeTool({ availableTools: [...this.opts.tools, ...builtins] }))
    }

    if (!this.opts.toolPacks) {
      this.toolRegistry = undefined
      const raw = [...this.opts.tools, ...builtins]
      const guarded = this.guard(raw, topicId)
      this.rawTools = guarded
      return this.applyInteractionPolicy(guarded)
    }

    const registry = new ToolPackRegistry({
      allTools: builtins,
      topicId,
      onChanged: (packs) => {
        void setTopicRuntimePacks(topicId, packs).catch((err) => {
          logger.warn('[Runtime] Failed to persist runtime packs:', err)
        })
      }
    })
    const panelOptions = { skillsPath: this.opts.skillsPath }
    const meta = buildToolPackTools(registry, {
      panel: {
        catalog: () => listPanelPacks(panelOptions),
        load: async (ids) => {
          const result = await loadPanelPacks(topicId, ids, panelOptions)
          if (!result.ok) return result
          const catalog = listPanelPacks(panelOptions)
          const packs = catalog.filter((pack) => ids.includes(pack.id))
          const toolValues = packs.flatMap((pack) =>
            pack.members
              .filter((member) => member.dimension === 'tools')
              .map((member) => member.value)
          )
          const built = this.guard(buildTools(toolValues), topicId)
          this.dynamicPanelTools = dedupeTools([...this.dynamicPanelTools, ...built])
          this.panelRevision += 1
          return {
            ...result,
            appliesNextTurn: packs.some((pack) =>
              pack.members.some((member) => member.dimension !== 'tools')
            )
          }
        },
        unload: async (ids) => {
          const result = await unloadPanelPacks(topicId, ids, panelOptions)
          if (!result.ok) return result
          const catalog = listPanelPacks(panelOptions)
          const memberValues = (result.autoMembersRemoved ?? []).length
            ? result.autoMembersRemoved!
            : catalog
                .filter((pack) => ids.includes(pack.id))
                .flatMap((pack) =>
                  pack.members
                    .filter((member) => member.dimension === 'tools')
                    .map((member) => member.value)
                )
          const removedTools = new Set(expandSelectionToolNames(memberValues))
          const dynamicBefore = new Set(this.dynamicPanelTools.map((tool) => tool.name))
          const external = new Set(this.opts.tools.map((tool) => tool.name))
          this.dynamicPanelTools = this.dynamicPanelTools.filter(
            (tool) => !removedTools.has(tool.name)
          )
          this.panelRevision += 1
          // A tool loaded earlier this turn and removed now is not still bound; a tool present in
          // the external selection at turn start remains callable until the next turn.
          return {
            ...result,
            stillBoundThisTurn: [...removedTools].filter(
              (name) => external.has(name) || !dynamicBefore.has(name)
            )
          }
        }
      }
    })
    registry.attachTools(meta, 'runtime:meta')
    builtins.push(...meta)

    // Team collaboration: pin the delegation tools for this turn instead of loading the
    // lazy `runtime:delegate` pack. They are available immediately, never reach
    // `runtime_packs`, and return to the lazy pack as soon as the mode is off.
    if (teamModeStore.isEnabled(topicId)) {
      const pinned = registry.pinTools([...TEAM_RESIDENT_TOOL_NAMES])
      registry.hidePacks(['runtime:delegate'])
      logger.info(
        `[TeamMode] pinned delegation tools for topic ${topicId}: ${pinned.join(', ') || '(none)'}`
      )
    }

    // Feature-only tools (plan exit, skill loader/search, team board) are outside the catalog; keep them
    // bound. suggest_actions is in the lazy ui pack but remains mounted for the existing UX.
    const featureOnly = builtins
      .filter((tool) => !ALL_PACK_TOOL_NAMES.has(tool.name))
      .map((tool) => tool.name)
    registry.bindExternalTools([...featureOnly, 'suggest_actions'])

    // Turn-start router: only runtime packs; panel tools are the user's selection.
    const goalActive = goalStore.peek(topicId)?.phase === 'active'
    const routed = [
      ...(this.opts.initialRuntimePacks ?? []),
      ...this.forcedRuntimePacks,
      ...routeRuntimePacks(this.currentTurnText, { goalActive })
    ]
    const unique = [...new Set(routed)]
    if (unique.length > 0) {
      const result = registry.load(unique)
      if (!result.ok) {
        // One stale pack must not drop the rest of the restored selection.
        for (const id of unique) registry.load([id])
        logger.warn(
          `[Runtime] workflow-pack preload rejected as a batch (${unique.join(', ')}): ${result.errors.join('; ')}`
        )
      }
    }

    this.toolRegistry = registry
    const merged = dedupeTools([
      ...this.opts.tools,
      ...registry.boundTools(),
      ...this.dynamicPanelTools
    ])
    const raw = merged
    const guarded = this.guard(raw, topicId)
    this.rawTools = guarded
    return this.applyInteractionPolicy(guarded)
  }

  /**
   * Tool snapshot after an in-turn pack or panel change.
   *
   * The pack registry and the panel keep **raw** tool instances, so the guarded wrappers must be
   * rebuilt here: handing back the raw set would let a tool bound mid-turn skip the permission
   * gate (and the memory-write confirmation) for the rest of the turn.
   */
  private liveRawTools(topicId: number, registry: ToolPackRegistry): StructuredToolInterface[] {
    return dedupeTools([
      ...this.guard([...this.opts.tools, ...registry.boundTools()], topicId),
      // Panel tools are guarded when they are built; wrapping them twice would ask twice
      ...this.dynamicPanelTools
    ])
  }

  /** Subagent tools (built independently from the system tool registry by declared names) — gated too */
  private buildSubAgentTools(subAgent: SubAgentConfig): StructuredToolInterface[] {
    // Subagent skills are also loaded on demand: the prompt only has the index, so the skill tool
    // must be included, otherwise the subagent sees the list but cannot read the bodies.
    const subAgentSkills =
      subAgent.skills && subAgent.skills.length > 0
        ? loadSkills({ skillsPath: this.opts.skillsPath, enabledSkills: subAgent.skills })
        : []
    // `agent_create.tools` only selects panel capabilities. Every agent still gets the read-only
    // workspace baseline; otherwise "review this file" subagents are blind to the workspace.
    const core = this.fsTools.filter((candidate) => SUBAGENT_CORE_TOOL_NAME_SET.has(candidate.name))
    // Subagents are team members too (only when team mode is on): include the shared task board
    // tools (identity comes from configurable.teamAgent)
    return this.applyLiveInteractionPolicy(
      this.guard(
        dedupeTools([
          ...core,
          ...buildSubAgentToolsFromRegistry(subAgent),
          ...(subAgentSkills.length > 0 ? [buildSkillTool(subAgentSkills)] : []),
          ...(teamModeStore.isEnabled(this.currentTopicId)
            ? buildTeamTools(teamStore, this.currentTopicId)
            : [])
        ])
      )
    )
  }

  /**
   * Wrap with the permission gate (sandbox: view only / workspace write / full access).
   *
   * @param topicId topic id; defaults to this turn's topic (subagents/workflow assemble tools at
   *   call time and use the current currentTopicId)
   */
  private guard(tools: StructuredToolInterface[], topicId?: number): StructuredToolInterface[] {
    return guardTools(tools, {
      topicId: topicId ?? this.currentTopicId,
      workspaceRoot: this.opts.workspacePath,
      nonInteractive: this.opts.nonInteractive
    })
  }

  /** Resolve 'provider:model' -> model instance; undefined on failure (falls back to the main model) */
  private async resolveSubAgentModel(spec: string | undefined): Promise<BaseChatModel | undefined> {
    return resolveSubAgentModelSpec(spec)
  }

  /**
   * Build the compact always-on experience digest from enabled skills.
   *
   * Cached for the Runtime's lifetime: the system prompt and the first `memoryInjected` chunk must
   * describe exactly the same entries. The cache is never invalidated mid-turn because skills
   * themselves are a turn-start snapshot (new skills appear next turn).
   */
  private buildSkillExperience(): SkillExperienceResult {
    if (this.skillExperienceCache) return this.skillExperienceCache
    const empty: SkillExperienceResult = {
      text: '',
      entries: [],
      usedBytes: 0,
      limitBytes: this.evolution.skillExperienceMaxBytes
    }
    if (!this.mnemon || !this.evolution.injectSkillExperience || this.skills.length === 0) {
      this.skillExperienceCache = empty
      return empty
    }
    const usageBySkill = getEvolutionStateStore(this.mnemon.service.storageRoot).snapshot().skills
    const hotMemory = this.mnemon.runtimeMemory.snapshot().entries.map((entry) => entry.content)
    this.skillExperienceCache = buildSkillExperienceSection(this.skills, {
      limitBytes: this.evolution.skillExperienceMaxBytes,
      usageBySkill,
      hotMemory
    })
    return this.skillExperienceCache
  }

  /**
   * Build the system prompt: Rita persona + subagent guidance + dynamic skill loading + skills
   * index + learned experience + Mnemon sections (hot memory is injected by Mnemon).
   */
  private buildSystemPrompt(): string {
    let prompt = RITA_BASE_PROMPT
    // Delegation needs a workspace: the task tool is always mounted and, with no subagents, guides
    // the model toward agent_create
    if (this.opts.workspaceId > 0) {
      const list =
        this.opts.subAgents.length > 0
          ? this.opts.subAgents
              .map((sa) => {
                const display =
                  sa.rename && sa.rename !== sa.name ? `${sa.rename} (${sa.name})` : sa.name
                return `- ${display}: ${sa.description || '(no description)'}`
              })
              .join('\n')
          : '(none configured yet)'
      prompt += `\n\n## Subagents
Use task to delegate work beyond your reach or in a subagent's area (each subagent has its own prompt, tools and model). Available subagents:
${list}
If none fits, create a reusable one with agent_create (lowercase kebab-case name, precise description, complete system_prompt, optional tools/model). It persists for this workspace (Settings → Agents) and is usable immediately with task, even later this turn. Do not duplicate an existing subagent.
task is non-blocking: it returns a session id immediately and runs in the top-bar list. Call job_output(job_id, wait=true) when the next step depends on the result; otherwise keep working and poll later. The user sees the subagent's full output in its session view, so your final answer only needs a brief summary — do not restate its detail.`
    }
    prompt += buildSkillLoadingSection({
      hasSkillsOnDisk: this.skillsOnDisk,
      selectedCount: this.skills.length,
      toolPacks: !!this.opts.toolPacks,
      nonInteractive: !!this.opts.nonInteractive
    })
    const skillsSection = buildSkillsPromptSection(this.skills)
    if (skillsSection) {
      prompt += skillsSection
    }
    if (this.mnemon) {
      const experience = this.buildSkillExperience()
      if (experience.text) prompt += experience.text
      for (const section of this.mnemon.promptSections) {
        prompt += section
      }
      // Learning-loop guidance: facts vs procedures, when to save a skill, and the maintenance
      // duty. Only meaningful when the memory system is enabled.
      prompt += buildEvolutionPromptSection({
        skills: !!this.skillStore && this.evolution.writeSkills
      })
    }
    return prompt
  }

  /**
   * System prompt for this turn = base prompt + the section describing the current permission
   * mode.
   *
   * Why assemble it per request instead of per construction: the mode is **per topic**, so the
   * same Runtime config uses different modes in different topics; the mode description must match
   * the interception behavior that actually applies, word for word.
   */
  private promptFor(topicId: number, visibleTools: ReadonlySet<string>): string {
    const teamMode = teamModeStore.isEnabled(topicId)
    const interactionPrompt = buildInteractionSystemPrompt({
      state: this.interactionState(topicId),
      intent: this.currentIntent
    })
    const base =
      this.systemPrompt +
      sandboxPromptSection(permissionGate.modeFor(topicId)) +
      // Plan/Goal interaction sections (centralized English registry). The policy decides which
      // sections apply; Plan always comes before Goal and the explicit priority section.
      (interactionPrompt ? `\n\n${interactionPrompt}` : '') +
      // Team collaboration: opt-in (persisted per topic); nothing is appended when off
      teamModePromptSection(teamMode, { workspace: this.opts.workspaceId > 0 }) +
      // Delegation is a lazy pack only outside team mode; in team mode the tools are pinned
      // for the turn, so telling the model to load the pack would contradict the tool list.
      (!teamMode && this.opts.toolPacks ? delegationToolsLoadNote() : '')
    const mode = getWorkStatePromptMode()
    if (mode === 'off') return base
    const goal = goalStore.peek(topicId)
    const planActive = !this.opts.nonInteractive && planModeStore.isActive(topicId)
    const todos = todoStore.get(topicId)
    const section = buildWorkStateSection({
      goal,
      planActive,
      todos,
      visibleTools,
      nonInteractive: !!this.opts.nonInteractive
    })
    // `system` keeps the old placement for one release (L2 inside the system prompt); `tail`
    // leaves L2 to the turn entry points so the cached prefix is never rewritten.
    const snapshot = mode === 'system' ? buildWorkStateSnapshot({ goal, planActive, todos }) : ''
    const stateMetrics = recordWorkStateMetrics(topicId, section, snapshot.length)
    if (!section && !snapshot) return base
    logger.info(
      `[WorkState] topic=${topicId} mode=${mode} goal=${goal ? `${goal.phase}/${goal.activation}` : 'none'} ` +
        `plan=${planActive ? 'on' : 'off'} todos=${todos.length} l1=${section.length} l2=${snapshot.length} ` +
        `changes=${stateMetrics.sectionChanges}`
    )
    let prompt = base
    if (section) prompt += `\n\n${section}`
    if (snapshot) prompt += `\n\n${snapshot}`
    return prompt
  }

  /** Graph execution options (when the recursion cap is hit, the graph layer wraps up gracefully) */
  private graphOptions(signal?: AbortSignal, turnMeta?: TurnMeta, topicId = 0): GraphRunOptions {
    return {
      recursionLimit: this.recursionLimit,
      signal,
      // Turn source and topic ownership: read by the tool layer from config.configurable
      // (goal-tool authority checks, background-job owner isolation)
      configurable: {
        topicId,
        turnSource: turnMeta?.source ?? 'user',
        // Workspace root: present and others use it to check that deliverables stay in the workspace
        workspaceRoot: this.opts.workspacePath,
        // Team identity: the main graph is lead; subagent graphs override it to member in their
        // own stream config
        teamAgent: { id: 'lead', name: 'lead', isLead: true },
        goalRound:
          turnMeta?.source === 'goal-round'
            ? {
                goalId: turnMeta.goalId,
                revision: turnMeta.goalRevision,
                round: turnMeta.goalRound
              }
            : undefined
      }
    }
  }

  /**
   * Hot memory (USER / MEMORY entries) plus the learned-skill experience digest injected into the
   * system prompt this turn. Returns null when Mnemon is disabled or all three groups are empty —
   * the frontend uses that to decide whether to show the "injected memory" badge.
   */
  /** Real usage reported by each model call this turn (cleared at the start of stream/invoke, read at the end) */
  get usage(): ModelUsageRecord[] {
    return this.usageRecords
  }

  /**
   * Record one real usage entry: add it to this turn's ledger, then hand out a **cumulative
   * snapshot** when a listener is configured.
   *
   * A copy is passed instead of `this.usageRecords` itself: the listener (IPC broadcast) may read
   * it on an async path while this turn keeps pushing — it must not see the same array grow
   * mid-read.
   */
  private recordUsage(record: ModelUsageRecord): void {
    this.usageRecords.push(record)
    this.opts.onUsageRecord?.([...this.usageRecords])
  }

  get memoryInjection(): MemoryInjection | null {
    if (!this.mnemon) return null
    const snapshot = this.mnemon.runtimeMemory.snapshot()
    const user = snapshot.entries.filter((e) => e.target === 'user').map((e) => e.content)
    const memory = snapshot.entries.filter((e) => e.target === 'memory').map((e) => e.content)
    const experience = this.buildSkillExperience()
    if (user.length === 0 && memory.length === 0 && experience.entries.length === 0) return null
    return {
      user,
      memory,
      experience: experience.entries,
      usage: {
        user: `${snapshot.targets.user.used}/${snapshot.targets.user.limit}`,
        memory: `${snapshot.targets.memory.used}/${snapshot.targets.memory.limit}`,
        experience: `${experience.usedBytes}/${experience.limitBytes}`
      }
    }
  }

  /**
   * Streaming execution: inject the record queue -> build the main agent graph -> start the
   * background consumer -> return the three streams.
   *
   * topicId attributes the conversation plan (write_todos list) to the current topic and broadcasts
   * it to the frontend. The list survives across requests/turns (a process-level singleton) and the
   * model may keep maintaining it in later turns; cancel/end only closes the record queue and never
   * clears the list (an interrupted task can still be followed up).
   */
  stream(
    messages: BaseMessage[],
    signal?: AbortSignal,
    topicId = 0,
    turnMeta?: TurnMeta,
    /** In-turn interjections: drain pending interjections before the tool node runs (injection off when unset) */
    drainInjections?: () => Promise<AgentInjection[] | null>
  ): RuntimeStream {
    const queue = new RecordQueue()
    this.queueRef.current = queue
    this.currentTopicId = topicId
    // Usage collection container for this turn (restarted on every stream/invoke)
    this.usageRecords = []
    // Denial credentials reset per turn: a call the user refused last turn may ask again this turn
    // (otherwise the same signature would be silently refused forever)
    permissionGate.reset()
    // Create the spill store per topic (workspace .spill first, then the memory dir; neither =
    // spill disabled)
    this.spillRef.current = new SpillStore(this.opts.workspacePath, this.opts.memoryPath, topicId)
    this.currentTurnText = lastUserText(messages)
    this.forcedRuntimePacks =
      turnMeta?.source === 'goal-round' || turnMeta?.goalId ? ['runtime:goals'] : []
    this.prepareInteraction(topicId, turnMeta)
    const tools = this.buildAllTools(topicId)
    const visibleTools = new Set(tools.map((tool) => tool.name))
    const registry = this.toolRegistry
    const graph = buildAgentGraph({
      model: this.opts.model,
      tools,
      systemPrompt: this.promptFor(topicId, visibleTools),
      queue: this.queueRef,
      spill: this.spillRef.current,
      usageSink: { push: (record) => this.recordUsage(record) },
      drainInjections,
      // The main graph must honor the model's configured tool-call budget (not the graph default)
      maxToolCalls: this.maxToolCalls,
      // Recompute visibility on every model call so a plan approval inside this turn can expose
      // the write/execute tools immediately. No revision shortcut: the interaction policy can
      // change without a tool-pack revision.
      getTools: () =>
        this.applyLiveInteractionPolicy(
          registry ? this.liveRawTools(topicId, registry) : this.rawTools
        )
    })
    return startGraphStream(
      graph,
      buildGraphInput(messages),
      this.graphOptions(signal, turnMeta, topicId),
      queue
    )
  }

  /**
   * Non-streaming execution: returns the final message list.
   */
  async invoke(
    messages: BaseMessage[],
    signal?: AbortSignal,
    topicId = 0,
    turnMeta?: TurnMeta
  ): Promise<BaseMessage[]> {
    this.queueRef.current = undefined
    this.currentTopicId = topicId
    // Usage collection container for this turn (restarted on every stream/invoke)
    this.usageRecords = []
    // Same handling as the streaming path: denial credentials reset per turn
    permissionGate.reset()
    this.spillRef.current = new SpillStore(this.opts.workspacePath, this.opts.memoryPath, topicId)
    this.currentTurnText = lastUserText(messages)
    this.forcedRuntimePacks =
      turnMeta?.source === 'goal-round' || turnMeta?.goalId ? ['runtime:goals'] : []
    this.prepareInteraction(topicId, turnMeta)
    const tools = this.buildAllTools(topicId)
    const visibleTools = new Set(tools.map((tool) => tool.name))
    const registry = this.toolRegistry
    const graph = buildAgentGraph({
      model: this.opts.model,
      tools,
      systemPrompt: this.promptFor(topicId, visibleTools),
      queue: this.queueRef,
      spill: this.spillRef.current,
      usageSink: { push: (record) => this.recordUsage(record) },
      // The main graph must honor the model's configured tool-call budget (not the graph default)
      maxToolCalls: this.maxToolCalls,
      getTools: () =>
        this.applyLiveInteractionPolicy(
          registry ? this.liveRawTools(topicId, registry) : this.rawTools
        )
    })
    return await invokeGraph(
      graph,
      buildGraphInput(messages),
      this.graphOptions(signal, turnMeta, topicId)
    )
  }
}
