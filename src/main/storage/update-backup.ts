import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import logger from 'electron-log'
import { settingsStore } from '../context'
import type { HarnessSettings } from '../types/settings'
import { discoverStorageLayoutOptions, resolveInstallDirectory } from './layout'
import { isPathInside, migrateStorageDirectory } from './migration'
import { STORAGE_KINDS, storagePathOf, type StorageKind } from './types'

/**
 * Protect user data that lives **inside the application install directory** across an in-place
 * update.
 *
 * Why this is needed: the Windows NSIS updater runs the old uninstaller, which renames `$INSTDIR`
 * away and then removes it recursively. The default storage layout is `<install dir>/data/…`, so
 * every update silently deletes the plugin sources, skills and memory directories while
 * `settings.json` keeps pointing at them. The updater path is the only place where the app can act
 * before that happens: copy the configured directories next to the database (in `userData`) and
 * restore them at the next start if the originals are gone.
 *
 * Boundaries:
 * - only configured directories that are **inside the install directory** are copied (paths the
 *   user placed in `userData` or on another disk are not touched by the updater);
 * - `restartAndInstall` waits for the copy before handing off to the installer;
 * - the restore only writes when the original directory is missing or empty, so it can never
 *   overwrite data written by the new version;
 * - if restoring one of the directories fails, the backup is kept (and the path is logged) instead
 *   of deleting the only remaining copy.
 *
 * The helper is synchronous on purpose: it runs while the app is already shutting down for the
 * update, and `quitAndInstall` must not race an unfinished background copy.
 */

const BACKUP_DIR = 'update-storage-backup'
const MANIFEST_FILE = 'manifest.json'

interface UpdateStorageBackupEntry {
  kind: StorageKind
  originalPath: string
  backupPath: string
}

interface UpdateStorageBackupManifest {
  version: 1
  createdAt: string
  appVersion: string
  entries: UpdateStorageBackupEntry[]
}

function backupRootDir(): string {
  return path.join(app.getPath('userData'), BACKUP_DIR)
}

function manifestPath(): string {
  return path.join(backupRootDir(), MANIFEST_FILE)
}

function readHarnessSettings(): HarnessSettings {
  const raw = settingsStore.get('harness')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as HarnessSettings
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

function isNonEmptyDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory() && fs.readdirSync(target).length > 0
  } catch {
    return false
  }
}

/**
 * Copy configured storage directories that will be removed by the installer into a backup under
 * `userData`. Call this immediately before `quitAndInstall`.
 *
 * Failures are logged and never thrown: an update with a partial backup is still better than
 * blocking the user on an update they already confirmed.
 */
export function backupStorageForUpdate(): void {
  const backupRoot = backupRootDir()
  try {
    removeBackup(backupRoot)
    const installDir = resolveInstallDirectory(discoverStorageLayoutOptions())
    const harness = readHarnessSettings()
    const entries: UpdateStorageBackupEntry[] = []
    const startedAt = Date.now()

    for (const kind of STORAGE_KINDS) {
      const configured = storagePathOf(harness, kind)
      if (!configured) continue
      if (!isPathInside(configured, installDir)) continue
      // Back up empty directories too: restoring the empty directory records "this kind existed
      // and really had no content", which stops the startup self-heal from treating it as wiped.
      if (!isDirectory(configured)) continue
      const backupPath = path.join(backupRoot, kind)
      try {
        fs.mkdirSync(path.dirname(backupPath), { recursive: true })
        fs.cpSync(configured, backupPath, { recursive: true })
        entries.push({ kind, originalPath: configured, backupPath })
      } catch (error) {
        // Keep backing up the other kinds: a partial safety net is better than none
        logger.warn(`[Storage] Failed to back up ${kind} storage (${configured}):`, error)
      }
    }

    if (entries.length === 0) {
      logger.info(
        '[Storage] Update backup skipped: configured storage is outside the install directory'
      )
      return
    }

    const manifest: UpdateStorageBackupManifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      appVersion: app.getVersion(),
      entries
    }
    fs.writeFileSync(manifestPath(), `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8')
    logger.info(
      `[Storage] Update backup ready in ${Date.now() - startedAt}ms: ` +
        entries.map((entry) => `${entry.kind} -> ${entry.backupPath}`).join(', ')
    )
  } catch (error) {
    logger.warn('[Storage] Failed to back up storage before updating (update continues):', error)
  }
}

/**
 * Restore the backup created by `backupStorageForUpdate`, when the new build starts and the
 * original directories were removed by the installer.
 *
 * Safe to call on every start: without a manifest it is a no-op, and a directory that still has
 * content is left untouched.
 */
export function restoreStorageAfterUpdate(): void {
  const backupRoot = backupRootDir()
  const manifestFile = manifestPath()
  if (!fs.existsSync(manifestFile)) return

  let manifest: UpdateStorageBackupManifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf-8')) as UpdateStorageBackupManifest
  } catch (error) {
    logger.warn(
      '[Storage] Update backup manifest is unreadable; keeping the files for manual recovery:',
      error
    )
    return
  }
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    removeBackup(backupRoot)
    return
  }

  let failures = 0
  let restored = 0
  for (const entry of manifest.entries) {
    const kind = entry?.kind
    try {
      if (!kind || !STORAGE_KINDS.includes(kind)) continue
      const original = typeof entry.originalPath === 'string' ? entry.originalPath : ''
      const backup = typeof entry.backupPath === 'string' ? entry.backupPath : ''
      if (!original || !backup || !fs.existsSync(backup)) continue
      if (isNonEmptyDirectory(original)) {
        logger.info(`[Storage] Update backup not needed for ${kind}: ${original} still has content`)
        continue
      }
      const result = migrateStorageDirectory(kind, backup, original)
      if (result.skipped === 'source-missing') continue
      restored += 1
      logger.info(
        `[Storage] Restored ${kind} storage from the update backup: ${backup} -> ${original} ` +
          `(${result.moved.length} top-level item(s))`
      )
    } catch (error) {
      failures += 1
      logger.warn(`[Storage] Failed to restore ${kind ?? 'unknown'} from the update backup:`, error)
    }
  }

  if (failures > 0) {
    logger.warn(
      `[Storage] Update backup kept at ${backupRoot} because ${failures} director(ies) could not be restored`
    )
    return
  }
  removeBackup(backupRoot)
  if (restored > 0) {
    logger.info(`[Storage] Update recovery complete: ${restored} storage director(ies) restored`)
  }
}

function removeBackup(root: string): void {
  try {
    fs.rmSync(root, { recursive: true, force: true })
  } catch (error) {
    logger.warn(`[Storage] Failed to remove the update backup directory (${root}):`, error)
  }
}
