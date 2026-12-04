/**
 * Main-process backup seam (`@backup`).
 *
 * The backup subsystem — encrypted store, dataset exporter/importer and the background maintenance
 * job — is a connected-edition feature. `electron.vite.config.ts` resolves `@backup` to
 * `connected.ts` or `pristine.ts`, so a pristine build never traverses any implementation module.
 *
 * Only types cross this seam: the composition root passes plain database ports in and gets the
 * service options back, which keeps the pristine stub free of runtime imports.
 */
import type { DatasetApplierRegistry } from '../data-platform/adapters/local/appliers/registry.ts'
import type { BackupMaintenanceReadiness } from '../data-platform/app/backup-maintenance-job.ts'
import type { ChangeRecorder } from '../data-platform/app/change-recorder.ts'
import type {
  BackupMaintenanceState,
  BackupManager,
  BackupStore
} from '../data-platform/backup/index.ts'
import type {
  BackupMaintenancePort,
  BackupStoreFactoryOptions,
  DatasetExporter,
  DatasetImporter
} from '../data-platform/ipc/service.ts'
import type { VaultService } from '../data-platform/vault/index.ts'
import type { Orm } from '../database/orm.ts'

/** Database ports the composition root hands to the connected backup wiring. */
export interface BackupPartsDeps {
  /** Opens the local database for the dataset adapters. */
  readonly getOrm: () => Promise<Orm>
  /** The same change recorder the sync engine and the write cores use. */
  readonly changeRecorder: ChangeRecorder
  /** The dataset applier registry shared with the sync engine. */
  readonly appliers: DatasetApplierRegistry
  /** Delivers restored plugin snapshots after the import transactions commit. */
  readonly afterImport: () => Promise<void>
}

/** What `DataPlatformService` needs to serve the backup IPC surface. */
export interface BackupParts {
  /** Builds the encrypted store for the profile's backup directory. */
  readonly createStore: (
    rootDir: string,
    vault: VaultService,
    options: BackupStoreFactoryOptions
  ) => BackupManager
  readonly exporter: DatasetExporter
  readonly importer: DatasetImporter
  readonly maintenancePort: BackupMaintenancePort
}

/** Providers the app registers before any maintenance loop can start. */
export interface BackupMaintenanceProviders {
  /** The process-wide store bound to the vault encryption. */
  readonly getStore: () => BackupStore
  /** Whether a cycle may run (database ready + vault unlocked). */
  readonly isReady: () => BackupMaintenanceReadiness
}

export interface BackupSeam {
  /** Compile-time constant: `true` in the connected edition, `false` in a pristine build. */
  readonly available: boolean
  /** Builds the connected wiring, or `null` when this edition has no backup subsystem. */
  createParts(deps: BackupPartsDeps): BackupParts | null
  setMaintenanceProviders(providers: BackupMaintenanceProviders): void
  startMaintenance(): Promise<BackupMaintenanceState | null>
  stopMaintenance(): Promise<void>
  restartMaintenance(): Promise<void>
  isMaintenanceRunning(): boolean
  getMaintenanceState(): BackupMaintenanceState | null
  getMaintenancePausedReason(): string | null
  runMaintenanceNow(): Promise<BackupMaintenanceState | null>
}

export type { BackupMaintenanceReadiness }
