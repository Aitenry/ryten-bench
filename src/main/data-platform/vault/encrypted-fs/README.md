# Encrypted-at-rest storage for PGlite

Status: **integrated into the app (branch `0.2.7`)**. With a vault initialized, `<userData>/RytenBenchDB`
holds only ciphertext; locking neither closes the database nor interrupts AI/scheduled work. The
legacy nodefs layout is still used when no vault exists and is migrated crash-safely on the first
unlock of an existing profile.

This directory started as an isolated prototype (commit `16b677c`). The integration added the
database wrapper (`src/main/database/store.ts`), the crash-safe migration
(`src/main/database/encrypted-migration.ts`), the in-memory database key
(`src/main/database/encryption-key.ts`) and the lock/startup/IPC wiring described below.

---

## 1. Goal

Locking the screen must make local data encrypted at rest **immediately**, while in-flight AI turns
and scheduled tasks keep running — i.e. without closing the PGlite database. The previous design
closed the database, sealed `<userData>/RytenBenchDB` into `vault-profile.bin`, then dropped the
vault key; that is why locking had to be deferred until active work drained.

The way out is to make the on-disk representation of the database **always ciphertext**; then
locking no longer needs to close the database at all.

Pinned runtime: `@electric-sql/pglite` **0.5.4** (branch `0.2.7` of this repo).

---

## 2. Verified facts about PGlite 0.5.4

Checked against the installed package (`node_modules/@electric-sql/pglite/dist`, runtime export
list, `.d.ts` and the bundled source):

