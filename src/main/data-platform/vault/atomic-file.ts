/**
 * Small filesystem helpers shared by the vault writers.
 *
 * The vault metadata and the profile container must survive a crash: a reader has to see either
 * the complete previous file or the complete new one. `writeFileAtomic` therefore writes a
 * temporary sibling, fsyncs it, and only then renames it over the target. The directory fsync is
 * best effort because Windows does not always allow opening a directory handle; fsyncing the file
 * before the rename is the part that guarantees the contents are durable on both platforms.
 */
import { randomBytes } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { dirname, isAbsolute, relative, sep } from 'node:path'
import { VaultError, describeError } from './errors.ts'

/** Resolves the temporary file path used for an atomic write. */
export function tempSiblingPath(target: string): string {
  return `${target}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
}

/** Writes `data` to `target` atomically (temporary sibling → fsync → rename). */
export async function writeFileAtomic(
  target: string,
  data: string | Uint8Array,
  mode = 0o600
): Promise<void> {
  const temp = tempSiblingPath(target)
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(temp, 'wx', mode)
    await handle.writeFile(data)
    await handle.sync()
    await handle.close()
    handle = null
    await rename(temp, target)
    await fsyncDirectoryBestEffort(dirname(target))
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => undefined)
    }
    await rm(temp, { force: true }).catch(() => undefined)
    if (error instanceof VaultError) throw error
    throw new VaultError(
      'io-error',
      `Failed to write ${target} atomically: ${describeError(error)}`
    )
  }
}

/** Best-effort directory fsync so a rename is durable; unsupported on some platforms/filesystems. */
export async function fsyncDirectoryBestEffort(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(directory, 'r')
    await handle.sync()
  } catch {
    // Directory fsync is not supported everywhere; the file itself was already fsynced.
  } finally {
    if (handle) await handle.close().catch(() => undefined)
  }
}

/**
 * True when `candidate` is the same path as, or located below, `root`. Both paths are expected to
 * be absolute and normalised; symlink resolution is the caller's responsibility.
 */
export function isPathInside(root: string, candidate: string): boolean {
  if (root === candidate) return true
  const rel = relative(root, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
