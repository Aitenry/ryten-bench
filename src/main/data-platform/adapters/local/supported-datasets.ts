/**
 * The datasets the local backup adapters (exporter/importer) support today.
 *
 * It is one list instead of two so the exporter and importer can never drift: a dataset that can
 * be written into a backup must also be restorable from one, and vice versa. Every other registry
 * dataset is still a harness/domain dataset waiting for its applier and canonical payload.
 */
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'

export const SUPPORTED_BACKUP_DATASETS: readonly DatasetId[] = Object.freeze([
  'notes.documents',
  'notes.images',
  'notes.wikis',
  'notes.todos'
])

const SUPPORTED = new Set<string>(SUPPORTED_BACKUP_DATASETS)

/** True when both backup directions exist for `dataset`. */
export function isSupportedBackupDataset(dataset: string): dataset is DatasetId {
  return SUPPORTED.has(dataset)
}
