/**
 * Encrypted-at-rest storage for PGlite.
 *
 * With a vault initialized, the database runs on PGlite's in-memory filesystem and the only bytes
 * written to `<userData>/RytenBenchDB` are one encrypted snapshot. Locking therefore never has to
 * close the database: it flushes a bounded snapshot and drops the vault master key while in-flight
 * AI turns and scheduled tasks keep running.
 *
 * The app opens it through `src/main/database/store.ts` (encrypted vs legacy layout, migration,
 * snapshot policy); the modules here are the storage engine and its on-disk format. See `README.md`
 * in this directory for the format, crash-loss semantics, migration guarantees and the remaining
 * plaintext scope.
 *
 * Public surface:
 * - `EncryptedPGlite` — an in-memory PGlite whose only disk artifact is one encrypted snapshot;
 * - `EncryptedSnapshotFile` — the snapshot file codec (binary vault payload envelope + atomic write);
 * - format constants (`ENCRYPTED_SNAPSHOT_FILE`, `SNAPSHOT_HEADER`, `SNAPSHOT_AAD`).
 */
export {
  ENCRYPTED_SNAPSHOT_FILE,
  EncryptedSnapshotFile,
  SNAPSHOT_AAD,
  SNAPSHOT_HEADER,
  assertMasterKey,
  type EncryptedSnapshotFileOptions,
  type SnapshotWriteResult
} from './snapshot-file.ts'
export {
  EncryptedPGlite,
  snapshotPathFor,
  type EncryptedPGliteEngineOptions,
  type EncryptedPGliteOptions,
  type SnapshotStats
} from './encrypted-pglite.ts'
