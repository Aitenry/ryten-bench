/**
 * Encrypted PGlite snapshot file.
 *
 * One PGlite database is persisted as **one file** that contains a gzipped `PGDATA` tarball
 * (`PGlite.dumpDataDir('gzip')`) inside a vault payload envelope (`vault/envelope.ts`, AES-256-GCM
 * with associated data). This is the on-disk format used by `encrypted-pglite.ts`; it is
 * deliberately self-contained so the rest of the app never needs to touch ciphertext.
 *
 * ## File layout
 *
 * ```
 * <file> = SNAPSHOT_HEADER '\n' <binary payload envelope>
 * SNAPSHOT_HEADER      = 'RYTENBENCH-PGLITE-SNAPSHOT/1 gzip'   (UTF-8, no NUL bytes)
 * binary payload envelope = 0x01 || 12-byte nonce || ciphertext || 16-byte GCM tag
 *                           → vault/envelope.ts sealPayloadBytes()
 * ```
 *
 * - The header is plaintext and holds no user data: it only names the format version and the
 *   compression of the payload. It is checked before decryption so a foreign file fails with a
 *   clear `container-corrupt` error instead of an AEAD failure.
 * - The payload is the gzipped tarball **byte for byte**, sealed with the vault master key and the
 *   fixed associated data `SNAPSHOT_AAD`. The AAD binds the envelope to "PGlite snapshot v1", so a
 *   sync-payload envelope can never be replayed as a database snapshot (and vice versa).
 * - The key is derived inside `sealPayloadBytes`/`openPayloadBytes` with HKDF-SHA256 and a
 *   purpose-specific `info`, exactly like every other vault payload. The binary encoding avoids the
 *   base64 pass of the string envelope, which would add 33% to a multi-MB database image.
 * - The caller can wipe its key buffer after `open()`: this object keeps its own copy and wipes it
 *   on `dispose()`.
 *
 * ## Atomicity
 *
 * Writes go through the vault's `writeFileAtomic` helper: temporary sibling -> fsync the file ->
 * rename over the target -> best-effort directory fsync. On a crash the target is therefore always
 * either the previous complete snapshot or the new complete snapshot; a leftover `*.tmp-*` sibling
 * is removed on the next open. A snapshot is written whole (no blocks), so there is no cross-block
 * tearing to reason about.
 *
 * ## What a snapshot leaks
 *
 * File size (approximately the compressed database size) and the number of writes; no titles, no
 * table names, no SQL, no page content. Names of PGDATA files are inside the encrypted tarball.
 */
