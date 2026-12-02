/**
 * Profile container (`vault-data.bin`): one authenticated file holding a whole directory tree.
 *
 * Format version 1
 * ================
 *
 * ```
 * header (64 bytes)   magic "RYTV", version, random 32-byte salt, chunk size,
 *                     total plaintext size, manifest entry count
 * chunk stream        one AES-256-GCM ciphertext per plaintext chunk (ciphertext || 16-byte tag),
 *                     in manifest order; nonce = big-endian chunk counter
 * encrypted index     AES-256-GCM over a compact JSON manifest (paths, types, sizes, chunk ranges)
 * footer (48 bytes)   magic "RYTF", version, chunk count, index offset/length, total size
 * ```
 *
 * Why it looks like this:
 * - the chunk key and the index key are derived from the vault master key with HKDF-SHA256 and the
 *   per-container random salt, so two seals of the same directory never reuse a key/nonce pair;
 * - the index is keyed and authenticated, the chunk AAD binds each chunk to its index position,
 *   path and plaintext length, and the index is bound to the footer counts — reordering,
 *   truncating or swapping chunks fails authentication instead of producing wrong plaintext;
 * - sealing is atomic: data is streamed into `<container>.sealing`, fsynced, then renamed over the
 *   previous container. A failure removes the partial file and leaves the old container usable;
 * - files are read and written in bounded `chunkSize` pieces, so a 500 MB database never has to fit
 *   in memory;
 * - the manifest is sorted by path and contains no timestamps, so sealing the same tree produces
 *   the same manifest (the container bytes differ only by the random salt/nonces);
 * - opening extracts into a sibling staging directory and only renames it into place after every
 *   chunk and the index have authenticated, so a corrupt container never leaves partial plaintext
 *   in the target directory.
 *
 * Plaintext chunk sizes are not stored per chunk: they are derived from the authenticated manifest
 * (`min(chunkSize, remaining)`) and the total chunk count is checked against the footer.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rename, rm, rmdir } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fsyncDirectoryBestEffort, isPathInside } from './atomic-file.ts'
import { MASTER_KEY_BYTES } from './encoding.ts'
import { VaultError, describeError, isVaultError } from './errors.ts'

export const PROFILE_CONTAINER_VERSION = 1
/** Default name of the sealed profile container when the caller does not choose one. */
export const PROFILE_CONTAINER_FILE = 'vault-data.bin'
/** Suffix of the in-progress container; a crash can leave it behind, a reader must ignore it. */
export const SEALING_SUFFIX = '.sealing'
/** Default plaintext chunk size (256 KiB) — bounded memory for streamed files. */
export const DEFAULT_CHUNK_SIZE = 256 * 1024
export const MIN_CHUNK_SIZE = 4 * 1024
export const MAX_CHUNK_SIZE = 8 * 1024 * 1024

const HEADER_MAGIC = 'RYTV'
const FOOTER_MAGIC = 'RYTF'
const HEADER_SIZE = 64
const FOOTER_SIZE = 48
const SALT_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const MAX_ENTRIES = 1_000_000
const MAX_INDEX_BYTES = 64 * 1024 * 1024
const MAX_PATH_LENGTH = 4096
const CHUNK_KEY_INFO = 'rytenbench/vault/v1/container/chunks'
const INDEX_KEY_INFO = 'rytenbench/vault/v1/container/index'
const CHUNK_AAD_PREFIX = 'rytenbench/vault/v1/container/chunk'
const INDEX_AAD_PREFIX = 'rytenbench/vault/v1/container/index'
/** O_NOFOLLOW where the platform supports it (POSIX); add nothing on Windows, where it is absent. */
const SOURCE_READ_FLAGS =
  constants.O_RDONLY | (Number.isInteger(constants.O_NOFOLLOW) ? constants.O_NOFOLLOW : 0)

/** One validated manifest entry. Directories carry zero size/chunk fields. */
export interface ProfileEntry {
  readonly path: string
  readonly type: 'file' | 'dir'
  readonly size: number
  readonly chunkStart: number
  readonly chunkCount: number
}

/** The public, content-free view of what a container holds (no bytes, no timestamps). */
export interface ProfileManifestEntry {
  readonly path: string
  readonly type: 'file' | 'dir'
  readonly size: number
}

export interface SealProgress {
  readonly phase: 'data' | 'index' | 'commit'
  readonly chunksWritten: number
  readonly bytesWritten: number
  readonly entriesWritten: number
}

export interface SealContainerOptions {
  /** Destination file; defaults to `vault-data.bin` next to the sealed directory. */
  containerPath?: string
  /** Plaintext bytes per chunk; defaults to `DEFAULT_CHUNK_SIZE`. */
  chunkSize?: number
  /**
   * Progress callback. It also acts as the failure-injection seam for tests: throwing from it
   * aborts the seal exactly like a crash/IO failure would (the old container stays intact).
   */
  onProgress?: (progress: SealProgress) => void
}

export interface SealContainerResult {
  containerPath: string
  bytes: number
  chunkSize: number
  files: number
  chunks: number
  totalBytes: number
  manifest: ProfileManifestEntry[]
}

export interface OpenContainerResult {
  targetDir: string
  files: number
  chunks: number
  totalBytes: number
  manifest: ProfileManifestEntry[]
}

