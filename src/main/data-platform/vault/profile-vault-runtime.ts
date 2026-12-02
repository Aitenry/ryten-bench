/**
 * Electron-aware wiring for the profile seal lifecycle.
 *
 * `profile-vault.ts` is the Electron-free state machine; this module supplies the parts that need
 * the running app:
 *
 * - the **profile root** is the PGlite data directory (`<userData>/RytenBenchDB`) and the container
 *   lives next to it as `<userData>/vault-profile.bin` (a container may not sit inside the tree it
 *   seals);
 * - the **profile handle** quiesces/reopens the database through the existing lifecycle APIs
 *   (`database.close()` / `createDatabase()` + migrations + workspace settings), the same sequence
 *   `profiles/live.ts` uses for an account switch;
 * - the `vault.sealOnLock` system setting gates sealing (default on; a missing setting means on).
 *
 * Scope note: only the PGlite directory is sealed today. The plugin-state, file-history and sync
 * cache entries still sit at the `userData` root next to machine-level files (settings, vault
 * metadata, logs, plugins), so they cannot be moved into one sealable directory without relocating
 * the database/plugin/attachment roots — a broader profile-layout refactor. The controller itself
 * is root-agnostic and can seal them once they share a directory.
 */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import logger from 'electron-log'
import { settingsStore } from '../../context.ts'
import {
  getDatabaseRef,
  getInitializationPromise,
  setDatabaseInstance
} from '../../database/instance.ts'
import { createDatabase, getDatabaseDir } from '../../database/loading.ts'
import { runMigrations } from '../../database/orm.ts'
import { applyWorkspaceSettings } from '../../database/workspace-settings.ts'
import { getVaultService } from './runtime.ts'
import {
  ProfileVaultController,
  type ProfileHandle,
  type ProfileVaultLogger,
  type ProfileVaultResult,
  type ProfileVaultStatus
} from './profile-vault.ts'

/** File name of the sealed profile container inside Electron's `userData`. */
export const PROFILE_CONTAINER_FILE = 'vault-profile.bin'
/** `settings.json` section that holds the profile-sealing preference. */
export const VAULT_SETTINGS_SECTION = 'vault'
/** Default of `vault.sealOnLock`: sealing is on unless the user turned it off. */
export const DEFAULT_SEAL_ON_LOCK = true
/** Upper bound for waiting on an in-flight database initialization before quiescing. */
const INIT_WAIT_MS = 5_000

const log: ProfileVaultLogger = {
  info: (message) => logger.info(message),
  warn: (message) => logger.warn(message),
  error: (message) => logger.error(message)
}

let controller: ProfileVaultController | null = null
let controllerUserData: string | null = null

/** Reads `vault.sealOnLock` defensively (settings.json may be old or hand-edited). */
export function isSealOnLockEnabled(): boolean {
  try {
    const section = settingsStore.get(VAULT_SETTINGS_SECTION) as unknown
    if (!section || typeof section !== 'object' || Array.isArray(section)) {
      return DEFAULT_SEAL_ON_LOCK
    }
    const value = (section as Record<string, unknown>)['sealOnLock']
    return typeof value === 'boolean' ? value : DEFAULT_SEAL_ON_LOCK
  } catch {
    return DEFAULT_SEAL_ON_LOCK
  }
}

/** Returns the profile directory that is sealed (the PGlite data directory). */
export function getSealedProfileRoot(): string {
  return getDatabaseDir()
}

