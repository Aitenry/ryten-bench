# Encrypted-at-rest storage for PGlite — research + prototype

Status: **isolated prototype, not wired into the app.** Nothing outside this directory imports it,
no existing vault/lock/database/edition code was modified, and no dependency was added.

Goal (user requirement, 2026-12): locking the screen makes local data encrypted at rest
**immediately**, while in-flight AI turns and scheduled tasks keep running — i.e. without closing
the PGlite database. The pre-existing design closes the database, seals `<userData>/RytenBenchDB`
into `vault-profile.bin`, then drops the vault key; that is why locking had to be deferred until
active work drained.

The way out is to make the on-disk representation of the database **always ciphertext**; then
locking no longer needs to close the database at all. This directory evaluates how to build that
and prototypes the recommended approach.

Pinned runtime: `@electric-sql/pglite` **0.5.4** (branch `0.2.7` of this repo).

---

## 1. Verified facts about PGlite 0.5.4

Checked against the installed package (`node_modules/@electric-sql/pglite/dist`, runtime export
list, `.d.ts` and the bundled source):

| Claim                                    | Verdict                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Filesystem` / `BaseFilesystem` exported | **Partly**: only from the subpath **`@electric-sql/pglite/basefs`** (`BaseFilesystem`, `EmscriptenBuiltinFilesystem`, `ERRNO_CODES`), not from the main entry.                                                                                                                                                                                                          |
| `MemoryFS` exported                      | Yes, from the main entry (`import { MemoryFS } from '@electric-sql/pglite'`).                                                                                                                                                                                                                                                                                           |
| `PGliteOptions.fs`                       | Yes (`fs?: Filesystem`).                                                                                                                                                                                                                                                                                                                                                |
| `loadDataDir`                            | Not a function: a `PGliteOptions` field (`Blob or File`, accepts tar and gzip-tar).                                                                                                                                                                                                                                                                                     |
| `dumpDataDir`                            | Not a top-level function: `PGlite.prototype.dumpDataDir(compression)` returning `File or Blob`.                                                                                                                                                                                                                                                                         |
| Custom VFS possible                      | Yes, but explicitly unstable — see §2.                                                                                                                                                                                                                                                                                                                                  |
| `syncToFs` runs after every query        | **Yes for autocommit queries**: `exec`/`query` await `fs.syncToFs()` (unless inside `transaction()`); `close()` syncs; `dumpDataDir` does not. Measured on 0.5.4: 1 sync per autocommit `exec`/`query`, 1 sync during init, 1 sync for a whole `pg.transaction(...)` call — and that one sync happens **at `BEGIN`, before the transactional writes**, not at `COMMIT`. |

`Database` (the app wrapper) constructs `new PGlite(dbDir)` (nodefs) in
`src/main/database/loading.ts`; there is exactly one PGlite instance, in the Electron main process.

---

## 2. Approach comparison

### (a) Custom `Filesystem` (BaseFilesystem subclass, in-memory tree, encrypted files on `syncToFs`)

What it takes: subclass `@electric-sql/pglite/basefs` `BaseFilesystem`, implement ~15 Node-like
methods (`lstat`, `mkdir`, `open`, `read`, `write`, `readdir`, `rename`, `rmdir`, `truncate`,
`unlink`, `utimes`, `writeFile`, `chmod`, `close`, `fstat`), keep the PGDATA tree in memory, track
dirty files, and in `syncToFs()` re-encrypt + atomically replace only the changed files
(`initialSyncFs` loads/decrypts the store, `closeFs` flushes). This is how PGlite's own OPFS-AHP VFS
works: `dist/fs/opfs-ahp.js` defines `class extends BaseFilesystem` and implements exactly these
methods, persisting the tree as a JSON state file plus per-file data.

Evidence it is technically viable: a ~250-line in-memory `BaseFilesystem` spike (not shipped)
initialized a real PGlite cluster, ran `create table` / `insert` / `select`, and
`dumpDataDir('none')` returned a 40 MB tarball over 1002 files. First initdb through the bridge took
~4.8 s.

Evidence it is risky:

- `BaseFilesystem`'s emscripten bridge is **undocumented and explicitly unstable**. PGlite
  maintainer on issue #481 after exporting it (PR #493): _"This API is not stable, we may
  significantly change it in future… If there are changes, they will still be mostly analogous to
  each other."_ The filesystem docs page only says custom VFS support is planned.
- Known bridge bugs/behaviour mismatches: issue #810 reports random errors and `lstat('')` calls
  (the same spike observed one `lstat('')`); thrown FS errors **must** carry a numeric `code` mapped
  through `ERRNO_CODES`, otherwise PGlite surfaces misleading errno errors — the first spike attempt
  failed initdb with `could not write file "/pglite/data/PG_VERSION": Bad file descriptor` until
  errors were converted to `ErrnoError`-style numeric codes.
- Durability would be the best of the three (roughly nodefs-like: at most the in-flight query is
  lost), **but** the `transaction()` API syncs at `BEGIN`, not at `COMMIT` (measured above), so the
  integration would have to call `await pg.syncToFs()` after every transaction (and after any
  explicit `BEGIN … COMMIT` sequence) — easy to get wrong.
- Crash atomicity across files is the implementer's problem: each file can be replaced atomically
  (encrypt → temp file → fsync → rename), but a crash can leave WAL newer than data files (Postgres
  recovery handles that) while deletions/renames need ordering rules; getting this fully right is a
  project of its own and cannot be validated without fault-injection tests.
- Steady-state cost is low (only dirty files are re-encrypted; PGlite describes its own IdbFs as
  "a few milliseconds after each query"). Open has to decrypt the whole store, which is comparable
  to approach (b).

### (b) In-memory PGlite + encrypted `dumpDataDir` snapshots (recommended, prototyped)

`new PGlite()` (memoryfs) + `dumpDataDir('gzip')` → seal with the vault master key → atomic replace
of one file; open = decrypt → `loadDataDir` Blob. This is the approach used by the reference
`@decryption/vault` package (npm 0.4.4, `@electric-sql/pglite ^0.5.4`): _"an in-memory PGlite
database … persisted as one encrypted snapshot"_; its `save()` does
`dumpDataDir('gzip')` → envelope → temp file → rename, and `open()` does
`loadDataDir: new Blob([tarball], {type:'application/x-gzip'})`.

- **Durability**: a crash loses every write since the last successful snapshot (snapshot interval /
  explicit flush points); the snapshot itself is never torn (atomic rename), and it is a
  crash-consistent filesystem image because `dumpDataDir` walks the FS and builds the tar
  synchronously in one JS turn (only gzip and the disk write are async).
- **Performance**: snapshot cost is dominated by reading/tarring the whole PGDATA and is therefore
  proportional to cluster size, not to the size of the last write. Measured: 45 MiB PGDATA →
  **494 ms** (dump 454 ms + encrypt/write 38 ms, gzip included). Reopen 464 ms, fresh open 1.05 s,
  close 505 ms. See §4.
- **API stability risk: lowest** — uses only the documented `dumpDataDir` / `loadDataDir` /
  `PGliteOptions` surface, no internals, and is exactly what the reference implementation ships.
- **Trade-off**: file size +33% because the vault envelope is a base64url string, and a memory
  spike during snapshot (~2–3× PGDATA). Both are fixable later without changing the architecture
  (binary envelope; see §6).

### (c) Subclass/adapt `BaseFilesystem` and wrap `NodeFS`

Not viable as a distinct approach:

- `NodeFS` (`@electric-sql/pglite/nodefs`) **is not** a `BaseFilesystem`; it extends
  `EmscriptenBuiltinFilesystem` and its `init()` mounts Emscripten's built-in `NODEFS` directly, so
  its reads/writes never pass through JavaScript. There is no hook to wrap it at block level.
- The public `Filesystem` interface only has whole-filesystem hooks (`init`, `initialSyncFs`,
  `syncToFs`, `dumpTar`, `closeFs`) — no per-read/per-write hook, so it cannot be used to
  intercept a wrapped NodeFS either. `PROXYFS` exists inside Emscripten but is not exposed through
  PGlite's public API.
- The only "custom wrapper" that can intercept bytes is a new in-memory/custom VFS, i.e. approach
  (a), with the same risks.

### Comparison

|                     | (a) Custom BaseFilesystem + encrypted files                  | (b) In-memory + encrypted snapshots                | (c) Wrap NodeFS |
| ------------------- | ------------------------------------------------------------ | -------------------------------------------------- | --------------- |
| Viable              | Technically yes (spike); no docs                             | **Yes (prototyped)**                               | No hook exists  |
| Crash loses         | ~in-flight query (nodefs-like)                               | writes since last snapshot                         | n/a             |
| Snapshot/flush cost | only dirty files per sync                                    | whole PGDATA every snapshot (~0.5 s / 45 MiB here) | n/a             |
| Open cost           | decrypt whole store + start                                  | decrypt + gunzip + untar + start                   | n/a             |
| Memory              | full DB + tree in RAM                                        | full DB + tar copy during snapshot                 | n/a             |
| API risk            | **High** (explicitly unstable, known bridge bugs)            | **Low** (public documented API)                    | n/a             |
| Extra work          | 400–600 LOC FS semantics + crash atomicity + fault injection | ~250 LOC (this prototype)                          | n/a             |
| Reference           | PGlite OPFS-AHP VFS (browser)                                | `@decryption/vault`                                | —               |

**Recommendation:** ship (b) now. Keep (a) as a later performance/durability optimisation once
PGlite publishes a stable custom-VFS API; the snapshot format (`pglite-snapshot.bin`) can be migrated
to an encrypted store by opening the last snapshot and re-writing the files.

---

## 3. Prototype API and on-disk format

Files in this directory:

| File                  | Responsibility                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `snapshot-file.ts`    | `EncryptedSnapshotFile`: one-file encrypted format, vault envelope, atomic write, error codes, stale-temp cleanup. |
| `encrypted-pglite.ts` | `EncryptedPGlite`: in-memory PGlite + open/snapshot/close lifecycle and timing stats.                              |
| `index.ts`            | Public exports.                                                                                                    |

```ts
const db = await EncryptedPGlite.open({
  dataDir: '/…/RytenBenchDB',      // directory that holds the encrypted snapshot
  masterKey,                       // 32-byte vault master key (caller owns/wipes it)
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

On-disk format (version 1) — exactly one file, no block layer:

```
<dataDir>/pglite-snapshot.bin
  line 1: "RYTENBENCH-PGLITE-SNAPSHOT/1 gzip"          (plaintext, no user data)
  newline
  line 2: "v1.<base64url nonce>.<base64url ciphertext||GCM tag>"
          → vault/envelope.ts sealPayload()
```

- **Plaintext payload** = the `File`/`Blob` returned by `PGlite.dumpDataDir('gzip')`: a gzipped tar
  of the whole PGDATA directory (all database files, WAL, catalogs).
- **Cipher**: AES-256-GCM, 96-bit random nonce, 128-bit tag. Key = HKDF-SHA256(vault master key,
  info `rytenbench/vault/v1/envelope`) — the vault's purpose-separated envelope key.
- **AAD**: the constant `rytenbench/vault/pglite-snapshot/v1`. This binds the envelope to "PGlite
  snapshot v1": a sync payload or profile-container chunk can never be replayed as a database
  snapshot (and vice versa). Changing it would invalidate every snapshot, so it is versioned
  independently from the vault envelope version.
- **Atomicity**: `writeFileAtomic` (existing vault helper): create `pglite-snapshot.bin.tmp-<pid>-<hex>`
  with mode `0600` → write → `fsync` → `rename` over the target → best-effort directory `fsync`.
  A crash leaves either the previous complete snapshot or the new complete one; a leftover temp
  sibling is deleted by the next `open()` (`removeStaleTemps`).
- **Failure codes** (`VaultError.code`): `not-initialized` (no snapshot), `container-corrupt`
  (bad/foreign header, payload not loadable), `decryption-failed` (wrong key or tampered
  ciphertext), `invalid-argument` (missing/wrong-length key), `io-error` (disk).
- **Wrong/missing key behaviour**: decryption happens before any PGlite instance or file write is
  created; the profile directory is byte-for-byte unchanged on failure.

### Crash-loss semantics

| Event                                              | Data on disk                                                  | After reopen                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| write, then `snapshot()` OK                        | all committed writes in the snapshot                          | everything present                                                                                                     |
| write, then process crash **before** next snapshot | last successful snapshot only                                 | writes after that snapshot are lost (proved in the test: a post-snapshot row is gone, the pre-snapshot row is present) |
| crash during `snapshot()`                          | previous snapshot (temp file ignored); temp cleaned next open | as of previous snapshot                                                                                                |
| wrong key / tampered file                          | unchanged ciphertext                                          | explicit `VaultError`, nothing created/modified                                                                        |

The test proves the crash case with a real second Node process that opens the database, snapshots,
inserts another row, and calls `process.exit(0)` without `close()`.

---

## 4. Measured numbers (this machine, Windows, Node 22.21)

Dataset: real drizzle migrations + `poc_confidential_documents` with 6 × 512 KiB random-base64
bodies (~4.2 MB of incompressible text). PGDATA after seed: **45.0 MiB** uncompressed tar.

| Operation                                                 | Result                                             |
| --------------------------------------------------------- | -------------------------------------------------- |
| Fresh open (empty, no snapshot)                           | 1050–1089 ms                                       |
| Drizzle migrations                                        | ~155 ms                                            |
| Seed 6 docs                                               | ~70 ms                                             |
| Snapshot (`dumpDataDir('gzip')` → encrypt → atomic write) | **494 ms** (dump 454 ms, write 38 ms)              |
| Snapshot payload (gzip)                                   | 7.9 MiB                                            |
| Snapshot file on disk (snapshot #1)                       | 10.5 MiB (+33% base64url envelope)                 |
| Snapshot file after a reopen-close cycle                  | 14.8 MiB (restored cluster compresses differently) |
| Close (incl. final snapshot)                              | ~505 ms                                            |
| Reopen from snapshot (decrypt → loadDataDir → recovery)   | **464 ms**                                         |
| Wrong-key rejection                                       | ~46–54 ms (no PGlite started, no writes)           |
| Crash child (open + insert + snapshot + exit w/o close)   | 1570 ms wall                                       |
| Test file total                                           | ~7.6 s (incl. four PGlite instances + migration)   |

Fixed-cluster observation: a **fresh** PGlite cluster already dumps to **38.5 MiB** raw / **4.3 MiB**
gzip; after WAL rotation the raw tarball grows (54.5 MiB) while gzip barely changes. So snapshot
_time_ has a ~40–55 MiB baseline (≈450–550 ms), and snapshot _size_ tracks actual data size. For a
database with ~60 MB of user payload, expect roughly: tar ~80–110 MiB, gzip ~15–25 MiB, snapshot
~0.8–1.3 s, reopen ~0.8–1.2 s, peak RSS during snapshot ~250–350 MiB. These are extrapolations from
the fixed baseline, not measured for a 60 MB payload.

Why the numbers are what they are: `dumpDataDir` reads every file into memory and builds the tar
**synchronously** in one JS turn (~50 ms for 45 MiB), then gzip runs (~400 ms, CPU bound, async
streams), then encryption+write is ~38 ms. The synchronous tar walk blocks the Electron main thread
for that ~50 ms per 45 MiB, which matters for UI smoothness (see §6).

---

## 5. Integration plan (report only — no app changes made)

### 5.1 Where it plugs in

- `src/main/database/loading.ts` — `Database` becomes a wrapper that can hold
  `EncryptedPGlite` in addition to a legacy nodefs `PGlite`:
  - `connect()` chooses encrypted vs legacy by inspecting `<userData>/RytenBenchDB`:
    `pglite-snapshot.bin` → encrypted; `PG_VERSION` → legacy (migrate); empty → fresh encrypted.
  - `getDatabase(): PGlite` keeps returning the inner client, so all query/migration code is
    unchanged.
  - `close()` must call `EncryptedPGlite.close()` (final snapshot) instead of `PGlite.close()`;
    add `flushSnapshot()` for the lock path; add `isEncrypted` for diagnostics.
  - The key must be injected. `createDatabase()` currently takes nothing; add a key argument
    (or a getter) supplied by the vault runtime. Do **not** put the key in a module-level variable
    that outlives the vault.
- `src/main/database/instance.ts` — unchanged (it stores the `Database` wrapper).
- `getMigrationsFolder()` / `runMigrations()` — unchanged: migrations run on the decrypted
  in-memory client and are followed by `await flushSnapshot()` during startup so migration state
  is durable before the splash page reports ready.
- `src/main/windows/startup.ts` (line ~237) — the corrupt-cluster recovery that renames
  `getDatabaseDir()` must treat an encrypted snapshot directory as the profile: move the whole
  directory aside (already what it does), and do not let the "no PG_VERSION → recreate empty DB"
  path shadow an existing encrypted snapshot.
- `src/main/profiles/manager.ts` — **no change needed** if the encrypted snapshot keeps the same
  directory name `<userData>/RytenBenchDB` (`PROFILE_ITEMS` already swaps that directory). Account
  switch/quit flows keep working because they only need the wrapper closed (final snapshot) and the
  directory swapped.

### 5.2 Lock / unlock with tasks running

- With this design the data directory is ciphertext **from the moment the database is first
  written**, so the screen lock no longer has an at-rest phase for the DB: no `database.close()`,
  no drain wait, no `sealProfileForLock()` on the DB. In-flight turns and scheduled jobs keep
  reading/writing the in-memory database.
- On lock: `await database.flushSnapshot()` (worst case ~1 s for 60 MB) so "locked" also means "all
  writes so far are on encrypted disk". The lock screen can be shown first and the flush run in the
  background; if it fails the previous snapshot is still safe.
- Key lifetime:
  - Derive a dedicated database key once per unlock, e.g.
    `HKDF-SHA256(masterKey, info='rytenbench/vault/v1/pglite-snapshot')`, and give that to the
    encrypted layer. `sealPayload` currently re-derives its envelope key per call; a dedicated
    derivation is an optimisation, not a requirement.
  - The DB key must stay in memory for the process lifetime (snapshots continue while locked and
    after unlock without a second DERIVED key delay). The vault **master key** can still be dropped
    by `VaultService.lock()` as today; sync payloads then pause (`vault-locked`) exactly as now,
    while DB-backed work continues.
  - On quit `EncryptedPGlite.close()` + wipe the DB key buffer.
- Existing `ProfileVaultController` (`profile-vault.ts`) should stop including the database in
  `sealForLock`/`sealForQuit`; it currently exists only for the DB directory. Options:
  (i) retire the DB part and keep `vault-profile.bin` for the upgrade path only;
  (ii) repurpose it to seal the remaining plaintext account data once that data shares one
  directory (`plugin-state/`, `file-history/`). Today those still live at the `userData` root, so
  retiring the DB part means **plugin settings and file history stay plaintext at rest while
  locked** — a scope regression that must be decided explicitly.
- `src/main/lock/service.ts` / `lock/deferred-seal.ts`: the deferred coordinator becomes
  unnecessary for the DB (there is nothing to defer); it can be removed from the DB path or kept
  only for future profile-item sealing. `lockVaultForScreen()` still drops the master key.

### 5.3 `plugin-state` and other plaintext stores

`userData/plugin-state/<id>.json` (`src/main/lattice/sync.ts`, plugin templates) and
`userData/file-history` are **not** in the database. They stay plaintext after this change unless
they are later moved into the DB (recommended long-term: plugin settings could be rows) or sealed
by the repurposed profile container. This is a real gap in "locking encrypts local data
immediately" and should be part of the decision, not silently dropped.

### 5.4 First upgrade from the existing nodefs layout

The migration must be crash-safe and preserve the old sealed state:

1. Startup begins as today (vault gate → `openProfileAfterUnlock()` if `vault-profile.bin` exists,
   which extracts plaintext to `<userData>/RytenBenchDB`).
2. After unlock and before any query, detect legacy layout: directory contains `PG_VERSION` and no
   `pglite-snapshot.bin`.
3. Open that directory with the **current** nodefs `PGlite`, run migrations, then
   `dumpDataDir('gzip')`.
4. Encrypt it into a **sibling staging directory** (`RytenBenchDB.enc-migrating-<pid>`), then
   verify by opening `EncryptedPGlite` from the staging dir and running a cheap query
   (`select count(*) from drizzle.__drizzle_migrations`).
5. Close the nodefs instance; atomically rename `<userData>/RytenBenchDB` to
   `RytenBenchDB.plaintext-<pid>`; rename the staging dir to `<userData>/RytenBenchDB`; write a
   `<dir>/.encrypted-profile.json` marker (version, key-binding id, migratedFrom) before deleting
   the leftover plaintext directory.
6. If anything fails: delete staging, keep the legacy directory authoritative, retry next launch.
   If only the marker+encrypted dir exist, open encrypted. If both dirs exist, the marker decides
   (mirror the existing `ProfileVaultController` crash rules).
7. Only after the migration marker exists may `sealForLock` stop sealing the DB. Until then keep
   the old behavior.
8. Old app versions cannot read the encrypted store. They will find no `PG_VERSION` and create an
   empty database — data still exists in `pglite-snapshot.bin` but the old build cannot decrypt it.
   Downgrade is not supported; document it (and consider a version sentinel the old build ignores).

### 5.5 Key rotation

The vault core has no master-key rotation today (slots wrap one master key; passphrase changes are
not implemented as re-wrapping). When rotation is added:

- The database key is derived from the master key, so rotation = re-encrypt the snapshot:
  `db.snapshot()` with the new key into a new file → `fsync` → rename, keeping the old file until
  the new one authenticates (`openPayload` with the new key), then delete the old. Whole-file
  encryption makes this a single atomic rewrite (seconds at 60 MB), not a block-by-block migration.
- If snapshot cadence is short, rotation can simply wait for the next snapshot: hold both keys
  until one snapshot with the new key succeeded.
- Do not rotate while a snapshot is in flight; the `snapshot()` promise chain already serialises.

### 5.6 Snapshot policy (durability vs cost)

- Flush points: after startup/migrations, after each committed write batch from the change
  recorder/sync appliers, on lock, on quit, and on a debounce (e.g. 5–30 s) when writes happened.
- A fixed ~500 ms snapshot for small DBs means "snapshot after every transaction" is too
  expensive; prefer a debounce plus explicit flush on lock/quit. Crash window = debounce interval
  (product decision; notes data can tolerate a few seconds, not minutes).
- Because the tar walk blocks the main thread, run snapshots when the app is idle (e.g. schedule
  after the renderer has been quiet, or when the window is hidden). A worker thread cannot be used
  without moving the whole PGlite instance to a worker (out of scope).

---

## 6. Follow-ups / known limits

1. **+33% size and extra base64 CPU.** `vault/envelope.ts` only produces string envelopes. Adding a
   binary envelope (`sealPayloadBytes`/`openPayloadBytes`) to the vault core would shrink the file
   from 10.5 MiB to 7.9 MiB at the measured size and remove the base64 pass; it does not change the
   format's security. Requires touching the vault core — deliberately not done in this prototype.
2. **Memory spikes.** `dumpDataDir` materialises the uncompressed tar (≈ PGDATA size) plus gzip
   output plus base64 string. For large databases this is the main scaling concern; a streaming
   tar→gzip→AEAD pipeline would cut it to chunks, but that means reimplementing `dumpTar`
   (undocumented Emscripten FS access), so it is a later optimisation.
3. **No secure erase.** The migration deletes the old plaintext directory with normal `rm`; on
   SSD/copy-on-write filesystems remnants may survive. The vault's existing profile seal has the
   same property; mention it in user-facing security docs.
4. **Plaintext lives in main-process memory** while unlocked (as it must for tasks to run). Locking
   encrypts the disk, not RAM; same model as the current profile seal.
5. **No new dependencies**: prototype reuses `node:crypto`, the vault envelope/atomic-file helpers
   and PGlite's public API. No third-party encrypted-storage library exists that supports PGlite
   (checked: custom-VFS API is unstable; `@decryption/vault` is a snapshot-based vault app, not a
   drop-in storage layer; `sqlcipher`/`better-sqlite3` do not apply).
6. **Integration decisions that need the product owner:** (i) is the encrypted DB required when no
   vault exists (no key source; likely keep nodefs until a vault is created); (ii) do
   `plugin-state`/`file-history` also need at-rest encryption at lock (bigger profile refactor);
   (iii) acceptable crash-loss window (snapshot debounce); (iv) acceptable main-thread pause for
   snapshots.

---

## 7. Step plan for the real integration

1. **Vault core**: add a dedicated snapshot key derivation helper (or accept the existing
   per-call `sealPayload` derivation) and a binary envelope variant if the size overhead is
   rejected. Keep it additive; existing container formats untouched.
2. **Database layer**: extend `Database`/`createDatabase()` with an optional key source and the
   encrypted wrapper; keep the legacy path selectable at startup.
3. **Startup/migration**: implement the legacy→encrypted migration of §5.4 behind a feature flag;
   make corrupt-recovery and `isProfileSealedOnDisk` aware of the new layout.
4. **Lock flow**: add `database.flushSnapshot()` at lock; stop closing/sealing the DB on lock; keep
   the master-key drop; decide the plugin-state/file-history scope explicitly.
5. **Durability wiring**: snapshot after migrations, after committed change batches (debounced),
   on lock, on quit; add a "snapshot failed" health flag surfaced to logs/UI.
6. **Profiles/accounts**: verify account switch (close → swap `RytenBenchDB` → open) works with the
   encrypted wrapper, including the crash journal; add tests.
7. **Tests**: migrate-from-nodefs (including crash at each step), lock-while-turn-running (no DB
   close, turn completes, disk stays ciphertext), wrong/corrupt profile, account switch, downgrade
   guard. `tests/encrypted-pglite-poc.test.mts` is the seed for these.
8. **Then** evaluate approach (a) as a v2 upgrade if snapshot latency/durability becomes a product
   problem and PGlite has published a stable custom-VFS API.

---

## 8. Verification performed

- `pnpm typecheck` (node + web): clean.
- `pnpm test` (full suite, `node scripts/run-all-tests.mjs`): **113/113 test files pass**, including
  `encrypted-pglite-poc.test.mts` (~7.6 s).
- `node --no-warnings tests/encrypted-pglite-poc.test.mts`: passes repeatedly (deterministic;
  temp dirs removed).
- No commit was made; no existing vault/lock/database/edition file was modified.
