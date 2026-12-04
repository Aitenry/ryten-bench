/**
 * Pristine edition of the main-process backup seam.
 *
 * The local-only edition ships no backup subsystem: no encrypted store, no dataset exporter or
 * importer, no `data-platform:backup:*` channel and no maintenance job. Every entry point is a
 * no-op so the lifecycle hooks can stay unconditional, and no backup module enters the bundle.
 */
import type { BackupSeam } from './contract.ts'

export const backupSeam: BackupSeam = {
  available: false,
  createParts: () => null,
  setMaintenanceProviders: () => undefined,
  startMaintenance: async () => null,
  stopMaintenance: async () => undefined,
  restartMaintenance: async () => undefined,
  isMaintenanceRunning: () => false,
  getMaintenanceState: () => null,
  getMaintenancePausedReason: () => null,
  runMaintenanceNow: async () => null
}
