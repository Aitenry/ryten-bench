/**
 * Display labels for the dataset registry and its merge policies.
 *
 * The registry ids (`notes.documents`, …) are engine identifiers and are shown as-is next to the
 * translated label; their dots must not become i18n path separators, so the mapping goes through
 * flat key names. A dataset that is no longer in the registry (an old backup may reference one)
 * falls back to the raw id, which is also what the backup manifest stores.
 */
import type { DatasetId, MergePolicy } from '@shared/data-platform/datasets'

const DATASET_LABEL_KEYS: Record<DatasetId, string> = {
  'notes.documents': 'data.datasets.notesDocuments',
  'notes.images': 'data.datasets.notesImages',
  'notes.libraries': 'data.datasets.notesLibraries',
  'notes.library-entries': 'data.datasets.notesLibraryEntries',
  'notes.todos': 'data.datasets.notesTodos',
  'notes.todo-dependencies': 'data.datasets.notesTodoDependencies',
  'assistant.topics': 'data.datasets.assistantTopics',
  'assistant.messages': 'data.datasets.assistantMessages',
  'assistant.usage': 'data.datasets.assistantUsage',
  'assistant.schedules': 'data.datasets.assistantSchedules',
  'assistant.schedule-runs': 'data.datasets.assistantScheduleRuns',
  'settings.app': 'data.datasets.settingsApp',
  'plugins.state': 'data.datasets.pluginsState'
}

const MERGE_POLICY_KEYS: Record<MergePolicy, string> = {
  'lww-hlc': 'data.merge.lwwHlc',
  'append-only': 'data.merge.appendOnly',
  'set-union': 'data.merge.setUnion',
  'server-authoritative': 'data.merge.serverAuthoritative'
}

/** i18n key of a dataset label, or `null` for an id the registry no longer knows. */
export function datasetLabelKey(dataset: string): string | null {
  return DATASET_LABEL_KEYS[dataset as DatasetId] ?? null
}

/** i18n key of a merge-policy label; unknown policies fall back to the raw policy string. */
export function mergePolicyKey(policy: MergePolicy): string {
  return MERGE_POLICY_KEYS[policy] ?? policy
}