/** Authenticated, content-free summary of a container read back by `verifyProfile`. */
export interface VerifyContainerResult {
  containerPath: string
  files: number
  chunks: number
  totalBytes: number
  manifest: ProfileManifestEntry[]
}

interface SourceEntry {
  path: string
  type: 'file' | 'dir'
  absolutePath: string
  size: number
}

interface SealKeys {
  chunkKey: Buffer
  indexKey: Buffer
}

interface HeaderFields {
  salt: Buffer
  chunkSize: number
  totalSize: number
  entryCount: number
}

interface FooterFields {
  chunkCount: number
  indexOffset: number
  indexLength: number
  totalSize: number
}

function corrupt(reason: string): never {
  throw new VaultError('container-corrupt', `Invalid profile container: ${reason}`)
}

function unsafe(context: string, reason: string): never {
  throw new VaultError('unsafe-path', `Unsafe ${context}: ${reason}`)
}

function assertMasterKey(masterKey: Buffer): void {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== MASTER_KEY_BYTES) {
    throw new VaultError('invalid-argument', `Master key must be ${MASTER_KEY_BYTES} bytes`)
  }
}

function assertChunkSize(chunkSize: number): void {
  if (!Number.isInteger(chunkSize) || chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) {
    throw new VaultError(
      'invalid-argument',
      `Chunk size must be an integer between ${MIN_CHUNK_SIZE} and ${MAX_CHUNK_SIZE} bytes`
    )
  }
}

/**
 * Validates and normalises a stored relative path. Rejects absolute paths (POSIX, Windows drive or
 * UNC), `.`/`..` segments, empty segments, NUL bytes and backslashes. Backslashes are rejected
 * rather than converted so a container cannot mean different things on Windows and POSIX.
 */
export function normalizeProfilePath(raw: unknown, context = 'profile path'): string {
  if (typeof raw !== 'string' || raw.length === 0)
    unsafe(context, 'path must be a non-empty string')
  if (raw.length > MAX_PATH_LENGTH)
    unsafe(context, `path is longer than ${MAX_PATH_LENGTH} characters`)
  if (raw.includes('\u0000')) unsafe(context, 'path contains a NUL byte')
  if (raw.includes('\\')) unsafe(context, 'path contains a backslash')
  if (raw.startsWith('/')) unsafe(context, 'path is absolute')
  if (/^[A-Za-z]:/.test(raw)) unsafe(context, 'path has a drive prefix')
  const segments = raw.split('/')
  for (const segment of segments) {
    if (segment === '') unsafe(context, 'path contains an empty segment')
    if (segment === '.' || segment === '..') unsafe(context, `path contains a "${segment}" segment`)
  }
  return segments.join('/')
}

/** Canonical comparison key for duplicate/collision detection (case-folded, NFC). */
function collisionKey(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

/**
 * Validates a manifest (as parsed from a container or supplied by a test) and returns a normalised
 * copy. Rejects unsafe paths (`unsafe-path`), duplicate/case-colliding paths and paths that use a
 * file as a parent directory (`duplicate-path`), and structurally impossible entries or chunk
 * ranges (`container-corrupt`). Entries must be strictly sorted by path so manifests are
 * reproducible.
 */
export function validateProfileEntries(entries: unknown, chunkSize: number): ProfileEntry[] {
  assertChunkSize(chunkSize)
  if (!Array.isArray(entries)) corrupt('manifest entries must be an array')
  if (entries.length > MAX_ENTRIES) corrupt(`manifest has more than ${MAX_ENTRIES} entries`)
  const validated: ProfileEntry[] = []
  const byCollisionKey = new Map<string, ProfileEntry>()
  let nextChunkStart = 0
  let previousPath: string | null = null
  for (let index = 0; index < entries.length; index += 1) {
    const record: unknown = entries[index]
    if (typeof record !== 'object' || record === null || Array.isArray(record)) {
      corrupt(`manifest entry ${index} must be an object`)
    }
    const fields = record as Record<string, unknown>
    for (const key of Object.keys(fields)) {
      if (!['path', 'type', 'size', 'chunkStart', 'chunkCount'].includes(key)) {
        corrupt(`manifest entry ${index} has unknown field "${key}"`)
      }
    }
    const path = normalizeProfilePath(fields['path'], `container path at index ${index}`)
    const type = fields['type']
    if (type !== 'file' && type !== 'dir') corrupt(`manifest entry ${index} has an invalid type`)
    const size = fields['size']
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      corrupt(`manifest entry ${index} has an invalid size`)
    }
    const chunkStart = fields['chunkStart']
    if (typeof chunkStart !== 'number' || !Number.isSafeInteger(chunkStart) || chunkStart < 0) {
      corrupt(`manifest entry ${index} has an invalid chunk start`)
    }
    const chunkCount = fields['chunkCount']
    if (typeof chunkCount !== 'number' || !Number.isSafeInteger(chunkCount) || chunkCount < 0) {
      corrupt(`manifest entry ${index} has an invalid chunk count`)
    }
    if (type === 'dir') {
      if (size !== 0 || chunkStart !== 0 || chunkCount !== 0) {
        corrupt(`directory manifest entry ${index} must not have size or chunks`)
      }
    } else {
      const expectedChunks = Math.ceil(size / chunkSize)
      if (chunkCount !== expectedChunks) {
        corrupt(`manifest entry ${index} chunk count does not match its size`)
      }
      if (chunkStart !== nextChunkStart) {
        corrupt(`manifest entry ${index} does not continue the chunk sequence`)
      }
      nextChunkStart += chunkCount
    }
    // Duplicate/collision first: adjacent duplicates are also "not sorted", but the caller needs
    // the specific duplicate-path error.
    const key = collisionKey(path)
    const collided = byCollisionKey.get(key)
    if (collided) {
      throw new VaultError(
        'duplicate-path',
        `Duplicate profile path in container: "${path}" collides with "${collided.path}"`
      )
    }
    if (previousPath !== null && !(previousPath < path)) {
      corrupt('manifest entries are not sorted by path')
    }
    previousPath = path
    const entry: ProfileEntry = { path, type, size, chunkStart, chunkCount }
    byCollisionKey.set(key, entry)
    validated.push(entry)
  }
  // A file cannot also be a parent directory: otherwise extraction would need "a" to be both a
  // file and a directory. Directory entries are optional (parents may be implicit), so only the
  // file case has to be rejected.
  for (const entry of validated) {
    if (entry.type !== 'file') continue
    const segments = collisionKey(entry.path).split('/')
    for (let depth = 1; depth < segments.length; depth += 1) {
      const parent = byCollisionKey.get(segments.slice(0, depth).join('/'))
      if (parent && parent.type === 'file') {
        throw new VaultError(
          'duplicate-path',
          `Duplicate profile path in container: "${entry.path}" uses file "${parent.path}" as a directory`
        )
      }
    }
  }
  return validated
}

