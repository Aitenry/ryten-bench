/**
 * The dataset registry: the single place that declares which slices of user data the platform
 * synchronises and backs up, how they merge, and whether they are enabled by default.
 *
 * It lives in `src/shared` because three consumers need the same list and must not drift: the sync
 * engine (main), the preferences UI (renderer, one switch per dataset) and the backup manifest
 * (main). It is pure metadata and imports nothing.
 */
export const DATASET_IDS = [
  'notes.documents',
  'notes.images',
  'notes.libraries',
  'notes.library-entries',
  'notes.todos',
  'notes.todo-dependencies',
  'assistant.topics',
  'assistant.messages',
  'assistant.usage',
  'assistant.schedules',
  'assistant.schedule-runs',
  'settings.app',
  'plugins.state'
] as const

export type DatasetId = (typeof DATASET_IDS)[number]

/**
 * How concurrent versions of one entity are reconciled.
 *
 * - `lww-hlc` — the newest HLC wins as a whole (settings, titles, text bodies).
 * - `append-only` — entities are immutable once written; the union of both sides is the result
 *   (messages, usage rows, run logs).
 * - `set-union` — the entity is a set of members (folder links, task dependencies); membership is
 *   unioned and removals arrive as explicit tombstones.
 * - `server-authoritative` — derived data that clients may not overwrite (graph rebuilds).
 */
export type MergePolicy = 'lww-hlc' | 'append-only' | 'set-union' | 'server-authoritative'

export interface DatasetDefinition {
  readonly id: DatasetId
  /** Payload schema version; bump when the canonical shape changes. */
  readonly version: number
  readonly merge: MergePolicy
  /** How long a delete tombstone is kept before compaction. */
  readonly tombstoneTtlDays: number
  /** Sync is on by default; the user can turn a dataset off in the Data Platform settings. */
  readonly defaultSync: boolean
  /** Included in a default backup. Derived data is excluded even when it syncs. */
  readonly backupByDefault: boolean
}

export const DATASETS: readonly DatasetDefinition[] = Object.freeze([
  {
    id: 'notes.documents',
    version: 1,
    merge: 'lww-hlc',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'notes.images',
    version: 1,
    merge: 'lww-hlc',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'notes.libraries',
    version: 1,
    merge: 'lww-hlc',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'notes.library-entries',
    version: 1,
    merge: 'lww-hlc',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'notes.todos',
    version: 2,
    merge: 'lww-hlc',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'notes.todo-dependencies',
    version: 1,
    merge: 'set-union',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'assistant.topics',
    version: 1,
    merge: 'lww-hlc',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'assistant.messages',
    version: 1,
    merge: 'append-only',
    tombstoneTtlDays: 90,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'assistant.usage',
    version: 1,
    merge: 'append-only',
    tombstoneTtlDays: 90,
    defaultSync: true,
    backupByDefault: false
  },
  {
    id: 'assistant.schedules',
    version: 1,
    merge: 'lww-hlc',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'assistant.schedule-runs',
    version: 1,
    merge: 'append-only',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: false
  },
  {
    id: 'settings.app',
    version: 1,
    merge: 'lww-hlc',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  },
  {
    id: 'plugins.state',
    version: 1,
    merge: 'lww-hlc',
    tombstoneTtlDays: 30,
    defaultSync: true,
    backupByDefault: true
  }
])

const BY_ID = new Map<DatasetId, DatasetDefinition>(DATASETS.map((d) => [d.id, d]))

export function getDataset(id: string): DatasetDefinition | undefined {
  return BY_ID.get(id as DatasetId)
}

export function isDatasetId(value: string): value is DatasetId {
  return BY_ID.has(value as DatasetId)
}

/** Resolved per-dataset sync switches for a fresh account. */
export function defaultSyncScope(): Record<DatasetId, boolean> {
  const scope = {} as Record<DatasetId, boolean>
  for (const dataset of DATASETS) scope[dataset.id] = dataset.defaultSync
  return scope
}

/** Resolved per-dataset backup selection for a fresh account. */
export function defaultBackupSelection(): Record<DatasetId, boolean> {
  const selection = {} as Record<DatasetId, boolean>
  for (const dataset of DATASETS) selection[dataset.id] = dataset.backupByDefault
  return selection
}

/**
 * Structural checks for the registry. Called by the unit tests and by the sync engine on startup so
 * a bad edit fails loudly instead of silently merging two datasets under one id.
 */
export function assertValidRegistry(datasets: readonly DatasetDefinition[] = DATASETS): void {
  const seen = new Set<string>()
  for (const dataset of datasets) {
    if (seen.has(dataset.id)) throw new Error(`Duplicate dataset id: ${dataset.id}`)
    seen.add(dataset.id)
    if (!Number.isInteger(dataset.version) || dataset.version < 1) {
      throw new Error(`Dataset ${dataset.id} has an invalid version`)
    }
    if (!Number.isInteger(dataset.tombstoneTtlDays) || dataset.tombstoneTtlDays < 1) {
      throw new Error(`Dataset ${dataset.id} has an invalid tombstone TTL`)
    }
  }
  // Only the shipped registry must cover every declared id; callers validating a subset (tests,
  // migrations) pass their own array and skip this check.
  if (datasets === DATASETS) {
    for (const id of DATASET_IDS) {
      if (!seen.has(id)) throw new Error(`The dataset registry is missing ${id}`)
    }
  }
}
