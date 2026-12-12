import * as fs from 'node:fs'
import * as path from 'node:path'
import { renameSyncWithRetry } from './shared/rename-with-retry.ts'

/**
 * Startup self-check and backup for `settings.json` (pure file operations, no electron import —
 * unit tests can run it directly).
 *
 * Background (2026-11-24): someone deleted `%APPDATA%/ryten-bench/settings.json`, so the app rebuilt
 * it with defaults on its next start: the lock screen was disabled, the default password reverted to
 * 123456, and the theme / workspace path / tray settings were all lost. The database (RytenBenchDB),
 * memory, skills and plugins were still intact; only this "application settings" file was lost.
 *
 * Two things happen here:
 * - After every settings change, atomically write the **currently effective content** to
 *   `settings.backup.json`;
 * - On startup, if settings.json is missing or not valid JSON, try to restore it from the backup;
 *   invalid files are renamed and archived, never deleted outright (so they can be inspected later).
 *
 * Note: the backup lives in the same directory under the same Windows permissions as the main file,
 * so this guards against accidental or casual deletion, but not against someone with local file
 * permissions deleting both and reading the database directly. Real confidentiality relies on OS
 * accounts / BitLocker / application-level database encryption; this layer only keeps the lock-screen
 * configuration from silently lapsing when a single file disappears (the recovery outcome is consumed
 * by the startup flow — see {@link shouldForceLockAfterSettingsRecovery}).
 */

export interface SettingsFilePaths {
  /** Current settings file */
  settings: string
  /** Most recent valid settings */
  backup: string
}

export interface SettingsRecovery {
  /** settings.json existed and was a valid JSON object at startup */
  settingsExisted: boolean
  /** Path the invalid file was renamed to (null when there was no invalid file) */
  quarantined: string | null
  /** Whether settings were restored from settings.backup.json */
  restoredFromBackup: boolean
  /** Backup file exists but is not valid JSON itself (restore failed) */
  backupInvalid: boolean
}

/** Paths of both files (tests may pass any directory; no Electron dependency) */
export function settingsFilePaths(userDataDir: string): SettingsFilePaths {
  return {
    settings: path.join(userDataDir, 'settings.json'),
    backup: path.join(userDataDir, 'settings.backup.json')
  }
}

