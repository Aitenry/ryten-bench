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
 * Scope note: the profile container is only used by the **legacy** layout (a sealed container from
 * older builds) and for the upgrade path. With the encrypted-at-rest store (see
 * `../../database/encrypted-migration.ts`) the database directory is always ciphertext, so locking
 * neither closes the database nor seals it: `sealProfileForLock`/`sealProfileForQuit` become no-ops
 * and `openProfileAfterUnlock` only opens the database when it is not open yet. Plugin-state,
 * file-history and sync cache entries still live at the `userData` root and stay plaintext — the
 * same scope as before.
 */
import { existsSync, readdirSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import logger from 'electron-log'
import { settingsStore } from '../../context.ts'
import {
  getDatabaseRef,
  getInitializationPromise,
  setDatabaseInstance
} from '../../database/instance.ts'
import { createDatabase, getDatabaseDir } from '../../database/loading.ts'
import {
  clearDatabaseEncryptionKey,
  hasDatabaseEncryptionKey,
  installDatabaseEncryptionKey
} from '../../database/encryption-key.ts'
import { runMigrations } from '../../database/orm.ts'
import { applyWorkspaceSettings } from '../../database/workspace-settings.ts'
import { mainMessages } from '../../i18n/index.ts'
import { VAULT_DIR_NAME, getVaultService } from './runtime.ts'
import { VAULT_FILE_NAME } from './service.ts'
import {
  ProfileVaultController,
  type ProfileHandle,
  type ProfileVaultLogger,
  type ProfileVaultResult,
  type ProfileVaultStatus
} from './profile-vault.ts'
import {
  decideSnapshotRecovery,
  describeSnapshotOpenFailure
} from './snapshot-recovery.ts'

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

/**
 * True when the database is (or is about to be) encrypted at rest.
 *
 * Two situations count: the open connection already uses the encrypted snapshot layout, or the
 * database snapshot key is installed (after a vault unlock, even before the connection is opened).
 * In both cases the profile container must no longer seal the database directory — the on-disk
 * bytes are already ciphertext — and locking must not close the database.
 */
export function isEncryptedDatabaseStorageActive(): boolean {
  if (getDatabaseRef()?.isEncrypted === true) return true
  return hasDatabaseEncryptionKey()
}

/** True when the vault metadata exists on disk (an initialized vault). */
export function isVaultInitializedOnDisk(userDataDir = app.getPath('userData')): boolean {
  return existsSync(join(userDataDir, VAULT_DIR_NAME, VAULT_FILE_NAME))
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
        // With encrypted storage the migration/schema writes live only in memory until a snapshot
        // is taken; make them durable before startup reports ready.
        await database.flushSnapshot()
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
 * True when the database must not be opened before the vault is unlocked.
 *
 * Two layouts gate startup:
 * - the legacy sealed container (`vault-profile.bin` + no plaintext profile) from older builds;
 * - an initialized vault: from that moment on the database is encrypted at rest with a key derived
 *   from the vault master key, so the splash page has to collect an unlock factor before the
 *   database (or its migration from the legacy nodefs cluster) can be opened. This is intentionally
 *   broader than "an encrypted snapshot exists" — after the upgrade every start requires the vault.
 */
export function isProfileSealedOnDisk(userDataDir = app.getPath('userData')): boolean {
  // An initialized vault always gates startup: the database key only exists after an unlock, and
  // with encrypted-at-rest storage the profile directory is non-empty by design (it holds the
  // encrypted snapshot). Checking the legacy container first used to misread a stale
  // `vault-profile.bin` next to an encrypted directory as "the plaintext profile is already open",
  // so startup tried to open the encrypted store without a key and initialization failed.
  if (!isVaultInitializedOnDisk(userDataDir) && existsSync(getProfileContainerPath(userDataDir))) {
    const profileRoot = getSealedProfileRoot()
    try {
      return readdirSync(profileRoot).length === 0
    } catch {
      // Missing directory means the plaintext is sealed (or never existed yet — the container check
      // above already rules out the "never existed" case for this feature).
      return true
    }
  }
  return isVaultInitializedOnDisk(userDataDir)
}

/** Current profile-sealing status for the Vault settings page. */
export function getProfileVaultStatus(): ProfileVaultStatus {
  return getProfileVaultController().status()
}

/** Logger-free marker of a skipped seal because the database is already encrypted at rest. */
const ENCRYPTED_ALREADY_AT_REST = 'encrypted-database-at-rest'

/**
 * Seal the profile before the lock screen shows. Never throws: a failure keeps the plaintext and
 * reopens the database, the caller decides whether to keep locking.
 *
 * With encrypted-at-rest storage the database directory is already ciphertext and the database must
 * stay open (in-flight AI turns / scheduled runs keep using it), so there is nothing to seal; the
 * lock path flushes a snapshot and drops the vault master key instead.
 */
export async function sealProfileForLock(): Promise<ProfileVaultResult> {
  if (isEncryptedDatabaseStorageActive()) {
    return { ok: true, action: 'skipped', reason: ENCRYPTED_ALREADY_AT_REST }
  }
  if (!isVaultInitializedOnDisk()) {
    // A device-key-only profile has no passphrase factor: sealing it would leave a container that
    // only the keystore copy can open, and the lock screen cannot require that copy. The keystore
    // protects backups/sync, not the at-rest profile, until the user creates a vault.
    return { ok: true, action: 'skipped', reason: 'no-vault-factor' }
  }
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
 *
 * With encrypted-at-rest storage the database is already ciphertext: `Database.close()` takes the
 * final snapshot during quit, so no profile container is written.
 */
export async function sealProfileForQuit(): Promise<ProfileVaultResult> {
  if (isEncryptedDatabaseStorageActive()) {
    return { ok: true, action: 'skipped', reason: ENCRYPTED_ALREADY_AT_REST }
  }
  if (!isVaultInitializedOnDisk()) {
    // No passphrase factor exists yet: the keystore copy is the only key, and sealing would turn a
    // restart into a container open that does not need (or prove) a user factor. Keep the profile
    // plaintext at rest until the user creates a vault; backups and sync are still encrypted.
    return { ok: true, action: 'skipped', reason: 'no-vault-factor' }
  }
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

/** Connects and prepares the encrypted-at-rest database (connect + migrations + workspace + snapshot). */
async function connectAndPrepareEncryptedDatabase(): Promise<void> {
  const database = await createDatabase()
  try {
    await runMigrations(database.getDatabase())
    await applyWorkspaceSettings(database.getDatabase())
    await database.flushSnapshot()
  } catch (error) {
    await database.close().catch((closeError: unknown) => {
      logger.warn('[ProfileVault] Failed to close a half-opened database:', closeError)
    })
    throw error
  }
  setDatabaseInstance(database)
}

/**
 * Offers the documented "Back up and start empty / Quit" recovery for an unusable encrypted
 * snapshot (PKG-02).
 *
 * Mirrors `windows/startup.ts` → `offerDatabaseReset` (the plaintext-cluster recovery) with the same
 * localized dialog and the same contract: **archive, never delete**. Archiving the whole database
 * directory keeps the encrypted snapshot (and any leftover legacy cluster) for inspection or
 * `scripts/recover-pglite.mjs`; the retried open then creates a fresh empty store with the vault key
 * that was already verified by the explicit unlock.
 *
 * Returns whether the caller may retry the open. "Quit" schedules the app quit and returns false.
 */
async function offerCorruptSnapshotRecovery(error: unknown): Promise<boolean> {
  const m = mainMessages().dialog
  const dbDir = getDatabaseDir()
  logger.error(
    '[Init] Encrypted database snapshot could not be opened, data directory may be corrupted: ' +
      describeSnapshotOpenFailure(error)
  )
  const { response } = await dialog.showMessageBox({
    type: 'error',
    noLink: true,
    title: m.dbStartupFailedTitle,
    message: m.dbStartupFailedMessage,
    detail: m.dbStartupFailedDetail,
    buttons: [m.dbStartupFailedReset, m.dbStartupFailedQuit],
    defaultId: 0,
    cancelId: 1
  })
  if (response !== 0) {
    // Same behaviour as the plaintext-cluster recovery: the app cannot run without a database.
    setTimeout(() => app.quit(), 300)
    return false
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupDir = `${dbDir}.corrupt-${stamp}`
  try {
    await rename(dbDir, backupDir)
    logger.warn(`[Init] Corrupt encrypted database directory archived: ${backupDir}`)
  } catch (renameErr) {
    logger.error(
      '[Init] Failed to archive corrupt encrypted database directory (may be in use by another process):',
      renameErr
    )
    // Archiving failed, so "back up and start empty" cannot keep its no-data-loss promise: quit like
    // the user declined instead of leaving the splash in a retry loop.
    setTimeout(() => app.quit(), 300)
    return false
  }
  return true
}

/**
 * Opens the encrypted-at-rest database after a successful unlock.
 *
 * The database directory is not a sealed container in this layout: it either already holds the
 * encrypted snapshot or a legacy nodefs cluster that `Database.connect()` migrates (crash-safe) on
 * open. An older build's `vault-profile.bin` is still handled first by the profile controller, so
 * upgrading users keep their data; the extracted plaintext cluster is then migrated to ciphertext.
 *
 * A snapshot that fails to authenticate after an **explicit** vault unlock is routed into the
 * documented back-up-and-start-empty recovery instead of returning a generic failure that leaves
 * the splash page with only "retry passphrase" (PKG-02).
 */
async function openEncryptedDatabaseAfterUnlock(options: {
  vaultUnlockVerified: boolean
}): Promise<ProfileVaultResult> {
  const userDataDir = app.getPath('userData')
  if (existsSync(getProfileContainerPath(userDataDir))) {
    const opened = await getProfileVaultController().openAfterUnlock()
    if (!opened.ok) return opened
  }
  if (getDatabaseRef()?.isInitialized()) {
    return { ok: true, action: 'skipped', reason: 'encrypted-database-already-open' }
  }
  let recoveryOffered = false
  for (;;) {
    try {
      await connectAndPrepareEncryptedDatabase()
      logger.info('[ProfileVault] Encrypted database opened after the vault unlock')
      return { ok: true, action: 'opened', reason: null }
    } catch (error) {
      const decision = decideSnapshotRecovery(error, {
        vaultUnlockVerified: options.vaultUnlockVerified,
        recoveryOffered
      })
      if (decision !== 'offer-recovery') throw error
      recoveryOffered = true
      const accepted = await offerCorruptSnapshotRecovery(error)
      if (!accepted) {
        return {
          ok: false,
          action: 'failed',
          reason: 'The encrypted database snapshot is corrupt and the recovery was declined'
        }
      }
    }
  }
}

/** Options for {@link openProfileAfterUnlock}. */
export interface OpenProfileAfterUnlockOptions {
  /**
   * Whether the caller verified the master key with an explicit user factor. Defaults to true
   * (the IPC unlock handler); the silent device-key auto-unlock passes false so a stale keystore
   * copy can never trigger the destructive-looking recovery offer.
   */
  vaultUnlockVerified?: boolean
}

/**
 * Open the profile after a successful unlock (lock screen code, vault passphrase/recovery/PRF or
 * the startup vault gate). Never throws.
 */
export async function openProfileAfterUnlock(
  options: OpenProfileAfterUnlockOptions = {}
): Promise<ProfileVaultResult> {
  try {
    // Encrypted storage: opening the database requires the vault key (already installed by the
    // unlock handler), and the database stays open across lock/unlock cycles, so a normal runtime
    // unlock is a no-op. Only the startup gate / legacy upgrade actually opens it here.
    if (isEncryptedDatabaseStorageActive()) {
      return await openEncryptedDatabaseAfterUnlock({
        vaultUnlockVerified: options.vaultUnlockVerified ?? true
      })
    }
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

/**
 * Startup auto-unlock through the operating-system keystore.
 *
 * The zero-setup path: a profile whose data key was provisioned into the OS keystore (or adopted
 * from the account) starts without a passphrase prompt, so backups and sync work immediately. A
 * user who enabled the lock screen has no keystore copy (the store policy removes it), so this
 * returns `false` and the normal vault gate stays armed.
 *
 * Never throws. On a failed database open the installed key and the derived database key are
 * rolled back, so the caller can park at the vault gate instead of running on a half-opened store.
 */
export async function tryAutoUnlockProfileWithDeviceKey(): Promise<boolean> {
  const vault = getVaultService(app.getPath('userData'))
  if (vault.status.state === 'unlocked') return true
  if (!(await vault.restoreDeviceKey())) return false
  if (!vault.status.initialized) {
    // No passphrase vault and no encrypted profile to open: the key is available for backups and
    // sync, which is exactly the point of provisioning it without user setup.
    return true
  }
  const hadDatabaseKey = hasDatabaseEncryptionKey()
  if (!installDatabaseEncryptionKey(vault)) {
    vault.lock()
    return false
  }
  const opened = await openProfileAfterUnlock({ vaultUnlockVerified: false })
  if (!opened.ok) {
    logger.warn(
      `[ProfileVault] Startup device-key unlock could not open the profile (${opened.reason ?? 'unknown reason'}); falling back to the vault gate`
    )
    vault.lock()
    if (!hadDatabaseKey) clearDatabaseEncryptionKey()
    return false
  }
  return true
}
