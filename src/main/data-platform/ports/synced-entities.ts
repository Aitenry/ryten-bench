/**
 * Local port for "remove one synced item" (forget) plus the read model the picker uses.
 *
 * Two independent guarantees live here, and both are edition-independent:
 * - **list** returns the mapped entities of one dataset with a display title, so the renderer can
 *   offer a per-item Remove action. Only datasets with a domain table and an applier are listed
 *   (documents, todos); plugin data is never exposed through this port.
 * - **forget** deletes the local row, records the outbox tombstone and writes the
 *   `data_forgotten` marker in one transaction, keeping the identity mapping as a tombstone. The
 *   account purge itself needs a transport, so it is a separate `EntityForgetTransport` step owned
 *   by the caller: a failed purge leaves the queued delete change in the outbox and the local
 *   tombstone keeps winning on pull, which is exactly the `pending` outcome of the IPC surface.
 */
import type { DatasetId } from '../../../shared/data-platform/datasets.ts'

/** Datasets that support per-entity removal today (both have a domain table and an applier). */
export const FORGETTABLE_DATASETS: readonly DatasetId[] = Object.freeze([
  'notes.documents',
  'notes.todos'
])

const FORGETTABLE = new Set<string>(FORGETTABLE_DATASETS)

/** True when the dataset can be listed and forgotten by this build. */
export function isForgettableDataset(dataset: string): dataset is DatasetId {
  return FORGETTABLE.has(dataset)
}

/** One synced entity as shown in the picker; `updatedAt` is the stored timestamp or `null`. */
export interface SyncedEntitySummary {
  readonly entityId: string
  readonly title: string
  readonly updatedAt: string | null
}

/** Hard cap on the entity list the renderer may request, so an IPC reply stays small. */
export const SYNCED_ENTITY_LIST_LIMIT = 200

/** Stable failure codes of the local forget path, mapped to the IPC union by the service. */
export type SyncedEntityErrorCode = 'unsupported-dataset' | 'entity-not-found'

export class SyncedEntityError extends Error {
  readonly code: SyncedEntityErrorCode

  constructor(code: SyncedEntityErrorCode, message: string) {
    super(message)
    this.name = 'SyncedEntityError'
    this.code = code
  }
}

export function isSyncedEntityError(error: unknown): error is SyncedEntityError {
  return error instanceof SyncedEntityError
}

export interface SyncedEntityStore {
  /** Mapped entities of `dataset`, newest first, capped at {@link SYNCED_ENTITY_LIST_LIMIT}. */
  list(dataset: DatasetId): Promise<readonly SyncedEntitySummary[]>
  /**
   * Atomically deletes the local row, records the delete change and writes the forgotten marker.
   * Idempotent: a repeated call for an already-forgotten entity changes nothing (`created: false`).
   * Throws `entity-not-found` for an entity that is neither mapped nor already forgotten.
   */
  forget(dataset: DatasetId, entityId: string): Promise<{ created: boolean }>
  /**
   * Marks the queued delete change of an entity as acknowledged after the account purge succeeded:
   * once the server forgot the entity there is no tombstone left to push. A no-op when the change
   * was already sent or never existed.
   */
  confirmForgotten(dataset: DatasetId, entityId: string): Promise<void>
}