function manifestOf(entries: readonly ProfileEntry[]): ProfileManifestEntry[] {
  return entries.map((entry) => ({ path: entry.path, type: entry.type, size: entry.size }))
}

function deriveKey(masterKey: Buffer, salt: Buffer, info: string): Buffer {
  const derived = hkdfSync('sha256', masterKey, salt, Buffer.from(info, 'utf8'), MASTER_KEY_BYTES)
  return Buffer.from(derived)
}

function deriveSealKeys(masterKey: Buffer, salt: Buffer): SealKeys {
  return {
    chunkKey: deriveKey(masterKey, salt, CHUNK_KEY_INFO),
    indexKey: deriveKey(masterKey, salt, INDEX_KEY_INFO)
  }
}

function counterNonce(counter: number): Buffer {
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new VaultError('invalid-argument', 'Container nonce counter is out of range')
  }
  const nonce = Buffer.alloc(NONCE_BYTES)
  nonce.writeBigUInt64BE(BigInt(counter), 4)
  return nonce
}

function chunkAad(
  chunkIndex: number,
  chunkSize: number,
  path: string,
  plaintextLength: number
): Buffer {
  return Buffer.from(
    `${CHUNK_AAD_PREFIX}|${chunkIndex}|${chunkSize}|${plaintextLength}|${path}`,
    'utf8'
  )
}

function indexAad(entryCount: number, chunkCount: number, totalSize: number): Buffer {
  return Buffer.from(
    `${INDEX_AAD_PREFIX}|v${PROFILE_CONTAINER_VERSION}|${entryCount}|${chunkCount}|${totalSize}`,
    'utf8'
  )
}

function sealChunk(key: Buffer, nonce: Buffer, plaintext: Buffer, aad: Buffer): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(aad)
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
}

function openChunk(
  key: Buffer,
  nonce: Buffer,
  ciphertext: Buffer,
  aad: Buffer,
  label: string
): Buffer {
  if (ciphertext.length < TAG_BYTES) corrupt(`${label} is shorter than the authentication tag`)
  const body = ciphertext.subarray(0, ciphertext.length - TAG_BYTES)
  const tag = ciphertext.subarray(ciphertext.length - TAG_BYTES)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce)
    decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(body), decipher.final()])
  } catch {
    throw new VaultError(
      'container-corrupt',
      `Invalid profile container: ${label} failed authentication (wrong master key or tampered container)`
    )
  }
}

function buildHeader(fields: HeaderFields): Buffer {
  const header = Buffer.alloc(HEADER_SIZE)
  header.write(HEADER_MAGIC, 0, 'ascii')
  header.writeUInt8(PROFILE_CONTAINER_VERSION, 4)
  header.writeUInt8(0, 5)
  header.writeUInt16BE(0, 6)
  fields.salt.copy(header, 8)
  header.writeUInt32BE(fields.chunkSize, 40)
  header.writeBigUInt64BE(BigInt(fields.totalSize), 44)
  header.writeUInt32BE(fields.entryCount, 52)
  return header
}

function parseHeader(header: Buffer): HeaderFields {
  if (header.toString('ascii', 0, 4) !== HEADER_MAGIC) corrupt('bad header magic')
  if (header.readUInt8(4) !== PROFILE_CONTAINER_VERSION) {
    throw new VaultError(
      'unsupported-version',
      `Unsupported profile container version ${header.readUInt8(4)}; this build supports version ${PROFILE_CONTAINER_VERSION}`
    )
  }
  if (header.readUInt8(5) !== 0 || header.readUInt16BE(6) !== 0) {
    corrupt('unsupported header flags')
  }
  const salt = Buffer.from(header.subarray(8, 8 + SALT_BYTES))
  const chunkSize = header.readUInt32BE(40)
  if (chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) corrupt('invalid chunk size')
  const totalSize = readUInt64(header, 44, 'total plaintext size')
  const entryCount = header.readUInt32BE(52)
  if (entryCount > MAX_ENTRIES) corrupt('manifest entry count is too large')
  for (let index = 56; index < HEADER_SIZE; index += 1) {
    if (header[index] !== 0) corrupt('reserved header bytes are not zero')
  }
  return { salt, chunkSize, totalSize, entryCount }
}

