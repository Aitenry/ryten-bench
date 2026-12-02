/**
 * Content-addressed chunk store: the byte layer of the backup store.
 *
 * Chunk files live in one shared directory tree (`<rootDir>/chunks/<sha256-prefix>/<sha256>.bin`)
 * so identical plaintext is written once across every backup and dataset. The store knows nothing
 * about encryption: the manager hands it the already-sealed chunk file bytes.
 *
 * Write safety:
 * - a chunk file is written to a temporary sibling, fsynced, then renamed over the content address
 *   (rename is atomic, so a crash never leaves a half-written file at a readable hash path);
 * - when the file already exists the write is skipped; because two files at the same address both
 *   encode the same plaintext (the address is its sha256), the existing file is authoritative;
 * - only the manager's failure cleanup ever deletes a freshly written chunk. Shared chunks are
 *   removed exclusively by `collectGarbage()` based on the set of addresses live manifests
 *   reference.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm, rmdir, stat } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fsyncDirectoryBestEffort } from '../vault/atomic-file.ts'
import { BackupError, describeError } from './errors.ts'
import { CHUNKS_DIR_NAME, CHUNK_HASH_RE, chunkRelativePath } from './format.ts'

/** One chunk file found by the store scan. */
export interface ChunkFileInfo {
  readonly hash: string
  readonly bytes: number
}

export interface ChunkWriteResult {
  /** True when this call created the file; false when an identical chunk was already stored. */
  readonly created: boolean
  readonly bytes: number
}

export interface ChunkGarbageCollection {
  readonly removedChunks: number
  readonly freedBytes: number
}

