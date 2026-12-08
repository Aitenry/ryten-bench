/**
 * Pure formatting / filtering for scheduled-task targets (`schedule_targets` and the "target" line
 * of `schedule_create` / `schedule_list` / `schedule_view` / `schedule_edit` results).
 *
 * Why this module exists: a task is bound to a **conversation**, and the workspace is derived from
 * it. Models used to hunt through settings.json / logs / the database to answer "which session is
 * workspace X?" — the tool now answers that itself: it lists targetable conversations (title +
 * workspace) and echoes the resolved target after every write. Keeping the text assembly pure makes
 * that behaviour testable without Electron or a database.
 *
 * No Electron / DB imports: the text tree is passed in, exactly like `session-search-core.ts`.
 * The one runtime import is the pure `schedule-tool-core.ts` (mode derivation), so this module
 * stays unit-testable under plain Node.
 */
import type { ScheduleTargetOption, ScheduleTargetMode } from './schedule-target'
import type { ScheduledTask } from './schedule-types'
import { scheduleModeOf } from './schedule-tool-core.ts'
import type { zhCNScheduleToolTexts } from '../../i18n/tool-results-schedule'

/** Placeholder formatter (`mainFormat` at runtime; a stub in tests) */
export type TargetFormat = (
  template: string,
  vars: Record<string, string | number | null | undefined>
) => string

/** Text keys this module reads. The `Pick` keeps zh-CN / en-US in sync at compile time. */
export type ScheduleTargetTexts = Pick<
  typeof zhCNScheduleToolTexts,
  | 'targetFixed'
  | 'targetNew'
  | 'targetTitleSuffix'
  | 'targetWorkspaceSuffix'
  | 'targetCurrentSuffix'
  | 'targetModeChat'
  | 'targetModeWork'
  | 'targetModePlugin'
  | 'targetsHeader'
  | 'targetsItem'
  | 'targetsEmpty'
  | 'targetsHint'
  | 'none'
>

/** Human label of one target mode (shared by target lists and new-session tasks) */
export function targetModeLabel(texts: ScheduleTargetTexts, mode: ScheduleTargetMode): string {
  if (mode === 'chat') return texts.targetModeChat
  if (mode === 'plugin') return texts.targetModePlugin
  return texts.targetModeWork
}

/**
 * Whether a conversation matches the user's filter. Titles and workspace names are compared
 * case-insensitively; an empty query matches everything.
 */
export function matchesScheduleTarget(
  option: Pick<ScheduleTargetOption, 'title' | 'workspaceName'>,
  query: string | undefined
): boolean {
  const needle = (query ?? '').trim().toLowerCase()
  if (!needle) return true
  return (
    option.title.toLowerCase().includes(needle) ||
    option.workspaceName.toLowerCase().includes(needle)
  )
}

/** Newest activity first; ties broken by id so the output is stable */
export function sortScheduleTargets(options: ScheduleTargetOption[]): ScheduleTargetOption[] {
  const time = (value: string | null): number => {
    if (!value) return 0
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return [...options].sort((a, b) => time(b.updatedAt) - time(a.updatedAt) || a.topicId - b.topicId)
}

/**
 * One target list, ready for the model: header, one line per conversation, and the hint that turns
 * an id into a `targetConversationId` (or into "omit it and run here").
 */
export function formatScheduleTargetList(
  format: TargetFormat,
  texts: ScheduleTargetTexts,
  entries: ScheduleTargetOption[],
  currentTopicId: number | null
): string {
  const header = format(texts.targetsHeader, { count: entries.length })
  if (entries.length === 0) return `${header}\n\n${texts.targetsEmpty}`
  const items = entries.map((entry) =>
    format(texts.targetsItem, {
      topicId: String(entry.topicId),
      title: entry.title.trim() || texts.none,
      workspace: entry.workspaceName,
      workspaceId: String(entry.workspaceId),
      mode: targetModeLabel(texts, scheduleModeOf(entry.workspaceKind, entry.memoryScope)),
      updated: entry.updatedAt ? entry.updatedAt.replace('T', ' ').slice(0, 16) : texts.none,
      current: entry.topicId === currentTopicId ? texts.targetCurrentSuffix : ''
    })
  )
  return [header, ...items, '', texts.targetsHint].join('\n')
}

/**
 * Resolved target of one task: "conversation #108「title」· workspace「name」（this conversation）"
 * or "a new conversation per run（work）· workspace「name」". Missing names simply drop that part —
 * the numeric ids are always present, so the text is never ambiguous.
 */
export function formatTaskTarget(
  format: TargetFormat,
  texts: ScheduleTargetTexts,
  task: Pick<ScheduledTask, 'topicId' | 'targetMode' | 'targetWorkspaceId'>,
  names: { topicTitle?: string | null; workspaceName?: string | null },
  currentTopicId: number | null
): string {
  if (task.topicId != null) {
    let out = format(texts.targetFixed, { topicId: String(task.topicId) })
    if (names.topicTitle) out += format(texts.targetTitleSuffix, { title: names.topicTitle })
    if (names.workspaceName) {
      out += format(texts.targetWorkspaceSuffix, { workspace: names.workspaceName })
    }
    if (task.topicId === currentTopicId) out += texts.targetCurrentSuffix
    return out
  }
  let out = format(texts.targetNew, {
    mode: targetModeLabel(texts, task.targetMode ?? 'work')
  })
  if (names.workspaceName) {
    out += format(texts.targetWorkspaceSuffix, { workspace: names.workspaceName })
  }
  return out
}