| Claim                                    | Verdict                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Filesystem` / `BaseFilesystem` exported | **Partly**: only from the subpath **`@electric-sql/pglite/basefs`** (`BaseFilesystem`, `EmscriptenBuiltinFilesystem`, `ERRNO_CODES`), not from the main entry.                                                                                                                                                     |
| `MemoryFS` exported                      | Yes, from the main entry (`import { MemoryFS } from '@electric-sql/pglite'`).                                                                                                                                                                                                                                       |
| `PGliteOptions.fs`                       | Yes (`fs?: Filesystem`).                                                                                                                                                                                                                                                                                            |
| `loadDataDir`                            | Not a function: a `PGliteOptions` field (`Blob or File`, accepts tar and gzip-tar).                                                                                                                                                                                                                                 |
| `dumpDataDir`                            | Not a top-level function: `PGlite.prototype.dumpDataDir(compression)` returning `File or Blob`.                                                                                                                                                                                                                     |
| Custom VFS possible                      | Yes, but explicitly unstable — see §3.                                                                                                                                                                                                                                                                              |
| `syncToFs` runs after every query        | **Yes for autocommit queries**: `exec`/`query` await `fs.syncToFs()` (unless inside `transaction()`); `close()` syncs; `dumpDataDir` does not. Measured on 0.5.4: 1 sync per autocommit `exec`/`query`, 1 sync during init, 1 sync for a whole `pg.transaction(...)` call — and that one sync happens **at `BEGIN`, before the transactional writes**, not at `COMMIT`. |

---

## 3. Approach comparison (kept for context)

### (a) Custom `Filesystem` (BaseFilesystem subclass, in-memory tree, encrypted files on `syncToFs`)

Technically viable (a spike initialized a real cluster and dumped 40 MB over 1002 files), but the
emscripten bridge is **undocumented and explicitly unstable**; known bridge bugs and the
`transaction()` sync-at-BEGIN problem make crash atomicity a project of its own. Rejected for now.

### (b) In-memory PGlite + encrypted `dumpDataDir` snapshots (shipped)

`new PGlite()` (memoryfs) + `dumpDataDir('gzip')` → seal with the vault database key → atomic
replace of one file; open = decrypt → `loadDataDir` Blob. Uses only the documented
`dumpDataDir`/`loadDataDir`/`PGliteOptions` surface.

- **Durability**: a crash loses every write since the last successful snapshot; the snapshot itself
  is never torn (atomic rename) and is a crash-consistent filesystem image because `dumpDataDir`
  walks the FS and builds the tar synchronously in one JS turn.
- **Performance**: snapshot cost is proportional to cluster size, not to the last write. Measured in
  this repo: 45 MiB PGDATA → **≈ 0.47 s** (dump ≈ 0.44 s + encrypt/write ≈ 0.02 s, gzip included);
  reopen ≈ 0.47 s, fresh open ≈ 1.05 s.
- **API stability risk: lowest**.
- **Trade-off**: a memory spike during snapshot (~2–3× PGDATA) and a crash window equal to the
  snapshot interval. Both documented in §7.

### (c) Subclass/adapt `BaseFilesystem` and wrap `NodeFS`

Not viable: `NodeFS` is not a `BaseFilesystem`, its reads/writes never pass through JavaScript, and
the public `Filesystem` interface only has whole-filesystem hooks.

---

## 4. Integration layers and API

| File                                        | Responsibility                                                                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `snapshot-file.ts`                          | `EncryptedSnapshotFile`: one-file encrypted format, binary vault envelope, atomic write, error codes, stale-temp cleanup.                                |
| `encrypted-pglite.ts`                       | `EncryptedPGlite`: in-memory PGlite + open/snapshot/close lifecycle, serialized snapshots, timing stats, key-copy wipe on close.                         |
| `src/main/database/store.ts`                | `DatabaseStore`: chooses encrypted vs legacy layout, migrates legacy directories, `flushSnapshot()`, debounced write policy, final snapshot on `close()`. |
| `src/main/database/encrypted-migration.ts`  | Crash-safe legacy→encrypted migration, recovery state machine, version marker.                                                                            |
| `src/main/database/encryption-key.ts`       | In-memory database snapshot key (derived once per unlock, retained across locks, wiped on quit).                                                          |
| `src/main/database/loading.ts`              | Electron facade (`Database`, `createDatabase`) resolving `getDatabaseDir()` and the key.                                                                  |

```ts
const db = await EncryptedPGlite.open({
  dataDir: '/…/RytenBenchDB',      // directory that holds the encrypted snapshot
  masterKey,                       // 32-byte database snapshot key (caller owns/wipes it)
  snapshotFileName?: 'pglite-snapshot.bin',
  engineOptions?: PGliteOptions,   // extensions / parsers, never fs/dataDir/loadDataDir
  snapshotOnClose?: true           // final snapshot during close() (default true)
})
db.pg                              // the underlying PGlite client (in-memory FS)
await db.snapshot()                // gzip-dump → encrypt → atomic replace; serialized
db.lastSnapshot                    // { sequence, payloadBytes, fileBytes, dumpMs, writeMs, durationMs, completedAt }
await db.close()                   // final snapshot (unless disabled) + PGlite.close()
EncryptedPGlite.snapshotExists(dataDir)  // cheap first-run / upgrade detection
```

The app never uses `EncryptedPGlite` directly; it calls `Database` (`flushSnapshot()`,
`isEncrypted`, `close()`, `getDatabase()`), which keeps the existing query/ORM/migration API
unchanged.

### On-disk format (version 1)

One file per database, no block layer:

```
<dataDir>/pglite-snapshot.bin
  line 1: "RYTENBENCH-PGLITE-SNAPSHOT/1 gzip"          (plaintext, no user data)
  newline
  binary vault payload envelope:
    0x01 || 12-byte nonce || ciphertext || 16-byte GCM tag
