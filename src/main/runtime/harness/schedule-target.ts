/**
 * Where a scheduled task should run, resolved from the **conversation that creates it**.
 *
 * Why this exists: `schedule_*` tools only receive `topicId` (from the tool config), which is
 * enough for "run in this conversation" but not for the page's "open a new conversation on every
 * run" option — that target needs the workspace / mode / memory scope of the creating session.
 * The tool layer must not touch drizzle or the topic tables directly (same reason as
 * schedule-store.ts), so the wiring layer injects the lookups here and the tool only asks for the
 * info.
 *
 * Two lookups are injected:
 * - `resolveScheduleConversation`: one conversation by id (target derivation + display names);
 * - `listScheduleTargets`: conversations of **all** workspaces, so the model can pick a target by
 *   name instead of inspecting settings/logs/database files.
 *
 * This module deliberately has **no runtime imports** (types only): the pure mapping lives in
 * `schedule-tool-core.ts` / `schedule-target-core.ts` and all three files are unit-testable under
 * plain Node.
 */

/** Mode of the conversation (matches the task's `targetMode` column) */
export type ScheduleTargetMode = 'chat' | 'work' | 'plugin'

/** Minimal view of a conversation needed to derive a new-session target */
export interface ScheduleConversationInfo {
  topicId: number
  workspaceId: number | null
  /** `workspace.kind` (user / chat / plugin); null when the workspace row is gone */
  workspaceKind: string | null
  /** `harness_topic.memory_scope` */
  memoryScope: string | null
  /** Conversation title for display; undefined/null when the caller could not read it */
  topicTitle?: string | null
  /** Workspace name for display; undefined/null when the workspace row is gone */
  workspaceName?: string | null
}

/**
 * One conversation the model can target from `schedule_targets`.
 *
 * Only titles / workspace names are exposed (never message content): the tool exists to turn
 * "schedule this in the writing workspace" into a `targetConversationId`, nothing more.
 */
export interface ScheduleTargetOption {
  topicId: number
  title: string
  workspaceId: number
  workspaceName: string
  /** `workspace.kind` (user / chat / plugin) */
  workspaceKind: string | null
  /** `harness_topic.memory_scope` */
  memoryScope: string | null
  /** Last activity (ISO); the lister sorts newest first */
  updatedAt: string | null
}

/** Filter / page arguments of the target list */
export interface ScheduleTargetQuery {
  /** Case-insensitive match against the conversation title and the workspace name */
  query?: string
  limit?: number
}

/** Injected lookup (system wiring reads the topic + workspace rows) */
export type ScheduleConversationResolver = (
  topicId: number
) => Promise<ScheduleConversationInfo | null>

/** Injected lookup for the cross-workspace conversation list */
export type ScheduleTargetLister = (query: ScheduleTargetQuery) => Promise<ScheduleTargetOption[]>

/** Injected workspace lookup (display name of a new-session task's workspace) */
export interface ScheduleWorkspaceInfo {
  workspaceId: number
  name: string
  kind: string | null
}

export type ScheduleWorkspaceResolver = (
  workspaceId: number
) => Promise<ScheduleWorkspaceInfo | null>

/** Target fields stored on a task (new-session tasks have `topicId: null`) */
export interface ScheduleTaskTarget {
  topicId: number | null
  workspaceId: number | null
  targetMode: ScheduleTargetMode | null
  targetWorkspaceId: number | null
  targetMemoryScope: string | null
}

let resolver: ScheduleConversationResolver | null = null
let lister: ScheduleTargetLister | null = null
let workspaceResolver: ScheduleWorkspaceResolver | null = null

/** Inject / revoke the conversation lookup (undefined = not configured, the tool reports it) */
export function configureScheduleConversationResolver(next?: ScheduleConversationResolver): void {
  resolver = next ?? null
}

/** Inject / revoke the cross-workspace target list (undefined = the tool reports it) */
export function configureScheduleTargetLister(next?: ScheduleTargetLister): void {
  lister = next ?? null
}

/** Inject / revoke the workspace lookup used to name a new-session task's workspace */
export function configureScheduleWorkspaceResolver(next?: ScheduleWorkspaceResolver): void {
  workspaceResolver = next ?? null
}

/** Whether the lookup is configured (the tool turns "not configured" into readable text) */
export function isScheduleConversationResolverConfigured(): boolean {
  return resolver !== null
}

/** Whether `schedule_targets` can list conversations */
export function isScheduleTargetListerConfigured(): boolean {
  return lister !== null
}

/** Resolve one conversation; failures and missing wiring both degrade to null */
export async function resolveScheduleConversation(
  topicId: number
): Promise<ScheduleConversationInfo | null> {
  if (!resolver || !Number.isFinite(topicId) || topicId <= 0) return null
  try {
    return await resolver(topicId)
  } catch {
    return null
  }
}

/** List targetable conversations; missing wiring returns an empty list (the tool checks first) */
export async function listScheduleTargets(
  query: ScheduleTargetQuery = {}
): Promise<ScheduleTargetOption[]> {
  if (!lister) return []
  return lister(query)
}

/** Resolve one workspace by id (display only); failures and missing wiring degrade to null */
export async function resolveScheduleWorkspace(
  workspaceId: number
): Promise<ScheduleWorkspaceInfo | null> {
  if (!workspaceResolver || !Number.isFinite(workspaceId) || workspaceId <= 0) return null
  try {
    return await workspaceResolver(workspaceId)
  } catch {
    return null
  }
}
