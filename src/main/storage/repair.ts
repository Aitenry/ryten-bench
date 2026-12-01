import * as fs from 'fs'
import type { StorageKind } from './types'

/**
 * Pure filesystem repair for configured storage directories (no Electron / settings store imports,
 * so offline tests can exercise it).
 *
 * Why it is needed: the Windows NSIS updater removes the old install directory recursively, and
 * the default layout lives at `<install dir>/data/{memory,plugins,skills}`. The settings still
 * point there after the update, so every start must recreate a configured directory that has
 * disappeared. A **cleared** setting (`''`) is left alone: it means the capability is disabled.
 */

export interface StorageDirectoryTarget {
  kind: StorageKind
  /** Configured absolute path (empty paths must be filtered out by the caller) */
  path: string
}

export interface StorageDirectoryRepair {
  /** Kinds whose configured directory was missing and has been recreated */
  recreated: StorageKind[]
  /** Kinds whose configured directory could not be recreated (permissions / the path is a file) */
  failed: Array<{ kind: StorageKind; path: string; error: string }>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function repairStorageDirectories(
  targets: readonly StorageDirectoryTarget[]
): StorageDirectoryRepair {
  const repair: StorageDirectoryRepair = { recreated: [], failed: [] }

  for (const target of targets) {
    const dir = typeof target?.path === 'string' ? target.path.trim() : ''
    const kind = target?.kind
    if (!kind || !dir) continue
    try {
      const stat = fs.statSync(dir)
      if (stat.isDirectory()) continue
      repair.failed.push({ kind, path: dir, error: 'the configured path is not a directory' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        repair.failed.push({ kind, path: dir, error: errorMessage(error) })
        continue
      }
      try {
        fs.mkdirSync(dir, { recursive: true })
        repair.recreated.push(kind)
      } catch (mkdirError) {
        repair.failed.push({ kind, path: dir, error: errorMessage(mkdirError) })
      }
    }
  }

  return repair
}
