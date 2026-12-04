/**
 * Preload backup seam (`@backup-preload`).
 *
 * The backup bridge is a connected-edition surface. `electron.vite.config.ts` resolves this module
 * to `connected.ts` (the real invoke wrappers) or `pristine.ts` (an empty contribution), so a
 * pristine preload bundle contains no backup method and no backup channel reference.
 */
import type {
  BackupBytesDto,
  BackupCreateRequest,
  BackupCreateResultDto,
  BackupDeleteResultDto,
  BackupIdRequest,
  BackupListEntryDto,
  BackupMaintenanceStateDto,
  BackupPinRequest,
  BackupPinResultDto,
  BackupRestoreResultDto,
  BackupStoreUsageDto,
  DataPlatformResult
} from '../../shared/data-platform/api'

/** Methods the connected bridge adds to `window.api.dataPlatform`. */
export interface BackupPreloadApi {
  listBackups: () => Promise<DataPlatformResult<BackupListEntryDto[]>>
  createBackup: (
    request?: BackupCreateRequest
  ) => Promise<DataPlatformResult<BackupCreateResultDto>>
  restoreBackup: (request: BackupIdRequest) => Promise<DataPlatformResult<BackupRestoreResultDto>>
  deleteBackup: (request: BackupIdRequest) => Promise<DataPlatformResult<BackupDeleteResultDto>>
  pinBackup: (request: BackupPinRequest) => Promise<DataPlatformResult<BackupPinResultDto>>
  getBackupStoreUsage: () => Promise<DataPlatformResult<BackupStoreUsageDto>>
  getBackupBytes: (request: BackupIdRequest) => Promise<DataPlatformResult<BackupBytesDto>>
  getBackupMaintenanceState: () => Promise<DataPlatformResult<BackupMaintenanceStateDto>>
  runBackupMaintenance: () => Promise<DataPlatformResult<BackupMaintenanceStateDto>>
}

/** A pristine build contributes no backup method at all. */
export type PartialBackupPreloadApi = Partial<BackupPreloadApi>