/** Read a file and parse it into an object; returns null when missing, unreadable or not a JSON object */
export function readSettingsObject(file: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function quarantinePath(settings: string, now: number): string {
  const dir = path.dirname(settings)
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-')
  return path.join(dir, `settings.invalid-${stamp}.json`)
}

/**
 * Call before booting the store: make sure settings.json is usable.
 *
 * - Present and valid: use it as-is;
 * - Missing / invalid: restore from a valid backup if there is one; invalid files are first renamed
 *   and archived (not deleted);
 * - Restore failed: leave it missing and let the app start with defaults (the caller uses this to
 *   decide whether to enforce the lock screen).
 */
export function restoreSettingsFile(userDataDir: string, now = Date.now()): SettingsRecovery {
  const { settings, backup } = settingsFilePaths(userDataDir)
  const result: SettingsRecovery = {
    settingsExisted: false,
    quarantined: null,
    restoredFromBackup: false,
    backupInvalid: false
  }

  try {
    fs.mkdirSync(userDataDir, { recursive: true })
  } catch {
    return result
  }

  if (readSettingsObject(settings)) {
    result.settingsExisted = true
    return result
  }

  if (fs.existsSync(settings)) {
    // Invalid JSON: rename it aside so electron-store does not throw on startup, and so the evidence
    // is not simply deleted
    const target = quarantinePath(settings, now)
    try {
      fs.renameSync(settings, target)
      result.quarantined = target
    } catch {
      // Rename failed (file busy, etc.): the restore below will overwrite it; the original file is
      // still kept, nothing extra is destroyed
    }
  }

  if (!fs.existsSync(backup)) return result

  if (!readSettingsObject(backup)) {
    result.backupInvalid = true
    return result
  }

  try {
    // The backup is complete JSON, so overwrite directly (this creates the file when the invalid one
    // was renamed away)
    fs.copyFileSync(backup, settings)
    result.restoredFromBackup = true
  } catch {
    // Disk read-only / file busy: leave it missing and let the app start with defaults
  }
  return result
}

/** Runtime facts the startup flow contributes to {@link shouldForceLockAfterSettingsRecovery}. */
export interface SettingsRecoveryLockContext {
  /** Lock screen enabled according to the (possibly recovered) settings store. */
  lockEnabled: boolean
  /** An initialized vault exists on disk, so there is an unlock factor to clear the screen with. */
  vaultAvailable: boolean
}

/**
 * Whether startup must force the lock screen after settings recovery (SHELL-04).
 *
 * The security contract: deleting/corrupting the settings files must not be a way around the lock
 * screen. The normal startup lock (`lockOnStartup`) only locks when the recovered settings still say
 * the screen is enabled — which is exactly the property an attacker can destroy by deleting the
 * file. When recovery could not restore a trustworthy settings state (no valid backup) but a vault
 * exists to unlock with, startup re-enables the lock switch and puts the screen up.
 *
 * The forced lock is **persisted** on purpose (see `applySettingsRecoveryLockPolicy`): the recovered
 * preference is not trustworthy, so the safe value is written and stays active on later launches
 * until the user turns the switch off again. A launch-scoped override was rejected because it would
 * leave the persisted switch off (the settings UI would disagree with the actual state) and keeping
 * the OS-keystore copy would let the silent device-key auto-unlock open the profile behind the
 * forced screen.
 *
 * Deliberately none of these force a lock:
 * - the screen is already enabled (the normal startup lock handles it);
 * - no vault exists: the screen could not be cleared, so forcing it would strand the user
 *   (`lock/service.ts` repairs that state instead);
 * - a valid backup was restored: the backup is the authoritative state; if it says the screen is
 *   off, the user turned it off.
 *
 * Pure (no Electron) so the decision is unit-tested directly.
 */
export function shouldForceLockAfterSettingsRecovery(
  recovery: SettingsRecovery | null,
  context: SettingsRecoveryLockContext
): boolean {
  if (!recovery) return false
  if (context.lockEnabled) return false
  if (!context.vaultAvailable) return false
  if (recovery.restoredFromBackup) return false
  // Anything below means settings recovery had to intervene without a trustworthy restored state:
  // the file was missing/corrupt (quarantined) and/or the backup itself was invalid.
  return !recovery.settingsExisted || recovery.quarantined !== null || recovery.backupInvalid
}

/** Reason passed to the lock service when the settings-recovery forced lock goes up (log diagnosis). */
export const SETTINGS_RECOVERY_LOCK_REASON = 'settings-recovery'

/**
 * Result of {@link applySettingsRecoveryLockPolicy}:
 * - `forced`: the lock switch is persisted on, the screen is up, and the keystore-copy removal has
 *   settled before the promise resolves;
 * - `not-needed`: the decision says no forced lock is required (normal launch / screen already on /
 *   no unlock factor);
 * - `unavailable`: the decision wanted a lock but the lock service did not accept it (no unlock
 *   factor at write time). Nothing was persisted and the caller only logs the outcome — the app
 *   starts without a forced lock rather than showing a screen that cannot be cleared.
 */
export type SettingsRecoveryLockOutcome = 'forced' | 'not-needed' | 'unavailable'

/**
 * Side-effect ports the startup flow supplies, injected so the forced-lock policy can be tested
 * offline (the startup flow itself is Electron/DB-bound).
 */
export interface SettingsRecoveryLockPorts {
  /**
   * Persist the lock-screen switch through the lock service's normal `configureLock` path and report
   * the resulting state. Deliberately the persistent switch (not a session-only override), and
   * enabling it also starts the asynchronous removal of the OS-keystore data-key copy.
   */
  enableLock: () => { enabled: boolean }
  /** Put the lock screen up for this launch (screen phase; the at-rest phase keeps the startup ordering). */
  putScreenUp: () => void
  /** Resolves after the keystore-copy removal started by {@link enableLock} has settled. */
  awaitDeviceKeyRemoval: () => Promise<void>
}

/** Input for {@link applySettingsRecoveryLockPolicy}. */
export interface ApplySettingsRecoveryLockOptions {
  recovery: SettingsRecovery | null
  lockEnabled: boolean
  /** True when the profile has an unlock factor (the shared predicate `isVaultAvailableForLockScreen`). */
  vaultAvailable: boolean
  ports: SettingsRecoveryLockPorts
}

/**
 * Applies the SHELL-04 lock policy from the startup flow (fixed follow-up R6-N2/N3).
 *
 * Chosen forced-lock semantics: **persisted, fail-safe**. The lock-screen preference could not be
 * recovered, so the safe value is written through the same `configureLock` path the settings switch
 * uses; the screen stays enabled on later launches until the user turns it off again (turning it off
 * re-provisions the keystore copy). A launch-scoped override was rejected: it would leave the
 * persisted switch off (a settings UI that disagrees with the actual state), and keeping the
 * keystore copy would let the silent device-key auto-unlock open the profile behind the forced
 * screen.
 *
 * Ordering (R6-N3): the screen goes up immediately (privacy first), then the function awaits the
 * keystore-copy removal that enabling the screen triggered. `performInitializationTasks()` calls
 * `tryAutoUnlockProfileWithDeviceKey()` right after this resolves, so awaiting here is what keeps
 * a pending removal from racing the device-key restore.
 */
export async function applySettingsRecoveryLockPolicy(
  options: ApplySettingsRecoveryLockOptions
): Promise<SettingsRecoveryLockOutcome> {
  const { recovery, lockEnabled, vaultAvailable, ports } = options
  if (!shouldForceLockAfterSettingsRecovery(recovery, { lockEnabled, vaultAvailable })) {
    return 'not-needed'
  }
  const snapshot = ports.enableLock()
  if (!snapshot.enabled) return 'unavailable'
  ports.putScreenUp()
  await ports.awaitDeviceKeyRemoval()
  return 'forced'
}

/** Copy the currently valid settings.json into the backup file; returns success */
export function writeSettingsBackup(userDataDir: string): boolean {
  const { settings, backup } = settingsFilePaths(userDataDir)
  const raw = (() => {
    try {
      return fs.readFileSync(settings, 'utf8')
    } catch {
      return null
    }
  })()
  if (raw === null) return false
  // Validate before writing the backup: never copy truncated JSON / a corrupt file into the
  // "most recent valid settings"
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  } catch {
    return false
  }

  const temp = `${backup}.tmp`
  try {
    fs.writeFileSync(temp, raw, 'utf8')
    // On Windows, rename replaces an existing target; a same-directory rename is atomic and never
    // leaves a partial backup. A transient EPERM/EBUSY (antivirus/indexer holding the file) is
    // retried instead of dropping the backup write.
    renameSyncWithRetry(temp, backup)
    return true
  } catch {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // Ignore cleanup failures
    }
    return false
  }
}