```

- **Plaintext payload** = the `File`/`Blob` returned by `PGlite.dumpDataDir('gzip')`: a gzipped tar
  of the whole PGDATA directory (all database files, WAL, catalogs).
- **Cipher**: AES-256-GCM, 96-bit random nonce, 128-bit tag. Key = HKDF-SHA256(database key, info
  `rytenbench/vault/v1/envelope`); the database key itself is
  HKDF-SHA256(vault master key, info `rytenbench/vault/v1/pglite-snapshot`).
- **Binary envelope**: `vault/envelope.ts` `sealPayloadBytes`/`openPayloadBytes` (version byte
  `0x01`), which shares the AEAD implementation with the string envelope but skips the base64 pass.
  At the measured 7.9 MiB payload this saves ≈ 2.6 MiB and one full pass over the bytes.
- **AAD**: the constant `rytenbench/vault/pglite-snapshot/v1`. This binds the envelope to "PGlite
  snapshot v1": a sync payload or profile-container chunk can never be replayed as a database
  snapshot (and vice versa). Changing it would invalidate every snapshot, so it is versioned
  independently from the vault envelope version.
- **Atomicity**: `writeFileAtomic` (existing vault helper): create
  `pglite-snapshot.bin.tmp-<pid>-<hex>` with mode `0600` → write → `fsync` → `rename` over the
  target → best-effort directory `fsync`. A crash leaves either the previous complete snapshot or
  the new complete one; a leftover temp sibling is deleted by the next `open()`.
- **Failure codes** (`VaultError.code`): `not-initialized` (no snapshot), `container-corrupt`
  (bad/foreign header, payload not loadable), `decryption-failed` (wrong key or tampered
  ciphertext), `invalid-argument` (missing/wrong-length key), `io-error` (disk).
- **Wrong/missing key behaviour**: decryption happens before any PGlite instance or file write is
  created; the profile directory is byte-for-byte unchanged on failure.

A completed migration also writes `<dataDir>/.encrypted-profile.json`, a plaintext version marker
(`version`, `format`, `snapshot`, `migratedFrom`, `migratedAt`). It contains no user data.

---

## 5. Database key and lock lifecycle

The database snapshot key is a dedicated HKDF subkey of the vault master key
(`rytenbench/vault/v1/pglite-snapshot`). It is derived once after a successful vault
initialize/unlock (`src/main/ipc/data-platform.ts`), kept in memory by
`src/main/database/encryption-key.ts`, and wiped only when the app quits after
`Database.close()` wrote the final snapshot.

What a lock now does with encrypted storage active:

1. the lock screen goes up immediately (as before), content protection on;
2. the deferred coordinator sees "no work to drain" (there is nothing to seal), flushes a bounded
   snapshot (≤ 10 s upper bound, normally ≈ 0.5 s, running in the background), and drops the **vault
   master key**;
3. the database stays open with its own key: in-flight AI turns and scheduled jobs keep reading and
   writing, and the 10 s write debounce keeps persisting them;
4. sync and backup payload sealing pause with `vault-locked` exactly as before (the backup
   maintenance loop is stopped before the key is dropped).

Unlock re-derives nothing for the database: the database key is already installed and the database
is already open; a runtime unlock is a no-op for the database. Quit closes the database, which takes
the final snapshot.

`ProfileVaultController` is out of the database path in this layout: `sealProfileForLock()` and
`sealProfileForQuit()` return `skipped` (`encrypted-database-at-rest`) and `deferred-seal` reports
no draining work. The controller is still used to upgrade a profile that has a legacy
`vault-profile.bin`: after unlock it extracts the container to `<dataDir>` and the extracted
plaintext cluster is migrated to the encrypted store.

Startup gate: with a vault initialized, `isProfileSealedOnDisk()` is always true, so the splash page
requires an unlock (lock screen or vault panel) before the database is opened or migrated. This is
inherent: the database key only exists after an unlock.

---

## 6. Snapshot policy and measured cost

| Trigger                          | Where                                                                                        |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| after startup migrations         | `windows/startup.ts` (after `runMigrations` + workspace reconciliation)                       |
| after account-switch reconnect   | `profiles/live.ts`, `vault/profile-vault-runtime.ts`                                          |
| committed writes (debounced)     | `database/store.ts`: 10 s trailing debounce, write statements detected at the client proxy, transactions on commit |
| lock (bounded, background)       | `lock/service.ts`: `flushSnapshot({ timeoutMs: 10_000 })`                                     |
| quit                             | `Database.close()` final snapshot                                                             |
| explicit                         | `Database.flushSnapshot()`                                                                    |

Snapshots are serialized by `EncryptedPGlite.snapshot()`, so overlapping debounce/lock/quit flushes
cannot corrupt the file. A failed snapshot is logged and recorded on the wrapper
(`lastSnapshotError`); the previous snapshot stays a complete, safe state.

Measured on this machine (Windows, Node 22.21, real drizzle migrations, 6 × 512 KiB random-base64
documents, PGDATA 45.0 MiB uncompressed): snapshot **467 ms** (dump 444 ms + encrypt/write 21 ms),
payload 7.9 MiB, file 7.9 MiB with the binary envelope (the string envelope was 10.5 MiB); reopen
and final-snapshot-on-close ≈ 0.48 s each. For a database with ~60 MB of user payload expect
roughly 0.8–1.3 s per snapshot and a peak RSS during snapshot of ~250–350 MiB. The tar walk blocks
the main thread for ~50 ms per 45 MiB.

Crash-loss semantics:

| Event                                              | Data on disk                                                  | After reopen                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| write, then snapshot OK                            | all committed writes in the snapshot                          | everything present                                                                      |
| process crash before the next snapshot             | last successful snapshot only                                 | writes after that snapshot are lost (bounded by the 10 s debounce on a clean run)       |
| crash during snapshot                              | previous snapshot (temp file ignored; temp cleaned next open) | as of previous snapshot                                                                 |
| wrong key / tampered file                          | unchanged ciphertext                                          | explicit `VaultError`, nothing created/modified                                         |

---

## 7. Upgrade from the legacy nodefs layout

Migration runs from `DatabaseStore.open({ key })` (first startup after the unlock, vault
create-in-session, or account switch to a not-yet-migrated account):

1. open the legacy nodefs cluster, `dumpDataDir('gzip')`, close;
2. write the snapshot into a staging sibling `RytenBenchDB.enc-migrating-<stamp>`;
3. reopen the staging store with the real key and run an integrity query (drizzle migration count,
   fallback `pg_catalog`), so an unusable snapshot never replaces the legacy cluster;
4. rename `RytenBenchDB` → `RytenBenchDB.legacy-<stamp>` (kept, never deleted);
5. rename the staging directory → `RytenBenchDB`;
6. write `.encrypted-profile.json`.

`recoverInterruptedMigration` runs before every open and completes/rolls back a crash:

| Crash point                              | On-disk state                                       | Next start                                    |
| ---------------------------------------- | --------------------------------------------------- | --------------------------------------------- |
| during dump / staging write / verify     | legacy cluster untouched + partial staging sibling  | staging is discarded, migration retried       |
| after staging verified, before rename 4  | legacy cluster untouched + verified staging sibling | staging is discarded, migration retried       |
| after rename 4, before rename 5          | no working dir; legacy sibling + verified staging   | staging is promoted (legacy sibling kept)     |
| after rename 5, before marker 6          | encrypted store; legacy sibling; no marker          | store opens normally, marker is written       |
| after marker 6                           | encrypted store + marker + legacy sibling           | normal                                        |

The migration is reversible: remove the encrypted directory, rename
`RytenBenchDB.legacy-<stamp>` back, and the previous build's nodefs cluster opens as before.

---

## 8. Remaining plaintext scope

Not covered by the encrypted store (unchanged from the previous design):

- `userData/plugin-state/` (plugin settings written by `src/main/lattice/sync.ts` and plugin
  templates);
- `userData/file-history/` (file-change snapshots);
- `userData/chat/`, `tool-output/` and other cache directories, `lattice-sync.json`, settings,
  logs, plugin packages;
- the kept `RytenBenchDB.legacy-<stamp>` archive is the **previous plaintext cluster**. The app never
  reads it, but it stays plaintext on disk until removed manually; account switching does not move
  it (it is created once at migration time);
- PGlite memory spaces (`data/memory/**`) are separate databases and are not part of this store.

Moving plugin-state/file-history into the profile container or the database is a separate
profile-layout refactor. Downgrading to a build without the encrypted store is not supported: the
old build finds no `PG_VERSION`, creates an empty plaintext database and cannot read the snapshot.

Other limits:

- RAM is plaintext while the process runs (as it must for tasks to continue); locking encrypts the
  disk, not memory. Same model as the previous profile seal.
- no secure erase: deleting the legacy archive leaves ordinary filesystem remnants on SSD /
  copy-on-write filesystems (the previous profile seal had the same property).
- memory spike during snapshot (~2–3× PGDATA); a streaming tar→gzip→AEAD pipeline would cut it but
  requires reimplementing `dumpTar` (undocumented Emscripten FS access) — later optimisation.
- a worker thread cannot be used without moving the whole PGlite instance to a worker (out of scope).
- a crash/downgrade cannot read the store without the vault factor, by design.
- key rotation (not implemented in the vault yet) would re-encrypt on the next snapshot; hold both
  keys until one snapshot with the new key succeeded.

---

## 9. Verification

- `node --no-warnings tests/encrypted-storage.test.mts` — 29 checks: binary envelope
  round-trip/tamper/AAD, store open/write/snapshot/reopen, on-disk ciphertext scan, lock flush with
  an active writer stream, wrong-key rejection, migration happy path + crash at every step +
  reversibility, legacy fallback, quit flush, key-holder lifecycle, and source-level wiring
  assertions for lock/startup/lifecycle.
- `node --no-warnings tests/encrypted-pglite-poc.test.mts` — the original end-to-end prototype proof
  (multi-MB payload, crash child, ciphertext scan) still passes with the binary envelope.
- `pnpm typecheck` (node + web), `pnpm lint` (no new errors), full `pnpm test` (all files) and
  `pnpm verify:editions` pass; see the round report for the exact numbers.

No new dependencies were added.