function buildFooter(fields: FooterFields): Buffer {
  const footer = Buffer.alloc(FOOTER_SIZE)
  footer.write(FOOTER_MAGIC, 0, 'ascii')
  footer.writeUInt8(PROFILE_CONTAINER_VERSION, 4)
  footer.writeBigUInt64BE(BigInt(fields.chunkCount), 8)
  footer.writeBigUInt64BE(BigInt(fields.indexOffset), 16)
  footer.writeBigUInt64BE(BigInt(fields.indexLength), 24)
  footer.writeBigUInt64BE(BigInt(fields.totalSize), 32)
  return footer
}

function parseFooter(footer: Buffer): FooterFields {
  if (footer.toString('ascii', 0, 4) !== FOOTER_MAGIC) corrupt('bad footer magic')
  if (footer.readUInt8(4) !== PROFILE_CONTAINER_VERSION) {
    throw new VaultError(
      'unsupported-version',
      `Unsupported profile container version ${footer.readUInt8(4)}; this build supports version ${PROFILE_CONTAINER_VERSION}`
    )
  }
  for (let index = 5; index < 8; index += 1) {
    if (footer[index] !== 0) corrupt('reserved footer bytes are not zero')
  }
  for (let index = 40; index < FOOTER_SIZE; index += 1) {
    if (footer[index] !== 0) corrupt('reserved footer bytes are not zero')
  }
  return {
    chunkCount: readUInt64(footer, 8, 'chunk count'),
    indexOffset: readUInt64(footer, 16, 'index offset'),
    indexLength: readUInt64(footer, 24, 'index length'),
    totalSize: readUInt64(footer, 32, 'total plaintext size')
  }
}

function readUInt64(buffer: Buffer, offset: number, label: string): number {
  const value = buffer.readBigUInt64BE(offset)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new VaultError('unsupported-version', `Container ${label} exceeds this build's limits`)
  }
  return Number(value)
}

async function writeAt(
  handle: FileHandle,
  buffer: Buffer,
  position: number,
  label: string
): Promise<void> {
  let written = 0
  while (written < buffer.length) {
    const { bytesWritten } = await handle.write(
      buffer,
      written,
      buffer.length - written,
      position + written
    )
    if (bytesWritten <= 0) {
      throw new VaultError('io-error', `Short write while writing container ${label}`)
    }
    written += bytesWritten
  }
}

async function readAt(
  handle: FileHandle,
  position: number,
  length: number,
  label: string
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let read = 0
  while (read < length) {
    const { bytesRead } = await handle.read(buffer, read, length - read, position + read)
    if (bytesRead === 0) corrupt(`unexpected end of container while reading ${label}`)
    read += bytesRead
  }
  return buffer
}

/** Reads exactly one chunk of a source file; EOF before `length` bytes means the file changed. */
async function readChunk(handle: FileHandle, length: number, path: string): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let read = 0
  while (read < length) {
    const { bytesRead } = await handle.read(buffer, read, length - read, null)
    if (bytesRead === 0) {
      throw new VaultError('source-changed', `File shrank while sealing: ${path}`)
    }
    read += bytesRead
  }
  return buffer
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

async function collectSourceEntries(root: string): Promise<SourceEntry[]> {
  const entries: SourceEntry[] = []
  const walk = async (absoluteDir: string, relativeDir: string): Promise<void> => {
    const dirents = await readdir(absoluteDir, { withFileTypes: true })
    dirents.sort((left, right) => comparePaths(left.name, right.name))
    for (const dirent of dirents) {
      const relativePath = relativeDir === '' ? dirent.name : `${relativeDir}/${dirent.name}`
      normalizeProfilePath(relativePath, 'source path when sealing')
      const absolutePath = join(absoluteDir, dirent.name)
      if (dirent.isSymbolicLink()) {
        unsafe('source path when sealing', `symbolic links are not supported ("${relativePath}")`)
      }
      if (dirent.isDirectory()) {
        entries.push({ path: relativePath, type: 'dir', absolutePath, size: 0 })
        await walk(absolutePath, relativePath)
      } else if (dirent.isFile()) {
        // Re-stat through lstat: a directory entry that changed to a symlink between readdir and
        // here would otherwise be followed out of the sealed tree.
        const info = await lstat(absolutePath)
        if (!info.isFile() || info.isSymbolicLink()) {
          unsafe('source path when sealing', `unsupported file type for "${relativePath}"`)
        }
        if (!Number.isSafeInteger(info.size) || info.size < 0) {
          throw new VaultError('invalid-argument', `File is too large to seal: ${relativePath}`)
        }
        entries.push({ path: relativePath, type: 'file', absolutePath, size: info.size })
      } else {
        unsafe('source path when sealing', `unsupported file type for "${relativePath}"`)
      }
    }
  }
  await walk(root, '')
  entries.sort((left, right) => comparePaths(left.path, right.path))
  return entries
}