/** Returns the container path used by the running app. */
export function getProfileContainerPath(userDataDir = app.getPath('userData')): string {
  return join(userDataDir, PROFILE_CONTAINER_FILE)
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

/** Quiesce/reopen the PGlite database through the existing lifecycle APIs. */
function createDatabaseProfileHandle(): ProfileHandle {
  return {
    async quiesce(): Promise<void> {
      // Wait briefly for an initialization that is already running: sealing a directory that is
      // about to be reopened by the startup flow would race the seal's file reads.
      if (!getDatabaseRef()) {
        const initialization = getInitializationPromise()
        if (initialization) {
          await Promise.race([initialization.catch(() => undefined), sleep(INIT_WAIT_MS)]).catch(
            () => undefined
          )
        }
      }
      const database = getDatabaseRef()
      if (!database) return
      try {
        await database.close()
      } finally {
        setDatabaseInstance(null)
      }
      logger.info('[ProfileVault] Database quiesced for profile sealing')
    },
    async reopen(): Promise<void> {
      if (getDatabaseRef()?.isInitialized()) return
      const database = await createDatabase()
      try {
        await runMigrations(database.getDatabase())
        // The active workspace lives in machine-level settings while the rows live in this
        // database: realign them exactly like the account-switch path does after reconnecting.
        await applyWorkspaceSettings(database.getDatabase())
      } catch (error) {
        await database.close().catch((closeError: unknown) => {
          logger.warn('[ProfileVault] Failed to close a half-opened database:', closeError)
        })
        throw error
      }
      setDatabaseInstance(database)
      logger.info('[ProfileVault] Database reopened after the profile was opened')
    }
  }
}

/** The process-wide controller for the current `userData` directory. */
export function getProfileVaultController(): ProfileVaultController {
  const userDataDir = app.getPath('userData')
  if (controller && controllerUserData === userDataDir) return controller
  controllerUserData = userDataDir
  controller = new ProfileVaultController({
    profileRoot: getSealedProfileRoot(),
    containerPath: getProfileContainerPath(userDataDir),
    vault: getVaultService(userDataDir),
    profile: createDatabaseProfileHandle(),
    logger: log,
    onProgress: (progress) => {
      if (progress.phase !== 'data') {
        logger.info(
          `[ProfileVault] Seal progress: ${progress.phase} (${progress.chunksWritten} chunks, ${progress.bytesWritten} bytes)`
        )
      }
    },
    verifySeal: true
  })
  return controller
}

/**
 * True when the plaintext profile is missing/empty while a sealed container exists.
 *
 * Used by the startup flow: the database must not be created (which would look like an empty
 * profile) before the sealed profile has been opened after a successful vault unlock.
 */
export function isProfileSealedOnDisk(userDataDir = app.getPath('userData')): boolean {
  if (!existsSync(getProfileContainerPath(userDataDir))) return false
  const profileRoot = getSealedProfileRoot()
  try {
    return readdirSync(profileRoot).length === 0
  } catch {
    // Missing directory means the plaintext is sealed (or never existed yet — the container check
    // above already rules out the "never existed" case for this feature).
    return true
  }
}

/** Current profile-sealing status for the Vault settings page. */
export function getProfileVaultStatus(): ProfileVaultStatus {
  return getProfileVaultController().status()
}

/**
 * Seal the profile before the lock screen shows. Never throws: a failure keeps the plaintext and
 * reopens the database, the caller decides whether to keep locking.
 */
export async function sealProfileForLock(): Promise<ProfileVaultResult> {
  if (!isSealOnLockEnabled()) {
    return { ok: true, action: 'skipped', reason: 'disabled-by-setting' }
  }
  try {
    return await getProfileVaultController().sealForLock()
  } catch (error) {
    logger.error('[ProfileVault] Unexpected error while sealing for lock:', error)
    return {
      ok: false,
      action: 'failed',
      reason: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * Seal the profile before the application exits. Best effort: the caller only awaits it so the
 * plaintext is removed while the vault key is still available; if it fails the plaintext stays and
 * the next startup opens it normally (the sealed marker is only present after a verified seal).
 */
export async function sealProfileForQuit(): Promise<ProfileVaultResult> {
  if (!isSealOnLockEnabled()) {
    return { ok: true, action: 'skipped', reason: 'disabled-by-setting' }
  }
  try {
    return await getProfileVaultController().sealForQuit()
  } catch (error) {
    logger.error('[ProfileVault] Unexpected error while sealing for quit:', error)
    return {
      ok: false,
      action: 'failed',
      reason: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * Open the profile after a successful unlock (lock screen code, vault passphrase/recovery/PRF or
 * the startup vault gate). Never throws.
 */
export async function openProfileAfterUnlock(): Promise<ProfileVaultResult> {
  try {
    return await getProfileVaultController().openAfterUnlock()
  } catch (error) {
    logger.error('[ProfileVault] Unexpected error while opening the profile:', error)
    return {
      ok: false,
      action: 'failed',
      reason: error instanceof Error ? error.message : String(error)
    }
  }
}