function chunkPath(rootDir: string, hash: string): string {
  return join(rootDir, CHUNKS_DIR_NAME, ...chunkRelativePath(hash).split('/'))
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

export class ChunkStore {
  /** Store root; chunks live under `<rootDir>/chunks`. */
  readonly rootDir: string

  constructor(rootDir: string) {
    if (typeof rootDir !== 'string' || rootDir.length === 0) {
      throw new BackupError('invalid-argument', 'The backup chunk store requires a root directory')
    }
    this.rootDir = resolve(rootDir)
  }

  /** Absolute path of the content address, validating the hash before it becomes a path segment. */
  pathFor(hash: string): string {
    return chunkPath(this.rootDir, hash)
  }

  /** Whether a chunk file exists; only `ENOENT` means "absent", every other error is an IO failure. */
  async has(hash: string): Promise<boolean> {
    return (await this.statFile(hash)) !== null
  }

  /** On-disk size of a chunk file. Throws `chunk-missing` when the file does not exist. */
  async size(hash: string): Promise<number> {
    const info = await this.statFile(hash)
    if (info === null) throw this.missingChunk(hash)
    return info
  }

  /** Reads chunk file bytes. Throws `chunk-missing` when the file does not exist. */
  async read(hash: string): Promise<Buffer> {
    if (typeof hash !== 'string' || !CHUNK_HASH_RE.test(hash)) {
      throw new BackupError('unsafe-path', 'Invalid backup chunk hash')
    }
    try {
      return await readFile(chunkPath(this.rootDir, hash))
    } catch (error) {
      if (isEnoent(error)) throw this.missingChunk(hash)
      throw new BackupError(
        'io-error',
        `Failed to read backup chunk ${hash}: ${describeError(error)}`
      )
    }
  }

  /**
   * Writes the sealed bytes for a content address unless an identical chunk already exists.
   * `created` lets the manager remember which files it introduced so a failed backup only removes
   * chunks that did not exist before it started.
   */
  async write(hash: string, bytes: Uint8Array): Promise<ChunkWriteResult> {
    if (typeof hash !== 'string' || !CHUNK_HASH_RE.test(hash)) {
      throw new BackupError('unsafe-path', 'Invalid backup chunk hash')
    }
    const target = chunkPath(this.rootDir, hash)
    const existing = await this.statFile(hash)
    if (existing !== null) return { created: false, bytes: existing }
    const temporary = `${target}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
    let handle: FileHandle | null = null
    try {
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      handle = await open(temporary, 'wx', 0o600)
      await handle.writeFile(bytes)
      await handle.sync()
      await handle.close()
      handle = null
      await rename(temporary, target)
      await fsyncDirectoryBestEffort(dirname(target))
      const info = await stat(target)
      return { created: true, bytes: info.size }
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined)
      await rm(temporary, { force: true }).catch(() => undefined)
      throw new BackupError(
        'io-error',
        `Failed to write backup chunk ${hash}: ${describeError(error)}`
      )
    }
  }

  /**
   * Deletes a chunk file. Used only by the manager's create-failure cleanup, where the file was
   * introduced by the failed backup and therefore cannot be referenced by an existing manifest.
   */
  async remove(hash: string): Promise<void> {
    if (typeof hash !== 'string' || !CHUNK_HASH_RE.test(hash)) return
    await rm(chunkPath(this.rootDir, hash), { force: true }).catch(() => undefined)
  }

  /** Lists every readable chunk file. Used by tests and diagnostics, not by the hot path. */
  async list(): Promise<ChunkFileInfo[]> {
    const chunksRoot = join(this.rootDir, CHUNKS_DIR_NAME)
    let prefixes
    try {
      prefixes = await readdir(chunksRoot, { withFileTypes: true })
    } catch (error) {
      if (isEnoent(error)) return []
      throw new BackupError(
        'io-error',
        `Failed to read the backup chunk store: ${describeError(error)}`
      )
    }
    const chunks: ChunkFileInfo[] = []
    for (const prefix of prefixes) {
      if (!prefix.isDirectory()) continue
      const prefixRoot = join(chunksRoot, prefix.name)
      let files
      try {
        files = await readdir(prefixRoot, { withFileTypes: true })
      } catch (error) {
        throw new BackupError(
          'io-error',
          `Failed to read backup chunk directory ${prefixRoot}: ${describeError(error)}`
        )
      }
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.bin')) continue
        const hash = file.name.slice(0, -'.bin'.length)
        if (!CHUNK_HASH_RE.test(hash) || hash.slice(0, 2) !== prefix.name) continue
        const info = await stat(join(prefixRoot, file.name))
        chunks.push({ hash, bytes: info.size })
      }
    }
    chunks.sort((left, right) => (left.hash < right.hash ? -1 : left.hash > right.hash ? 1 : 0))
    return chunks
  }

  /**
   * Removes every file under the chunk tree that is not in `referenced`, plus stale temporary and
   * malformed files. Returns how many chunk files were removed and how many bytes were freed.
   */
  async collectGarbage(referenced: ReadonlySet<string>): Promise<ChunkGarbageCollection> {
    const chunksRoot = join(this.rootDir, CHUNKS_DIR_NAME)
    let prefixes
    try {
      prefixes = await readdir(chunksRoot, { withFileTypes: true })
    } catch (error) {
      if (isEnoent(error)) return { removedChunks: 0, freedBytes: 0 }
      throw new BackupError(
        'io-error',
        `Failed to read the backup chunk store: ${describeError(error)}`
      )
    }
    let removedChunks = 0
    let freedBytes = 0
    for (const prefix of prefixes) {
      const prefixRoot = join(chunksRoot, prefix.name)
      if (!prefix.isDirectory()) {
        // A stray file at the chunk-tree root is unreferenced garbage by construction.
        try {
          const info = await stat(prefixRoot)
          await rm(prefixRoot, { force: true })
          freedBytes += info.size
        } catch {
          // A concurrent removal is fine; leave anything else so a real IO error is not hidden.
        }
        continue
      }
      let files
      try {
        files = await readdir(prefixRoot, { withFileTypes: true })
      } catch (error) {
        throw new BackupError(
          'io-error',
          `Failed to read backup chunk directory ${prefixRoot}: ${describeError(error)}`
        )
      }
      for (const file of files) {
        if (!file.isFile()) continue
        const fullPath = join(prefixRoot, file.name)
        const hash = file.name.endsWith('.bin') ? file.name.slice(0, -'.bin'.length) : null
        const isLiveChunk =
          hash !== null &&
          CHUNK_HASH_RE.test(hash) &&
          hash.slice(0, 2) === prefix.name &&
          referenced.has(hash)
        if (isLiveChunk) continue
        try {
          const info = await stat(fullPath)
          await rm(fullPath, { force: true })
          freedBytes += info.size
          if (hash !== null) removedChunks += 1
        } catch (error) {
          if (!isEnoent(error)) {
            throw new BackupError(
              'io-error',
              `Failed to remove backup chunk ${fullPath}: ${describeError(error)}`
            )
          }
        }
      }
      // Remove now-empty prefix directories; a failure only leaves an empty directory behind.
      await rmdir(prefixRoot).catch(() => undefined)
    }
    return { removedChunks, freedBytes }
  }

  private async statFile(hash: string): Promise<number | null> {
    if (typeof hash !== 'string' || !CHUNK_HASH_RE.test(hash)) {
      throw new BackupError('unsafe-path', 'Invalid backup chunk hash')
    }
    try {
      const info = await stat(chunkPath(this.rootDir, hash))
      if (!info.isFile()) throw this.missingChunk(hash)
      return info.size
    } catch (error) {
      if (isEnoent(error)) return null
      if (error instanceof BackupError) throw error
      throw new BackupError(
        'io-error',
        `Failed to inspect backup chunk ${hash}: ${describeError(error)}`
      )
    }
  }

  private missingChunk(hash: string): BackupError {
    return new BackupError('chunk-missing', `Backup chunk ${hash} is missing from the backup store`)
  }
}