function assignChunkRanges(
  sourceEntries: readonly SourceEntry[],
  chunkSize: number
): ProfileEntry[] {
  let chunkStart = 0
  return sourceEntries.map((source) => {
    const chunkCount = source.type === 'file' ? Math.ceil(source.size / chunkSize) : 0
    const entry: ProfileEntry = {
      path: source.path,
      type: source.type,
      size: source.size,
      // Directories do not own chunks; only files participate in the sequential chunk stream.
      chunkStart: source.type === 'file' ? chunkStart : 0,
      chunkCount
    }
    chunkStart += chunkCount
    return entry
  })
}

function serializeIndex(
  entries: readonly ProfileEntry[],
  chunkSize: number,
  totalSize: number
): string {
  return JSON.stringify({
    version: PROFILE_CONTAINER_VERSION,
    chunkSize,
    totalSize,
    entries: entries.map((entry) => ({
      path: entry.path,
      type: entry.type,
      size: entry.size,
      chunkStart: entry.chunkStart,
      chunkCount: entry.chunkCount
    }))
  })
}

function parseIndex(
  plaintext: Buffer,
  expected: { chunkSize: number; totalSize: number; entryCount: number; chunkCount: number }
): ProfileEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(plaintext.toString('utf8'))
  } catch {
    corrupt('manifest is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    corrupt('manifest must be an object')
  }
  const record = parsed as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!['version', 'chunkSize', 'totalSize', 'entries'].includes(key)) {
      corrupt(`manifest has unknown field "${key}"`)
    }
  }
  if (record['version'] !== PROFILE_CONTAINER_VERSION) corrupt('manifest version mismatch')
  if (record['chunkSize'] !== expected.chunkSize) corrupt('manifest chunk size mismatch')
  if (record['totalSize'] !== expected.totalSize) corrupt('manifest total size mismatch')
  const entries = validateProfileEntries(record['entries'], expected.chunkSize)
  if (entries.length !== expected.entryCount) corrupt('manifest entry count mismatch')
  let totalSize = 0
  let chunkCount = 0
  for (const entry of entries) {
    totalSize += entry.size
    chunkCount += entry.chunkCount
  }
  if (!Number.isSafeInteger(totalSize) || totalSize !== expected.totalSize) {
    corrupt('manifest sizes do not add up to the declared total')
  }
  if (chunkCount !== expected.chunkCount) corrupt('manifest chunk count mismatch')
  return entries
}

async function resolveRealDirectory(directory: string): Promise<string> {
  let real: string
  try {
    real = await realpath(directory)
  } catch (error) {
    throw new VaultError('io-error', `Cannot read directory ${directory}: ${describeError(error)}`)
  }
  const info = await lstat(real)
  if (!info.isDirectory()) {
    throw new VaultError('invalid-argument', `Not a directory: ${directory}`)
  }
  return real
}

/**
 * Seals `sourceDir` into a profile container. See the module header for the format and atomicity
 * guarantees. `onProgress` is invoked after each chunk and around the index/rename; throwing from it
 * aborts the seal and removes the partial `.sealing` file.
 */
