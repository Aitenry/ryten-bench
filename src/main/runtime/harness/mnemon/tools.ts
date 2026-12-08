import { tool, type StructuredToolInterface } from '../../../ai/tools'
import { z } from 'zod'
import logger from 'electron-log'
import { mainFormat, mainPlural, mainToolMessages } from '../../../i18n'
import type { MnemonService } from './service'
import type { RuntimeMemoryController } from './runtime-memory'
import type { DocumentController } from './documents'
import { formatSecurityFindings, scanContent } from '../evolution/security'
import { assessMemoryWrite, type MemoryWriteReason } from './memory-write-policy'
import {
  MNEMON_CATEGORIES,
  MNEMON_EDGE_TYPES,
  MNEMON_SOURCES,
  type RuntimeMemoryTarget
} from './types'

/**
 * mnemon_* model toolset
 *
 * The tool surface:
 * - Read-only: memory_spaces / memory_recall / memory_related / memory_document_search
 * - Writes: memory_hot / memory_document_manage / memory_remember / memory_link /
 *       memory_forget / memory_space_create / memory_space_update / memory_space_merge
 *
 * This implementation does not distinguish root/worker paths (RytenBench has no worker system);
 * all tools call the deterministic service layer directly.
 */

export interface MnemonToolContext {
  service: MnemonService
  runtimeMemory: RuntimeMemoryController
  documents: DocumentController
  /** Current workspace name (used for default Memory Space naming) */
  workspaceName?: string
}

const categoryEnum = z.enum(MNEMON_CATEGORIES)
const sourceEnum = z.enum(MNEMON_SOURCES)
const edgeTypeEnum = z.enum(MNEMON_EDGE_TYPES)
const targetEnum = z.enum(['user', 'memory'])
const memoryWriteReasonEnum = z.enum([
  'user-request',
  'stable-preference',
  'project-convention',
  'environment-fact',
  'task-result',
  'test-result'
]) satisfies z.ZodType<MemoryWriteReason>

/** The graph injects the current user text into tool config so memory writes can be gated. */
function turnTextOf(config: unknown): string | undefined {
  const value = (config as { configurable?: { turnText?: unknown } } | undefined)?.configurable
    ?.turnText
  return typeof value === 'string' ? value : undefined
}

