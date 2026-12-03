/**
 * Encrypted-at-rest storage for PGlite — isolated prototype.
 *
 * Nothing outside this directory imports it yet. The real integration will wire it into
 * `database/loading.ts` / the vault runtime; see `README.md` in this directory for the research
 * summary, the on-disk format, the crash-loss semantics and the step plan.
 *
 * Public surface:
 * - `EncryptedPGlite` — an in-memory PGlite whose only disk artifact is one encrypted snapshot;
 * - `EncryptedSnapshotFile` — the snapshot file codec (vault payload envelope + atomic write);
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