export async function sealProfile(
  sourceDir: string,
  masterKey: Buffer,
  options: SealContainerOptions = {}
): Promise<SealContainerResult> {
  assertMasterKey(masterKey)
  if (typeof sourceDir !== 'string' || sourceDir.length === 0) {
    throw new VaultError('invalid-argument', 'A source directory is required')
  }
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE
  assertChunkSize(chunkSize)
  const onProgress = options.onProgress
  const sourceRoot = await resolveRealDirectory(sourceDir)
  const requestedContainer = resolve(
    options.containerPath ?? join(dirname(sourceRoot), PROFILE_CONTAINER_FILE)
  )
  let containerParent: string
  try {
    containerParent = await realpath(dirname(requestedContainer))
  } catch (error) {
    throw new VaultError('io-error', `Container directory does not exist: ${describeError(error)}`)
  }
  const containerPath = join(containerParent, basename(requestedContainer))
  if (isPathInside(sourceRoot, containerPath)) {
    throw new VaultError(
      'invalid-argument',
      'The container file must not be located inside the directory being sealed'
    )
  }
  const sealingPath = `${containerPath}${SEALING_SUFFIX}`

  const collected = await collectSourceEntries(sourceRoot)
  const entries = assignChunkRanges(collected, chunkSize)
  // Self-check the manifest (sorted, collision-free, chunk arithmetic) before writing a byte.
  validateProfileEntries(entries, chunkSize)
  let totalSize = 0
  let totalChunks = 0
  for (const entry of entries) {
    totalSize += entry.size
    totalChunks += entry.chunkCount
  }
  if (!Number.isSafeInteger(totalSize)) {
    throw new VaultError('invalid-argument', 'The directory is too large to seal')
  }
  const chunkSizeField = chunkSize
  const salt = randomBytes(SALT_BYTES)
  const keys = deriveSealKeys(masterKey, salt)
  const sourcesByPath = new Map(collected.map((entry) => [entry.path, entry]))
  let handle: FileHandle | null = null
  let offset = 0
  try {
    // A previous process may have crashed mid-seal; the artifact is ours, not user data.
    await rm(sealingPath, { force: true })
    handle = await open(sealingPath, 'wx', 0o600)
    const header = buildHeader({
      salt,
      chunkSize: chunkSizeField,
      totalSize,
      entryCount: entries.length
    })
    await writeAt(handle, header, offset, 'header')
    offset += header.length
    onProgress?.({ phase: 'data', chunksWritten: 0, bytesWritten: offset, entriesWritten: 0 })

    let chunkIndex = 0
    let entriesWritten = 0
    for (const entry of entries) {
      if (entry.type === 'dir') {
        entriesWritten += 1
        continue
      }
      const source = sourcesByPath.get(entry.path)
      if (!source) {
        throw new VaultError('source-changed', `File disappeared while sealing: ${entry.path}`)
      }
      const sourceHandle = await open(source.absolutePath, SOURCE_READ_FLAGS)
      try {
        // fstat after open closes the readdir→open race: a file swapped for a symlink or replaced
        // by a different-sized file is rejected instead of being sealed silently.
        const openedInfo = await sourceHandle.stat()
        if (!openedInfo.isFile() || openedInfo.size !== entry.size) {
          throw new VaultError('source-changed', `File changed while sealing: ${entry.path}`)
        }
        for (let within = 0; within < entry.chunkCount; within += 1) {
          const plaintextLength = Math.min(chunkSizeField, entry.size - within * chunkSizeField)
          const plaintext = await readChunk(sourceHandle, plaintextLength, entry.path)
          const sealed = sealChunk(
            keys.chunkKey,
            counterNonce(chunkIndex),
            plaintext,
            chunkAad(chunkIndex, chunkSizeField, entry.path, plaintextLength)
          )
          await writeAt(handle, sealed, offset, `chunk ${chunkIndex}`)
          offset += sealed.length
          chunkIndex += 1
          onProgress?.({
            phase: 'data',
            chunksWritten: chunkIndex,
            bytesWritten: offset,
            entriesWritten
          })
        }
        const after = await sourceHandle.stat()
        if (after.size !== entry.size) {
          throw new VaultError('source-changed', `File changed while sealing: ${entry.path}`)
        }
      } finally {
        await sourceHandle.close()
      }
      entriesWritten += 1
    }
    if (chunkIndex !== totalChunks) corrupt('sealed chunk count does not match the manifest')

    const indexOffset = offset
    const indexPlaintext = Buffer.from(serializeIndex(entries, chunkSizeField, totalSize), 'utf8')
    const indexCiphertext = sealChunk(
      keys.indexKey,
      counterNonce(0),
      indexPlaintext,
      indexAad(entries.length, chunkIndex, totalSize)
    )
    await writeAt(handle, indexCiphertext, offset, 'index')
    offset += indexCiphertext.length
    onProgress?.({
      phase: 'index',
      chunksWritten: chunkIndex,
      bytesWritten: offset,
      entriesWritten: entries.length
    })
    const footer = buildFooter({
      chunkCount: chunkIndex,
      indexOffset,
      indexLength: indexCiphertext.length,
      totalSize
    })
    await writeAt(handle, footer, offset, 'footer')
    offset += footer.length
    await handle.sync()
    await handle.close()
    handle = null
    onProgress?.({
      phase: 'commit',
      chunksWritten: chunkIndex,
      bytesWritten: offset,
      entriesWritten: entries.length
    })
    await rename(sealingPath, containerPath)
    await fsyncDirectoryBestEffort(dirname(containerPath))
    return {
      containerPath,
      bytes: offset,
      chunkSize: chunkSizeField,
      files: entries.filter((entry) => entry.type === 'file').length,
      chunks: chunkIndex,
      totalBytes: totalSize,
      manifest: manifestOf(entries)
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined)
    await rm(sealingPath, { force: true }).catch(() => undefined)
    if (isVaultError(error)) throw error
    throw new VaultError(
      'io-error',
      `Failed to seal the profile container: ${describeError(error)}`
    )
  } finally {
    keys.chunkKey.fill(0)
    keys.indexKey.fill(0)
    salt.fill(0)
  }
}

interface StagingTarget {
  staging: string
  targetExistedEmpty: boolean
}

async function prepareStaging(target: string): Promise<StagingTarget> {
  const parent = dirname(target)
  try {
    await mkdir(parent, { recursive: true, mode: 0o700 })
  } catch (error) {
    throw new VaultError(
      'io-error',
      `Cannot create the container target directory: ${describeError(error)}`
    )
  }
  let targetExistedEmpty = false
  try {
    const info = await lstat(target)
    if (!info.isDirectory()) {
      throw new VaultError(
        'target-not-empty',
        `Refusing to open a profile into ${target}: the path exists and is not a directory`
      )
    }
    const existing = await readdir(target)
    if (existing.length > 0) {
      throw new VaultError(
        'target-not-empty',
        `Refusing to open a profile into ${target}: the directory is not empty`
      )
    }
    targetExistedEmpty = true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (isVaultError(error)) throw error
    if (code !== 'ENOENT') {
      throw new VaultError(
        'io-error',
        `Cannot inspect the container target ${target}: ${describeError(error)}`
      )
    }
  }
  const staging = `${target}.opening-${process.pid}-${randomBytes(6).toString('hex')}`
  try {
    await mkdir(staging, { recursive: false, mode: 0o700 })
  } catch (error) {
    throw new VaultError(
      'io-error',
      `Cannot create the container staging directory: ${describeError(error)}`
    )
  }
  return { staging, targetExistedEmpty }
}

