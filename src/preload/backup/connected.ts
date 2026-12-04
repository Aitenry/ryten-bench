/**
 * Connected edition of the preload backup seam: the `data-platform:backup:*` invoke wrappers.
 *
 * A pristine build aliases `@backup-preload` to `pristine.ts`, so neither these methods nor the
 * backup channel constants reach its preload bundle.
 */
import { ipcRenderer } from 'electron'
import {
  DATA_PLATFORM_IPC,
  type BackupCreateRequest,
  type BackupIdRequest,
  type BackupPinRequest
} from '../../shared/data-platform/api'
import type { BackupPreloadApi } from './contract'

export function createBackupPreloadApi(): BackupPreloadApi {
  return {
    /** Backup catalog, newest first; unreadable backups are flagged instead of failing the list. */
    listBackups: () => ipcRenderer.invoke(DATA_PLATFORM_IPC.backupList),
    /** Create a backup of the selected datasets (the main process exports the data). */
    createBackup: (request?: BackupCreateRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.backupCreate, request),
    /** Verify and restore a backup (payload application stays in the main process). */
    restoreBackup: (request: BackupIdRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.backupRestore, request),
    /** Delete a backup; a pinned backup is refused (`backup-pinned`) until it is unpinned. */
    deleteBackup: (request: BackupIdRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.backupDelete, request),
    /** Pin / unpin a backup so the retention policy keeps it. */
    pinBackup: (request: BackupPinRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.backupPin, request),
    /**
     * Exact on-disk usage of the backup store (unique chunk files plus manifest files). Unlike the
     * sum of the manifest totals this does not count a shared chunk once per backup.
     */
    getBackupStoreUsage: () => ipcRenderer.invoke(DATA_PLATFORM_IPC.backupUsage),
    /** Bytes a delete followed by garbage collection would actually free for one backup. */
    getBackupBytes: (request: BackupIdRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.backupBytes, request),
    /** Background maintenance status: last/next run, counters and failed state. */
    getBackupMaintenanceState: () => ipcRenderer.invoke(DATA_PLATFORM_IPC.backupMaintenanceState),
    /** Run one verify → retention → garbage-collection cycle now; resolves with the post-run state. */
    runBackupMaintenance: () => ipcRenderer.invoke(DATA_PLATFORM_IPC.backupMaintenanceRun)
  } as BackupPreloadApi
}