import { readFile, readdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { writeFileAtomic } from '../atomic-file.ts'
import { MASTER_KEY_BYTES } from '../encoding.ts'
import { openPayloadBytes, sealPayloadBytes } from '../envelope.ts'
import { VaultError, describeError } from '../errors.ts'

/** Default file name of the encrypted snapshot inside the encrypted data directory. */
export const ENCRYPTED_SNAPSHOT_FILE = 'pglite-snapshot.bin'

/** Plaintext format header; version 1 means gzip-compressed pgdata tarball in a vault envelope. */
export const SNAPSHOT_HEADER = 'RYTENBENCH-PGLITE-SNAPSHOT/1 gzip'

/** UTF-8 bytes of the header line (including the trailing newline) that precedes the envelope. */
const SNAPSHOT_HEADER_BYTES = Buffer.from(`${SNAPSHOT_HEADER}\n`, 'utf8')

/**
 * Associated data of the snapshot envelope. Stable for format version 1: changing it would make
 * every existing snapshot unreadable, which is why it must not silently track other constants.
 */
export const SNAPSHOT_AAD = 'rytenbench/vault/pglite-snapshot/v1'

/** A snapshot file is never empty in practice; reject absurdly small envelopes early. */
const MIN_PAYLOAD_BYTES = 16

export interface EncryptedSnapshotFileOptions {
  /** Absolute path of the encrypted snapshot file. */
  readonly filePath: string
  /** 32-byte vault master key. The caller owns and wipes it; this module keeps its own copy. */
  readonly masterKey: Buffer
}

export interface SnapshotWriteResult {
  /** Bytes written to disk (plaintext header + binary envelope). */
  readonly fileBytes: number
  /** Plaintext bytes that were encrypted (the gzipped tarball). */
  readonly payloadBytes: number
}

/** Minimal snapshot file API: `read`/`write` of the whole encrypted payload plus temp cleanup. */
export class EncryptedSnapshotFile {
  readonly filePath: string
  /** Private copy of the key so the caller may wipe the buffer it passed in. */
  readonly masterKey: Buffer

  constructor(options: EncryptedSnapshotFileOptions) {
    if (!options || typeof options !== 'object') {
      throw new VaultError('invalid-argument', 'EncryptedSnapshotFile requires an options object')
    }
    if (typeof options.filePath !== 'string' || options.filePath.length === 0) {
      throw new VaultError('invalid-argument', 'EncryptedSnapshotFile requires a file path')
    }
    assertMasterKey(options.masterKey)
    this.filePath = options.filePath
    this.masterKey = Buffer.from(options.masterKey)
  }

  /** Wipes this object's copy of the key. Idempotent; the instance must not be used afterwards. */
  dispose(): void {
    this.masterKey.fill(0)
  }

  /** True when a snapshot file exists (does not authenticate it; `read` does). */
  async exists(): Promise<boolean> {
    try {
      const info = await stat(this.filePath)
      return info.isFile() && info.size > 0
    } catch {
      return false
    }
  }

  /**
   * Reads and authenticates the snapshot, returning the decrypted gzipped tarball.
   *
   * Failure modes are explicit and distinguishable by `VaultError.code`:
   * - `not-initialized` — no snapshot file on disk (first open of a fresh profile);
   * - `container-corrupt` — not a version-1 snapshot file, or an empty/truncated body;
   * - `decryption-failed` — authentication failed: wrong master key or tampered ciphertext.
   */
  async read(): Promise<Buffer> {
    let raw: Buffer
    try {
      raw = await readFile(this.filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new VaultError(
          'not-initialized',
          `No encrypted PGlite snapshot exists at ${this.filePath}`
        )
      }
      throw new VaultError(
        'io-error',
        `Cannot read the encrypted PGlite snapshot: ${describeError(error)}`
      )
    }
    if (raw.length < SNAPSHOT_HEADER_BYTES.length + 1 + 12 + 16) {
      throw new VaultError('container-corrupt', 'The PGlite snapshot is truncated')
    }
    if (!raw.subarray(0, SNAPSHOT_HEADER_BYTES.length).equals(SNAPSHOT_HEADER_BYTES)) {
      const header = raw.subarray(0, Math.min(raw.length, 80)).toString('utf8').split('\n')[0]
      throw new VaultError(
        'container-corrupt',
        `Unsupported PGlite snapshot format "${header.slice(0, 80)}"`
      )
    }
    const envelope = raw.subarray(SNAPSHOT_HEADER_BYTES.length)
    if (envelope.length === 0) {
      throw new VaultError('container-corrupt', 'The PGlite snapshot has an empty payload')
    }
    let payload: Buffer
    try {
      payload = openPayloadBytes(this.masterKey, envelope, SNAPSHOT_AAD)
    } catch (error) {
      // A structurally invalid binary envelope means the file itself is corrupt, not that the key
      // was wrong; keep the two failure modes distinguishable like the string envelope API does.
      if (error instanceof VaultError && error.code === 'invalid-envelope') {
        throw new VaultError(
          'container-corrupt',
          `The PGlite snapshot envelope is malformed: ${error.message}`
        )
      }
      throw error
    }
    if (payload.length < MIN_PAYLOAD_BYTES) {
      throw new VaultError('container-corrupt', 'The decrypted PGlite snapshot is too small')
    }
    return payload
  }

  /**
   * Encrypts and atomically replaces the snapshot file.
   *
   * The order is: build the envelope in memory, then `writeFileAtomic`. A crash before the rename
   * leaves the previous snapshot untouched; the temporary sibling is not a valid snapshot and is
   * cleaned up by `removeStaleTemps`.
   */
  async write(payload: Uint8Array): Promise<SnapshotWriteResult> {
    if (!(payload instanceof Uint8Array) || payload.length < MIN_PAYLOAD_BYTES) {
      throw new VaultError(
        'invalid-argument',
        'Refusing to write an empty or non-byte PGlite snapshot payload'
      )
    }
    const envelope = sealPayloadBytes(this.masterKey, payload, SNAPSHOT_AAD)
    const body = Buffer.concat([SNAPSHOT_HEADER_BYTES, envelope])
    await writeFileAtomic(this.filePath, body, 0o600)
    return { fileBytes: body.length, payloadBytes: payload.length }
  }

  /**
   * Removes temporary siblings left by a crash during a previous atomic write.
   *
   * Only files that start with this snapshot's file name and contain the `writeFileAtomic` marker
   * are touched, so a neighboring file of the app is never deleted. Returns how many were removed.
   */
  async removeStaleTemps(): Promise<number> {
    const directory = dirname(this.filePath)
    const prefix = `${basename(this.filePath)}.tmp-`
    let entries: string[]
    try {
      entries = await readdir(directory)
    } catch {
      return 0
    }
    let removed = 0
    for (const entry of entries) {
      if (!entry.startsWith(prefix)) continue
      try {
        await rm(join(directory, entry), { force: true })
        removed += 1
      } catch {
        // A stale temp file is a cleanliness issue, not a data-safety issue; retry next open.
      }
    }
    return removed
  }
}

/** Validates a vault master key without copying it. */
export function assertMasterKey(masterKey: unknown): asserts masterKey is Buffer {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== MASTER_KEY_BYTES) {
    throw new VaultError(
      'invalid-argument',
      `The vault master key must be a ${MASTER_KEY_BYTES}-byte Buffer`
    )
  }
}
