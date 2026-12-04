/**
 * Electron composition of the device key store.
 *
 * Wraps the data key with the operating system keystore through `safeStorage` (DPAPI on Windows,
 * Keychain on macOS, libsecret on Linux) and persists only that ciphertext. The plaintext key is
 * never written to disk, logged or sent to the renderer.
 *
 * Persistence policy: an enabled lock screen means the keystore copy must not exist, otherwise a
 * restart would unlock the profile without the passphrase and the lock would be cosmetic. The store
 * therefore reports `available = false` (and `load` returns nothing) while the lock screen is on;
 * enabling the lock deletes the copy (see `ipc/lock.ts`).
 *
 * This module is installed once from `registerCoreIpc()`, before any vault service is constructed.
 */
import { safeStorage } from 'electron'
import logger from 'electron-log'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { settingsStore } from '../../context.ts'
import { writeFileAtomic } from './atomic-file.ts'
import {
  DEVICE_KEY_FILE_NAME,
  keyIdOf,
  parseDeviceKeyFile,
  serializeDeviceKeyFile,
  type DeviceKeyStore
} from './device-key.ts'
import { MASTER_KEY_BYTES } from './encoding.ts'
import { installDeviceKeyStoreFactory } from './runtime.ts'

/** Settings section that owns the lock-screen switch (`General` settings → shared store). */
const LOCK_SETTINGS_SECTION = 'lock'

function isLockScreenEnabled(): boolean {
  try {
    const section = settingsStore.get(LOCK_SETTINGS_SECTION)
    return (
      !!section &&
      typeof section === 'object' &&
      !Array.isArray(section) &&
      (section as Record<string, unknown>)['view'] === true
    )
  } catch {
    // A settings read failure must not silently weaken the lock: treat it as enabled.
    return true
  }
}

function isKeystoreUsable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

class SafeStorageDeviceKeyStore implements DeviceKeyStore {
  private readonly filePath: string
  private readonly vaultFile: string

  constructor(vaultDir: string) {
    this.filePath = join(vaultDir, DEVICE_KEY_FILE_NAME)
    this.vaultFile = join(vaultDir, 'vault.json')
  }

  /**
   * A keystore copy is disabled only while the lock screen is **enforceable**: the switch is on and
   * a vault actually exists to unlock with. A settings file that still says `view: true` after the
   * vault was removed (stale state seen in the field) must not block the zero-setup key, or the
   * profile ends up with no key at all and both backups and sync stay dead.
   */
  get available(): boolean {
    if (!isKeystoreUsable()) return false
    if (!isLockScreenEnabled()) return true
    return !existsSync(this.vaultFile)
  }

  async load(): Promise<Buffer | null> {
    if (!this.available) return null
    let text: string
    try {
      text = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn('[Vault] Failed to read the device key copy:', error)
      }
      return null
    }
    let keyId: string
    let wrapped: string
    try {
      const file = parseDeviceKeyFile(text)
      keyId = file.keyId
      wrapped = file.wrapped
    } catch (error) {
      logger.warn('[Vault] Ignoring an invalid device key copy:', error)
      return null
    }
    try {
      const key = Buffer.from(
        safeStorage.decryptString(Buffer.from(wrapped, 'base64')),
        'base64'
      )
      if (key.length !== MASTER_KEY_BYTES || keyIdOf(key) !== keyId) {
        key.fill(0)
        logger.warn('[Vault] The device key copy does not match its recorded id; ignoring it')
        return null
      }
      return key
    } catch (error) {
      logger.warn('[Vault] Failed to decrypt the device key copy:', error)
      return null
    }
  }

  async save(key: Buffer): Promise<void> {
    if (!this.available) {
      key.fill(0)
      return
    }
    try {
      const wrapped = safeStorage.encryptString(key.toString('base64')).toString('base64')
      const text = serializeDeviceKeyFile({
        keyId: keyIdOf(key),
        wrapped,
        createdAt: new Date().toISOString()
      })
      await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
      await writeFileAtomic(this.filePath, text)
    } catch (error) {
      logger.warn('[Vault] Failed to persist the device key copy:', error)
    } finally {
      key.fill(0)
    }
  }

  async clear(): Promise<void> {
    try {
      await rm(this.filePath, { force: true })
    } catch (error) {
      logger.warn('[Vault] Failed to remove the device key copy:', error)
    }
  }
}

/**
 * Installs the `safeStorage` factory for the process-wide vault service.
 *
 * Idempotent: a second call replaces the factory, which is only useful in tests. Called from
 * `registerCoreIpc()` before any IPC handler can touch the vault.
 */
export function installDeviceKeyCustody(): void {
  installDeviceKeyStoreFactory((vaultDir) => new SafeStorageDeviceKeyStore(vaultDir))
}
