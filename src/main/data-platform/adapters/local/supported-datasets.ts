/**
 * The datasets the local backup adapters (exporter/importer) support today.
 *
 * It is one list instead of two so the exporter and importer can never drift: a dataset that can
 * be written into a backup must also be restorable from one, and vice versa. Every other registry
 * dataset is still a harness/domain dataset waiting for its applier and canonical payload.
 *
 * `settings.app` is a single-entity dataset backed by `settings.json` instead of a database table,
 * so its exporter/importer halves go through the whitelist projection in `appliers/settings.ts`
 * rather than a domain row. `assistant.topics` / `assistant.messages` are the assistant conversation
 * domain tables (`harness_topic` / `harness_dialogue`); messages are restored after topics because
 * of the topic foreign key (`importPriority` in `backup-importer.ts`). `assistant.usage`
 * (`harness_dialogue_usage`) is restored after messages because a usage row references the assistant
 * reply it accounts for. `notes.todo-dependencies` (`task_dependencies`) is restored after todos,
 * `assistant.schedules` (`scheduled_tasks`) after the topics/workspaces they reference, and
 * `assistant.schedule-runs` (`scheduled_task_runs`) last, after its schedules.
 *
 * `plugins.state` is the one dataset whose store of record is a small table of opaque plugin
 * snapshots (`plugin_state_sync`): the applier and its effect runner live in
 * `appliers/plugins-state.ts` and `app/plugins-state-sync.ts`, and a backup stores exactly that
 * table's rows.
 */
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'

export const SUPPORTED_BACKUP_DATASETS: readonly DatasetId[] = Object.freeze([
  'assistant.messages',
  'assistant.schedules',
  'assistant.schedule-runs',
  'assistant.topics',
  'assistant.usage',
  'notes.documents',
  'notes.images',
  'notes.libraries',
  'notes.library-entries',
  'notes.todos',
  'notes.todo-dependencies',
  'plugins.state',
  'settings.app'
])

const SUPPORTED = new Set<string>(SUPPORTED_BACKUP_DATASETS)

/** True when both backup directions exist for `dataset`. */
export function isSupportedBackupDataset(dataset: string): dataset is DatasetId {
  return SUPPORTED.has(dataset)
}