async function commitStaging(staging: StagingTarget, target: string): Promise<void> {
  try {
    if (staging.targetExistedEmpty) await rmdir(target)
    await rename(staging.staging, target)
    await fsyncDirectoryBestEffort(dirname(target))
  } catch (error) {
    throw new VaultError(
      'io-error',
      `Cannot move the opened profile into ${target}: ${describeError(error)}`
    )
  }
}

async function extractEntries(
  handle: FileHandle,
  entries: readonly ProfileEntry[],
  staging: string,
  indexOffset: number,
  chunkSize: number,
  chunkKey: Buffer
): Promise<{ files: number; chunks: number; totalBytes: number }> {
  let position = HEADER_SIZE
  let chunkIndex = 0
  let files = 0
  let totalBytes = 0
  for (const entry of entries) {
    const destination = join(staging, ...entry.path.split('/'))
    if (!isPathInside(staging, destination)) {
      throw new VaultError('unsafe-path', `Unsafe container path: "${entry.path}"`)
    }
    if (entry.type === 'dir') {
      await mkdir(destination, { recursive: true, mode: 0o700 })
      continue
    }
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    const fileHandle = await open(destination, 'wx', 0o600)
    try {
      for (let within = 0; within < entry.chunkCount; within += 1) {
        if (chunkIndex !== entry.chunkStart + within) {
          corrupt(`chunk sequence is inconsistent at "${entry.path}"`)
        }
        const plaintextLength = Math.min(chunkSize, entry.size - within * chunkSize)
        const ciphertext = await readAt(
          handle,
          position,
          plaintextLength + TAG_BYTES,
          `chunk ${chunkIndex}`
        )
        position += ciphertext.length
        const plaintext = openChunk(
          chunkKey,
          counterNonce(chunkIndex),
          ciphertext,
          chunkAad(chunkIndex, chunkSize, entry.path, plaintextLength),
          `chunk ${chunkIndex} for "${entry.path}"`
        )
        if (plaintext.length !== plaintextLength) {
          corrupt(`chunk ${chunkIndex} decrypted to an unexpected length`)
        }
        await writeAt(fileHandle, plaintext, within * chunkSize, `file chunk ${chunkIndex}`)
        chunkIndex += 1
      }
    } finally {
      await fileHandle.close()
    }
    files += 1
    totalBytes += entry.size
  }
  if (position !== indexOffset) {
    corrupt('container has trailing bytes before the encrypted manifest')
  }
  return { files, chunks: chunkIndex, totalBytes }
}

/** Fully validated container metadata: header/footer consistency, authenticated manifest, keys. */
interface InspectedContainer {
  readonly header: HeaderFields
  readonly footer: FooterFields
  readonly entries: ProfileEntry[]
  readonly keys: SealKeys
}

/**
 * Validates a container's layout and authenticates its encrypted manifest, returning the manifest
 * and the derived keys. The caller must zero `keys.chunkKey` / `keys.indexKey` when done.
 *
 * This is the shared read path of `openProfile` and `verifyProfile`: a container that fails here is
 * rejected before any plaintext is produced.
 */
async function inspectContainer(
  handle: FileHandle,
  masterKey: Buffer
): Promise<InspectedContainer> {
  const info = await handle.stat()
  const fileSize = info.size
  if (!Number.isSafeInteger(fileSize) || fileSize < HEADER_SIZE + FOOTER_SIZE) {
    corrupt('file is too small')
  }
  const header = parseHeader(await readAt(handle, 0, HEADER_SIZE, 'header'))
  const footer = parseFooter(await readAt(handle, fileSize - FOOTER_SIZE, FOOTER_SIZE, 'footer'))
  if (footer.totalSize !== header.totalSize) corrupt('header and footer sizes disagree')
  if (footer.chunkCount * TAG_BYTES > fileSize) corrupt('declared chunk count is impossible')
  if (footer.indexLength <= 0 || footer.indexLength > MAX_INDEX_BYTES) {
    corrupt('invalid encrypted manifest length')
  }
  if (
    footer.indexOffset < HEADER_SIZE ||
    footer.indexOffset + footer.indexLength !== fileSize - FOOTER_SIZE
  ) {
    corrupt('encrypted manifest is not located where the footer says')
  }
  const keys = deriveSealKeys(masterKey, header.salt)
  try {
    const indexCiphertext = await readAt(
      handle,
      footer.indexOffset,
      footer.indexLength,
      'encrypted manifest'
    )
    const indexPlaintext = openChunk(
      keys.indexKey,
      counterNonce(0),
      indexCiphertext,
      indexAad(header.entryCount, footer.chunkCount, footer.totalSize),
      'encrypted manifest'
    )
    const entries = parseIndex(indexPlaintext, {
      chunkSize: header.chunkSize,
      totalSize: header.totalSize,
      entryCount: header.entryCount,
      chunkCount: footer.chunkCount
    })
    // The bytes between the header and the index must be exactly the chunk ciphertexts the
    // manifest describes; otherwise a truncated/reordered file could pass the index check.
    const expectedDataBytes = footer.chunkCount * TAG_BYTES + header.totalSize
    if (expectedDataBytes !== footer.indexOffset - HEADER_SIZE) {
      corrupt('container data length does not match the manifest')
    }
    return { header, footer, entries, keys }
  } catch (error) {
    keys.chunkKey.fill(0)
    keys.indexKey.fill(0)
    throw error
  }
}