/** Builds all mnemon tools */
export function buildMnemonTools(ctx: MnemonToolContext): StructuredToolInterface[] {
  const { service, runtimeMemory, documents } = ctx

  return [
    // ========================================================================
    // Read-only tools
    // ========================================================================

    tool(
      async () => {
        const catalog = await service.bodies()
        return JSON.stringify({
          // Memory-system overview (formerly a separate `memory_status` tool): where the data
          // lives and which layers are configured, so one call answers both "what exists" and
          // "is anything set up".
          storage_root: service.storageRoot,
          directory: catalog.directory,
          total: catalog.total,
          activeCount: catalog.activeCount,
          runtime_memory_configured: runtimeMemory.snapshot().entries.length > 0,
          documents_configured: documents.snapshot().total > 0,
          bodies: catalog.items.map((b) => ({
            id: b.id,
            name: b.name,
            description: b.description,
            active: b.active,
            totalInsights: b.stats?.totalInsights ?? 0,
            edgeCount: b.stats?.edgeCount ?? 0
          }))
        })
      },
      {
        name: 'memory_spaces',
        description:
          'Memory-system overview plus the full Memory Space catalog: storage root, totals, whether runtime memory and documents are configured, and per-space name/description/activation/statistics. Use it before a recall to confirm which Memory Spaces are available.',
        schema: z.object({})
      }
    ),

    tool(
      async ({ query, mode, limit, category, memory_body_ids }) => {
        const result = await service.search({
          query,
          mode: (mode as 'smart' | 'keyword' | 'basic' | undefined) ?? 'smart',
          limit: limit ?? 10,
          category: category as never,
          memoryBodyIds: memory_body_ids
        })
        const summary = result.results.map((r) => ({
          id: r.id,
          memory_body_id: r.memoryBodyId,
          memory_body_name: r.memoryBodyName,
          category: r.category,
          importance: r.importance,
          score: r.score,
          content: r.content
        }))
        return JSON.stringify({
          query: result.query,
          mode: result.mode,
          total: result.results.length,
          hint: result.hint,
          results: summary
        })
      },
      {
        name: 'memory_recall',
        description:
          'Recall historical memory evidence from active Memory Spaces. Use it when the question depends on earlier conversations, on decisions, preferences, or facts recorded earlier, or when cross-session memory is needed.',
        schema: z.object({
          query: z.string().describe('Focused recall query (natural language or keywords)'),
          mode: z
            .enum(['smart', 'keyword', 'basic'])
            .optional()
            .describe(
              'smart=token-overlap scoring (default), keyword=every token must match, basic=LIKE substring match'
            ),
          limit: z
            .number()
            .int()
            .min(1)
            .max(12)
            .optional()
            .describe('Maximum number of results to return; defaults to 10'),
          category: categoryEnum.optional().describe('Filter results by category'),
          memory_body_ids: z
            .array(z.string())
            .optional()
            .describe('Memory Space IDs to restrict the recall to; omit to use every active space')
        })
      }
    ),

    tool(
      async ({ id, depth, edge, memory_body_id }) => {
        const results = await service.related(id, depth ?? 2, edge as never, memory_body_id)
        return JSON.stringify({
          source_id: id,
          total: results.length,
          results: results.map((r) => ({
            id: r.id,
            depth: r.depth,
            edge_type: r.edgeType,
            content: r.content,
            memory_body_id: r.memoryBodyId
          }))
        })
      },
      {
        name: 'memory_related',
        description:
          'Traverse the relation graph from a known memory ID to reach related memories (temporal/semantic/causal/entity). To explain how memories relate to each other, call memory_recall first to get the exact ID, then use this tool.',
        schema: z.object({
          id: z.string().describe('Exact ID of the starting memory'),
          depth: z.number().int().min(1).max(2).optional().describe('Traversal depth; default 2'),
          edge: edgeTypeEnum.optional().describe('Filter by relation type'),
          memory_body_id: z.string().optional().describe('Memory Space that holds the memory')
        })
      }
    ),

    tool(
      async ({ query, include_archived, limit }) => {
        const result = await documents.search(query, {
          includeArchived: include_archived ?? false,
          limit: limit ?? 10
        })
        return JSON.stringify({
          query: result.query,
          total: result.total,
          results: result.results.map((d) => ({
            id: d.id,
            title: d.title,
            description: d.description,
            status: d.status,
            updated_at: d.updatedAt,
            excerpt: d.excerpt,
            content: d.content.slice(0, 2000)
          }))
        })
      },
      {
        name: 'memory_document_search',
        description:
          'Deterministically search Mnemon memory documents (Projects Documents, visible under Settings → Memory → Documents — not the left Library page). Documents are more complete than a single memory; use this when you need to read one in full, fast.',
        schema: z.object({
          query: z.string().describe('Search keywords'),
          include_archived: z
            .boolean()
            .optional()
            .describe('Include archived documents; defaults to false'),
          limit: z
            .number()
            .int()
            .min(1)
            .max(20)
            .optional()
            .describe('Maximum number of results to return; defaults to 10')
        })
      }
    ),

    // ========================================================================
    // Write tools
    // ========================================================================

    tool(
      async ({ action, target, content, old_text, importance, reason }, config) => {
        const tm = mainToolMessages().mnemon
        const decision = assessMemoryWrite({
          action,
          content,
          reason: reason as MemoryWriteReason | undefined,
          turnText: turnTextOf(config)
        })
        if (!decision.ok) return decision.message ?? 'Memory write refused.'
        if (action === 'add') {
          const result = await runtimeMemory.mutate({
            action: 'add',
            target: target as RuntimeMemoryTarget,
            content,
            importance: importance as never
          })
          if (!result.success) return result.message
          const usage = result.usage
          const vars = {
            target: target === 'user' ? tm.targets.user : tm.targets.memory,
            used: usage.used,
            limit: usage.limit,
            entryCount: mainPlural(tm.entryCount_one, tm.entryCount_other, result.entryCount)
          }
          if (result.maintenance) {
            return mainFormat(tm.addedWithMaintenance, {
              ...vars,
              summary: result.maintenance.summary
            })
          }
          return mainFormat(tm.added, vars)
        }
        if (action === 'replace') {
          const result = await runtimeMemory.mutate({
            action: 'replace',
            target: target as RuntimeMemoryTarget,
            content,
            oldText: old_text,
            importance: importance as never
          })
          if (!result.success) return result.message
          return tm.replaced
        }
        const result = await runtimeMemory.mutate({
          action: 'remove',
          target: target as RuntimeMemoryTarget,
          oldText: old_text
        })
        if (!result.success) return result.message
        return tm.removed
      },
      {
        name: 'memory_hot',
        description:
          'Maintain runtime hot memory, injected into the prompt every turn: user = user profile (identity/preferences/habits, 4 KiB), memory = project memory (decisions/conventions/environment facts/lessons, 10 KiB). add stores one independent fact (no verbatim duplicates); replace/remove locate an entry by a unique substring. Write ONLY when the user explicitly asks in the current turn (e.g. "remember this"); a stable-sounding observation alone is not consent. Do NOT store task results, test observations, temporary progress, or one-off conclusions; those belong in the answer or a project document.',
        schema: z.object({
          action: z.enum(['add', 'replace', 'remove']).describe('Operation to perform'),
          target: targetEnum.describe('user = user profile, memory = project memory'),
          reason: memoryWriteReasonEnum
            .optional()
            .describe(
              'Why this is durable: user-request, stable-preference, project-convention, environment-fact. task-result/test-result are always refused.'
            ),
          content: z.string().optional().describe('New content for add/replace'),
          old_text: z
            .string()
            .optional()
            .describe('Unique substring that locates the entry for replace/remove'),
          importance: z
            .enum(['critical', 'normal', 'low'])
            .optional()
            .describe(
              'Retention priority: critical=must keep, normal=default, low=may be compacted or archived'
            )
        })
      }
    ),

    tool(
      async ({ action, id, title, description, content, source_paths, archive_summary }) => {
        const dm = mainToolMessages().mnemon.document
        if (action === 'create') {
          if (!title || !content) return dm.createRequires
          const result = await documents.mutate({
            action: 'create',
            title,
            description,
            content,
            sourcePaths: source_paths
          })
          return mainFormat(dm.created, { title: result.document.title, id: result.document.id })
        }
        if (action === 'update') {
          if (!id) return dm.updateRequiresId
          const result = await documents.mutate({
            action: 'update',
            id,
            title,
            description,
            content
          })
          return mainFormat(dm.updated, {
            title: result.document.title,
            revision: result.document.revision
          })
        }
        // archive
        if (!id) return dm.archiveRequiresId
        const doc = documents.get(id)
        if (!doc) return mainFormat(dm.notFound, { id })
        const summary = archive_summary ?? dm.defaultArchiveSummary
        const result = await documents.archive(id, { summary })
        return mainFormat(dm.archived, { title: result.document.title, summary })
      },
      {
        name: 'memory_document_manage',
        description:
          'Create, update, or archive Mnemon memory documents (Projects Documents). These appear under Settings → Memory → Documents, not the left Library page; use materials tools for the Library. Documents suit designs, investigation findings, procedures, and handover notes that need complete structure and rationale. Never write ordinary chat, temporary progress, or secrets into a document.',
        schema: z.object({
          action: z.enum(['create', 'update', 'archive']).describe('Operation to perform'),
          id: z.string().optional().describe('Document ID for update/archive'),
          title: z.string().optional().describe('Required for create: document title'),
          description: z.string().optional().describe('Document description (used for search)'),
          content: z.string().optional().describe('Markdown body for create/update'),
          source_paths: z
            .array(z.string())
            .optional()
            .describe('Source file paths (read-only references; never modified)'),
          archive_summary: z.string().optional().describe('Archive summary (for archive)')
        })
      }
    ),

    tool(
      async (
        { content, category, importance, tags, entities, source, memory_body_id, reason },
        config
      ) => {
        const decision = assessMemoryWrite({
          action: 'add',
          content,
          reason: reason as MemoryWriteReason | undefined,
          turnText: turnTextOf(config)
        })
        if (!decision.ok) return decision.message ?? 'Memory write refused.'
        try {
          // Write-time scan (model-authored content only): the archive hook calls the service
          // directly, so overflow archiving of pre-existing entries is never blocked by this.
          const scan = scanContent(content ?? '')
          if (!scan.safe) return formatSecurityFindings(scan.findings)
          const insight = await service.remember({
            content,
            category: category as never,
            importance,
            tags,
            entities,
            source: source as never,
            memoryBodyId: memory_body_id
          })
          return JSON.stringify({
            success: true,
            id: insight.id,
            memory_body_id: insight.memoryBodyId,
            memory_body_name: insight.memoryBodyName,
            category: insight.category,
            importance: insight.importance
          })
        } catch (err) {
          return mainFormat(mainToolMessages().mnemon.rememberFailed, {
            error: err instanceof Error ? err.message : String(err)
          })
        }
      },
      {
        name: 'memory_remember',
        description:
          'Archive one insight into a long-term Memory Space: stable insights that must persist across tasks or benefit from graph relations and deep recall. Exact-content duplicates are ignored. Write only when the user explicitly asks in the current turn. Do not store questions, guesses, temporary progress, completed-work logs, secrets, or easily rediscovered repository facts.',
        schema: z.object({
          content: z.string().describe('Insight content to archive (self-contained, one entry)'),
          reason: memoryWriteReasonEnum
            .optional()
            .describe(
              'Why this is durable: user-request, stable-preference, project-convention, environment-fact. task-result/test-result are always refused.'
            ),
          category: categoryEnum
            .optional()
            .describe('Category: preference, decision, fact, insight, context, or general'),
          importance: z
            .number()
            .int()
            .min(1)
            .max(5)
            .optional()
            .describe('Importance from 1 to 5; defaults to 3'),
          tags: z.array(z.string()).optional().describe('Tags (for easier retrieval)'),
          entities: z
            .array(z.string())
            .optional()
            .describe('Named entities (people, projects, technologies, ...)'),
          source: sourceEnum.optional().describe('Source: user, agent, or external'),
          memory_body_id: z
            .string()
            .optional()
            .describe('Target Memory Space ID; defaults to the first active space')
        })
      }
    ),

    tool(
      async ({ source_id, target_id, type, weight, reason, memory_body_id }) => {
        try {
          const result = await service.link(
            source_id,
            target_id,
            type as never,
            weight ?? 1,
            reason,
            memory_body_id
          )
          return mainFormat(mainToolMessages().mnemon.linked, {
            type: result.type,
            sourceId: result.sourceId,
            targetId: result.targetId
          })
        } catch (err) {
          return mainFormat(mainToolMessages().mnemon.linkFailed, {
            error: err instanceof Error ? err.message : String(err)
          })
        }
      },
      {
        name: 'memory_link',
        description:
          'Create a typed relation between two known memory IDs (temporal=time order/semantic=meaning overlap/causal=cause and effect/entity=shared entity). Create a relation only when it materially improves future recall.',
        schema: z.object({
          source_id: z.string().describe('Source memory ID'),
          target_id: z.string().describe('Target memory ID'),
          type: edgeTypeEnum.describe('Relation type'),
          weight: z
            .number()
            .min(0)
            .max(1)
            .optional()
            .describe('Relation confidence from 0 to 1; defaults to 1'),
          reason: z.string().optional().describe('Reason for creating the relation'),
          memory_body_id: z.string().optional().describe('Memory Space that holds the memories')
        })
      }
    ),

    tool(
      async ({ id, memory_body_id }) => {
        try {
          await service.forget(id, memory_body_id)
          return mainFormat(mainToolMessages().mnemon.forgotten, { id })
        } catch (err) {
          return mainFormat(mainToolMessages().mnemon.forgetFailed, {
            error: err instanceof Error ? err.message : String(err)
          })
        }
      },
      {
        name: 'memory_forget',
        description:
          'Soft-delete one long-term memory by exact ID (a destructive semantic operation). Use it only when the user explicitly asks for the deletion, or when the content is verified to be wrong or obsolete.',
        schema: z.object({
          id: z.string().describe('Exact ID of the memory to delete'),
          memory_body_id: z.string().optional().describe('Memory Space that holds the memory')
        })
      }
    ),

    tool(
      async ({ name, description }) => {
        try {
          const body = await service.createBody({ name, description })
          return mainFormat(mainToolMessages().mnemon.createBody, { name: body.name, id: body.id })
        } catch (err) {
          return mainFormat(mainToolMessages().mnemon.createBodyFailed, {
            error: err instanceof Error ? err.message : String(err)
          })
        }
      },
      {
        name: 'memory_space_create',
        description:
          'Create a separate Memory Space. Create one only for a recurring, clearly bounded domain of its own; ordinary memories belong in an existing space.',
        schema: z.object({
          name: z
            .string()
            .describe('Space name (human-readable, e.g. "Blog project", "Research notes")'),
          description: z
            .string()
            .describe('Routing boundary: what content belongs here and when to recall it')
        })
      }
    ),

    tool(
      async ({ id, name, description, active }) => {
        try {
          const body = service.updateBody(id, { name, description, active })
          return mainFormat(mainToolMessages().mnemon.updateBody, {
            name: body.name,
            active: String(body.active)
          })
        } catch (err) {
          return mainFormat(mainToolMessages().mnemon.updateBodyFailed, {
            error: err instanceof Error ? err.message : String(err)
          })
        }
      },
      {
        name: 'memory_space_update',
        description:
          'Update a Memory Space name, routing description, or activation state (activation controls whether the space participates in recall).',
        schema: z.object({
          id: z.string().describe('Memory Space ID'),
          name: z.string().optional().describe('New name'),
          description: z.string().optional().describe('New routing description'),
          active: z.boolean().optional().describe('Whether the space participates in recall')
        })
      }
    ),

    tool(
      async ({ target_body_id, source_body_ids, deactivate_sources }) => {
        try {
          const deactivated = deactivate_sources ?? true
          const tm = mainToolMessages().mnemon
          const result = await service.mergeBodies(target_body_id, source_body_ids, deactivated)
          return mainFormat(deactivated ? tm.mergeBodiesDeactivated : tm.mergeBodies, {
            imported: result.imported,
            skipped: result.skippedDuplicates
          })
        } catch (err) {
          return mainFormat(mainToolMessages().mnemon.mergeBodiesFailed, {
            error: err instanceof Error ? err.message : String(err)
          })
        }
      },
      {
        name: 'memory_space_merge',
        description:
          'Non-destructively import the content of source Memory Spaces into a target Memory Space (deduplicated by content hash); source spaces are deactivated by default. Use it to consolidate spaces.',
        schema: z.object({
          target_body_id: z.string().describe('Target Memory Space ID'),
          source_body_ids: z.array(z.string()).describe('Source Memory Space IDs'),
          deactivate_sources: z
            .boolean()
            .optional()
            .describe('Whether to deactivate the source spaces; defaults to true')
        })
      }
    )
  ]
}

/** Unified tool error logging (for caller diagnostics) */
export function logToolError(name: string, err: unknown): void {
  logger.warn(`[Mnemon] Tool ${name} failed:`, err)
}
