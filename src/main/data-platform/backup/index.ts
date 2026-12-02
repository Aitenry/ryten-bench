/**
 * Backup core — public API for the main process.
 *
 * A backup is an immutable, encrypted, content-addressed snapshot of selected datasets at a sync
 * cursor (RFC §9). Everything here is pure Node (no Electron, no renderer, no network):
 *
 * ```
 * const encryption = createVaultEncryption(vaultService)      // unlock the vault first
 * const backups = createFileBackupStore(join(userDataDir, 'backups'), { encryption })
 *
 * const manifest = await backups.create({ datasets, cursor })
 * const catalog = await backups.list()                        // newest first, invalid entries flagged
 * const detail = await backups.inspect(manifest.id)           // exact entity and byte counts
 * const restored = await backups.restore(manifest.id)         // verifies hash + AEAD before returning
 * await backups.pin(manifest.id, true)
 * await backups.applyRetention({ keepLast: 10, keepWeeklyDays: 90 })
 * const freed = await backups.garbageCollect()                // bytes reclaimed after deletes
 * const usage = await backups.getStoreUsage()                 // unique chunk files + manifests on disk
 * const reclaimable = await backups.backupBytes(manifest.id)  // bytes a delete + GC would free
 *
 * const maintenance = new BackupMaintenance({ store: backups, clock, logger })
 * await maintenance.start()   // verify the newest 3, apply retention, GC, then run daily at 03:00
 * ```
 *
 * Store layout (`rootDir` is the backups directory, for example `<userData>/backups`):
 *
 * ```
 * <rootDir>/<id>/manifest.json.enc
 * <rootDir>/chunks/<sha256-prefix>/<sha256>.bin
 * ```
 *
 * Chunks are shared across all backups and datasets, so a repeated backup only writes the bytes it
 * has not stored before. Deleting a backup does not delete chunks; `garbageCollect()` removes the
 * chunks no live manifest references. `getStoreUsage()` therefore walks the actual files instead of
 * summing the per-backup manifest totals (which would count every shared chunk once per backup).
 */
export {
  BackupError,
  describeError,
  isBackupError,
  toBackupErrorInfo,
  type BackupErrorCode,
  type BackupErrorInfo
} from './errors.ts'
export {
  BACKUP_CHUNK_FORMAT,
  BACKUP_CHUNK_FORMAT_VERSION,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BACKUP_MANIFEST_AAD_FORMAT,
  CHUNKS_DIR_NAME,
  CHUNK_FILE_SUFFIX,
  CHUNK_HASH_RE,
  MANIFEST_FILE_NAME,
  MAX_ENTITY_ID_LENGTH,
  MAX_MANIFEST_BYTES,
  PIN_MARKER_FILE_NAME,
  STAGING_SUFFIX,
  assertSafeBackupId,
  chunkAad,
  chunkRelativePath,
  encodeChunkFile,
  hashChunk,
  isChunkHash,
  isSafeBackupId,
  isSafeDatasetId,
  isSafeEntityId,
  manifestAad,
  parseChunkFile,
  parseManifest,
  payloadBytes,
  serializeManifest,
  validateChunkAad,
  type BackupChunkRecord,
  type BackupCreateInput,
  type BackupDatasetInput,
  type BackupDatasetManifest,
  type BackupEntityInput,
  type BackupManifest,
  type BackupPayload,
  type ChunkPayloadKind
} from './format.ts'
export { createVaultEncryption, type EncryptionPort } from './encryption.ts'
export {
  BackupManager,
  DEFAULT_KEEP_LAST,
  DEFAULT_KEEP_WEEKLY_DAYS,
  createFileBackupStore,
  type BackupInspection,
  type BackupListEntry,
  type BackupManagerOptions,
  type BackupProgress,
  type BackupStoreUsage,
  type BackupVerification,
  type DatasetInspection,
  type DeleteBackupOptions,
  type FileBackupStoreOptions,
  type InvalidBackupListEntry,
  type RestoredDataset,
  type RestoredEntity,
  type RetentionOptions,
  type RetentionResult,
  type ValidBackupListEntry
} from './manager.ts'
export {
  ChunkStore,
  type ChunkFileInfo,
  type ChunkGarbageCollection,
  type ChunkWriteResult
} from './chunk-store.ts'
export {
  BackupMaintenance,
  DEFAULT_MAINTENANCE_HOUR,
  DEFAULT_MAINTENANCE_MINUTE,
  DEFAULT_VERIFY_NEWEST,
  MAINTENANCE_DAY_MS,
  nextMaintenanceOccurrence,
  type BackupMaintenanceOptions,
  type BackupMaintenanceResult,
  type BackupMaintenanceRunReason,
  type BackupMaintenanceState,
  type BackupStore,
  type Clock,
  type Logger
} from './maintenance.ts'
