/**
 * Dataset appliers: the only place that maps a remote change onto a domain table.
 *
 * The sync store owns the transaction and the cursor; an applier must only write inside the
 * transaction it is given and must be idempotent (the same change can be applied twice after a
 * crash). Identity is bridged through `data_entity_map`: a domain row keeps its historical serial
 * key, the map holds the portable `sync_id` shared by all devices.
 */
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'

export class UnsupportedDatasetError extends Error {
  constructor(dataset: string) {
    super(`No applier is registered for dataset ${dataset}`)
    this.name = 'UnsupportedDatasetError'
  }
}

/** Dispatches by dataset id; every applier sees only its own dataset. */
export class DatasetApplierRegistry implements DatasetApplier {
  private readonly appliers = new Map<DatasetId, DatasetApplier>()

  register(dataset: DatasetId, applier: DatasetApplier): this {
    if (this.appliers.has(dataset)) throw new Error(`Dataset ${dataset} already has an applier`)
    this.appliers.set(dataset, applier)
    return this
  }

  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    const applier = this.appliers.get(change.dataset)
    if (!applier) throw new UnsupportedDatasetError(change.dataset)
    await applier.apply(tx, change)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    const applier = this.appliers.get(dataset)
    if (!applier) throw new UnsupportedDatasetError(dataset)
    await applier.replace(tx, dataset, entities)
  }
}
