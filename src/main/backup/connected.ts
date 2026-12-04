/**
 * Connected edition of the main-process backup seam.
 *
 * This is the only module allowed to import `data-platform/backup/**`, the backup dataset adapters
 * or `app/backup-maintenance-job.ts`. Selecting the edition through the `@backup` alias means a
 * pristine build never traverses any of them.
 */
import { createPgliteBackupImporter } from '../data-platform/adapters/local/backup-importer.ts'
import { createPgliteDatasetExporter } from '../data-platform/adapters/local/dataset-exporter.ts'
import {
  getBackupMaintenancePausedReason,
  getBackupMaintenanceState,
  isBackupMaintenanceRunning,
  restartProfileBackupMaintenance,
  runBackupMaintenanceNow,
  setBackupMaintenanceReadinessProvider,
  setBackupMaintenanceStoreProvider,
  startProfileBackupMaintenance,
  stopProfileBackupMaintenance
} from '../data-platform/app/backup-maintenance-job.ts'
import { createFileBackupStore, createVaultEncryption } from '../data-platform/backup/index.ts'
import {
  DATA_PLATFORM_SYNC_STATE_ID,
  type BackupMaintenancePort
} from '../data-platform/ipc/service.ts'
import type { BackupSeam } from './contract.ts'

export type { BackupMaintenanceReadiness } from './contract.ts'

/**
 * Runtime port the service uses to expose the maintenance status and the manual "run now" action.
 * The maintenance job owns timers and the single process-wide instance, so the port only forwards.
 */
const maintenancePort: BackupMaintenancePort = {
  getState: getBackupMaintenanceState,
  getPausedReason: getBackupMaintenancePausedReason,
  async runNow() {
    // A manual run is only reachable with an unlocked vault. Start the loop first when it is not
    // scheduled (for example right after a profile switch) so "run now" is never a silent no-op.
    if (!isBackupMaintenanceRunning()) await startProfileBackupMaintenance()
    return runBackupMaintenanceNow()
  }
}

export const backupSeam: BackupSeam = {
  available: true,
  createParts(deps) {
    return {
      createStore: (rootDir, vault, options) =>
        createFileBackupStore(rootDir, {
          encryption: createVaultEncryption(vault),
          ...options
        }),
      exporter: createPgliteDatasetExporter(deps.getOrm, {
        recorder: deps.changeRecorder,
        stateId: DATA_PLATFORM_SYNC_STATE_ID
      }),
      importer: createPgliteBackupImporter({
        getDb: deps.getOrm,
        appliers: deps.appliers,
        // Restored plugin snapshots are delivered to their plugins after the restore transactions
        // committed (the same effect boundary the live sync uses).
        afterImport: deps.afterImport
      }),
      maintenancePort
    }
  },
  setMaintenanceProviders(providers) {
    setBackupMaintenanceStoreProvider(providers.getStore)
    setBackupMaintenanceReadinessProvider(providers.isReady)
  },
  startMaintenance: () => startProfileBackupMaintenance(),
  stopMaintenance: () => stopProfileBackupMaintenance(),
  restartMaintenance: () => restartProfileBackupMaintenance(),
  isMaintenanceRunning: () => isBackupMaintenanceRunning(),
  getMaintenanceState: () => getBackupMaintenanceState(),
  getMaintenancePausedReason: () => getBackupMaintenancePausedReason(),
  runMaintenanceNow: () => runBackupMaintenanceNow()
}