/**
 * Opens a profile container into `targetDir`. The container is fully authenticated before the
 * target directory is populated, and extraction happens in a sibling staging directory that is
 * renamed into place: on any failure the target does not exist and no partial plaintext is left
 * behind. The target must be missing or an empty directory.
 */
export async function openProfile(
  containerPath: string,
  targetDir: string,
  masterKey: Buffer
): Promise<OpenContainerResult> {
  assertMasterKey(masterKey)
  if (typeof containerPath !== 'string' || containerPath.length === 0) {
    throw new VaultError('invalid-argument', 'A container path is required')
  }
  if (typeof targetDir !== 'string' || targetDir.length === 0) {
    throw new VaultError('invalid-argument', 'A target directory is required')
  }
  const resolvedContainer = resolve(containerPath)
  const resolvedTarget = resolve(targetDir)
  let handle: FileHandle | null = null
  let staging: StagingTarget | null = null
  try {
    try {
      handle = await open(resolvedContainer, 'r')
    } catch (error) {
      throw new VaultError(
        'io-error',
        `Cannot open the profile container ${resolvedContainer}: ${describeError(error)}`
      )
    }
    const inspected = await inspectContainer(handle, masterKey)
    try {
      staging = await prepareStaging(resolvedTarget)
      const extracted = await extractEntries(
        handle,
        inspected.entries,
        staging.staging,
        inspected.footer.indexOffset,
        inspected.header.chunkSize,
        inspected.keys.chunkKey
      )
      await commitStaging(staging, resolvedTarget)
      staging = null
      return {
        targetDir: resolvedTarget,
        files: extracted.files,
        chunks: extracted.chunks,
        totalBytes: extracted.totalBytes,
        manifest: manifestOf(inspected.entries)
      }
    } finally {
      inspected.keys.chunkKey.fill(0)
      inspected.keys.indexKey.fill(0)
    }
  } catch (error) {
    if (staging) {
      await rm(staging.staging, { recursive: true, force: true }).catch(() => undefined)
    }
    if (isVaultError(error)) throw error
    throw new VaultError(
      'io-error',
      `Failed to open the profile container: ${describeError(error)}`
    )
  } finally {
    if (handle) await handle.close().catch(() => undefined)
  }
}

/**
 * Authenticates every chunk and the manifest of a container without extracting any plaintext.
 *
 * This is the verification step of the seal lifecycle: the caller only removes the plaintext
 * profile directory after the freshly written container has been proven readable with the live
 * vault key. Reading the container back (instead of trusting the writer) also catches truncation,
 * a failed fsync or a partially renamed file.
 */
export async function verifyProfile(
  containerPath: string,
  masterKey: Buffer
): Promise<VerifyContainerResult> {
  assertMasterKey(masterKey)
  if (typeof containerPath !== 'string' || containerPath.length === 0) {
    throw new VaultError('invalid-argument', 'A container path is required')
  }
  const resolvedContainer = resolve(containerPath)
  let handle: FileHandle | null = null
  try {
    try {
      handle = await open(resolvedContainer, 'r')
    } catch (error) {
      throw new VaultError(
        'io-error',
        `Cannot open the profile container ${resolvedContainer}: ${describeError(error)}`
      )
    }
    const inspected = await inspectContainer(handle, masterKey)
    try {
      let position = HEADER_SIZE
      let chunkIndex = 0
      let files = 0
      let totalBytes = 0
      for (const entry of inspected.entries) {
        if (entry.type === 'dir') continue
        for (let within = 0; within < entry.chunkCount; within += 1) {
          if (chunkIndex !== entry.chunkStart + within) {
            corrupt(`chunk sequence is inconsistent at "${entry.path}"`)
          }
          const plaintextLength = Math.min(
            inspected.header.chunkSize,
            entry.size - within * inspected.header.chunkSize
          )
          const ciphertext = await readAt(
            handle,
            position,
            plaintextLength + TAG_BYTES,
            `chunk ${chunkIndex}`
          )
          position += ciphertext.length
          const plaintext = openChunk(
            inspected.keys.chunkKey,
            counterNonce(chunkIndex),
            ciphertext,
            chunkAad(chunkIndex, inspected.header.chunkSize, entry.path, plaintextLength),
            `chunk ${chunkIndex} for "${entry.path}"`
          )
          if (plaintext.length !== plaintextLength) {
            corrupt(`chunk ${chunkIndex} decrypted to an unexpected length`)
          }
          // The point of verification is authenticity, not the content: never keep the plaintext.
          plaintext.fill(0)
          chunkIndex += 1
        }
        files += 1
        totalBytes += entry.size
      }
      if (position !== inspected.footer.indexOffset) {
        corrupt('container has trailing bytes before the encrypted manifest')
      }
      if (chunkIndex !== inspected.footer.chunkCount) {
        corrupt('verified chunk count does not match the footer')
      }
      return {
        containerPath: resolvedContainer,
        files,
        chunks: chunkIndex,
        totalBytes,
        manifest: manifestOf(inspected.entries)
      }
    } finally {
      inspected.keys.chunkKey.fill(0)
      inspected.keys.indexKey.fill(0)
    }
  } catch (error) {
    if (isVaultError(error)) throw error
    throw new VaultError(
      'io-error',
      `Failed to verify the profile container: ${describeError(error)}`
    )
  } finally {
    if (handle) await handle.close().catch(() => undefined)
  }
}
