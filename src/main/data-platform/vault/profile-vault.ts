/**
 * ProfileVaultController — the at-rest half of the vault lifecycle.
 *
 * The data platform already seals individual directories into an authenticated container
 * (`container.ts`). This controller is the missing state machine around it:
 *
 * ```
 *   unlocked app ──sealForLock()──► profile directory removed, container on disk (plaintext mode → sealed)
 *   locked app   ──openAfterUnlock()──► container extracted into the profile directory, DB reopened
 * ```
 *
 * It is deliberately Electron-free: the caller injects the profile root, the container path, a
 * `VaultService`-shaped key source, and a `ProfileHandle` that knows how to quiesce/reopen the
 * actual resources (PGlite, files). That keeps the crash-safety rules unit-testable on a temporary
 * directory without an Electron app.
 *
 * ## Crash-safety rules
 *
 * 1. **Never delete plaintext before the new container is fsynced and validated.** Sealing is
 *    atomic inside `container.ts` (write `*.sealing`, fsync, rename); the controller reads the
 *    finished container back with `verifyProfile()` (authenticating the manifest and every chunk)
 *    before touching the plaintext.
 * 2. **Never leave the app with neither source.** The plaintext directory is moved away with an
 *    atomic `rename` to a sibling `*.plaintext-*` path, so at every instant either the working
 *    directory (plaintext) or the container exists. Deletion of the renamed sibling is only
 *    cleanup.
 * 3. **Record which copy is authoritative.** A sidecar marker (`<container>.sealed.json`) is
 *    written only after a verified seal and removed after a successful open. When both copies
 *    exist (a crash between the two renames), the marker says the container is the verified
 *    snapshot; without it the plaintext directory is authoritative. A failed seal removes the
 *    marker again, so a stale container from an earlier cycle can never shadow newer plaintext.
 * 4. **Failures keep the app usable.** A failed seal keeps/reopens the plaintext profile and only
 *    records `lastError`; it never deletes data. A failed open restores the plaintext directory it
 *    moved aside (when there was one).
 *
 * The lock screen keeps the vault master key in memory (the lock screen is the convenience gate,
 * the vault is the security boundary), which is what makes a code-only unlock able to reopen the
 * profile. See `profile-vault-runtime.ts` for the Electron/DB wiring.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fsyncDirectoryBestEffort, isPathInside, writeFileAtomic } from './atomic-file.ts'
import type { SealProgress } from './container.ts'
import { describeError } from './errors.ts'

/** File name suffix of the sidecar that records a verified, authoritative container. */
export const SEALED_MARKER_SUFFIX = '.sealed.json'
/** Runtime-only directories the controller creates next to the profile root. */
const PLAINTEXT_TRASH_PREFIX = '.plaintext-'
const OPEN_STAGING_PREFIX = '.opening-'
/** Retries for the atomic plaintext rename (Windows keeps file handles briefly after PGlite closes). */
const RENAME_ATTEMPTS = 5
const RENAME_RETRY_BASE_MS = 60
const RETRYABLE_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])

/** Current at-rest state of the profile; safe to poll from IPC. */
export type ProfileVaultMode = 'plaintext' | 'sealed' | 'unsealing' | 'sealing' | 'error'

export interface ProfileVaultStatus {
  readonly mode: ProfileVaultMode
  /** English diagnostic of the last failed operation; `null` after a successful one. */
  readonly lastError: string | null
}

/** What a lifecycle operation actually did (also used for logging/tests). */
export type ProfileVaultAction = 'sealed' | 'opened' | 'skipped' | 'failed'

export interface ProfileVaultResult {
  readonly ok: boolean
  readonly action: ProfileVaultAction
  /** Stable, English diagnostic for a skip/failure; `null` on success. */
  readonly reason: string | null
}

/** Minimal logger surface; the Electron wiring passes `electron-log`. */
export interface ProfileVaultLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

/**
 * The key operations the controller needs. `VaultService` satisfies this structurally; tests may
 * wrap it to inject failures.
 */
export interface ProfileVaultKeySource {
  readonly status: { readonly state: 'uninitialized' | 'locked' | 'unlocked' }
  sealProfile(
    sourceDir: string,
    options?: { containerPath?: string; onProgress?: (progress: SealProgress) => void }
  ): Promise<{ containerPath: string; bytes: number; chunkSize: number }>
  openProfile(
    containerPath: string,
    targetDir: string
  ): Promise<{ files: number; chunks: number; totalBytes: number }>
  verifyProfile(
    containerPath: string
  ): Promise<{ files: number; chunks: number; totalBytes: number }>
}

/**
 * Port over the resources that must not be running while the directory is sealed.
 * `reopen` must be idempotent: the controller calls it whenever the profile may have been
 * quiesced (including the "no container, plaintext still on disk" recovery path).
 */
export interface ProfileHandle {
  /** Flush and close the database / open files so the directory tree is stable on disk. */
  quiesce(): Promise<void>
  /** Open the database / files again after the plaintext directory is restored. */
  reopen(): Promise<void>
}

export interface ProfileVaultOptions {
  /** Directory that holds the live profile (in production: the PGlite data directory). */
  profileRoot: string
  /** Container file; must be outside {@link profileRoot}. */
  containerPath: string
  vault: ProfileVaultKeySource
  profile: ProfileHandle
  logger?: ProfileVaultLogger
  onProgress?: (progress: SealProgress) => void
  /**
   * Read the finished container back and authenticate it before removing the plaintext.
   * Defaults to `true`; disabling it trades the "verified seal" guarantee for speed.
   */
  verifySeal?: boolean
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

/** Rename with a short retry: Windows can hold directory handles briefly after PGlite closes. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  let lastError: unknown = null
  for (let attempt = 0; attempt <= RENAME_ATTEMPTS; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      lastError = error
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (!RETRYABLE_RENAME_CODES.has(code) || attempt === RENAME_ATTEMPTS) break
      await sleep(RENAME_RETRY_BASE_MS * (attempt + 1))
    }
  }
  throw lastError
}

export class ProfileVaultController {
  readonly profileRoot: string
  readonly containerPath: string
  readonly sealedMarkerPath: string
  private readonly vault: ProfileVaultKeySource
  private readonly profile: ProfileHandle
  private readonly logger: ProfileVaultLogger | null
  private readonly onProgress: ((progress: SealProgress) => void) | undefined
  private readonly verifySeal: boolean
  private mode: ProfileVaultMode = 'plaintext'
  private lastError: string | null = null
  private busy: 'sealing' | 'unsealing' | null = null

  constructor(options: ProfileVaultOptions) {
    if (!options || typeof options !== 'object') {
      throw new TypeError('ProfileVaultController requires an options object')
    }
    if (typeof options.profileRoot !== 'string' || options.profileRoot.length === 0) {
      throw new TypeError('ProfileVaultController requires a profile root directory')
    }
    if (typeof options.containerPath !== 'string' || options.containerPath.length === 0) {
      throw new TypeError('ProfileVaultController requires a container path')
    }
    this.profileRoot = resolve(options.profileRoot)
    this.containerPath = resolve(options.containerPath)
    if (isPathInside(this.profileRoot, this.containerPath)) {
      throw new TypeError('The profile container must not be located inside the profile root')
    }
    if (!options.vault || !options.profile) {
      throw new TypeError('ProfileVaultController requires a vault key source and a profile handle')
    }
    this.vault = options.vault
    this.profile = options.profile
    this.logger = options.logger ?? null
    this.onProgress = options.onProgress
    this.verifySeal = options.verifySeal !== false
    this.sealedMarkerPath = `${this.containerPath}${SEALED_MARKER_SUFFIX}`
    this.refreshIdleMode()
  }

  /** Current mode plus the last diagnostic; no I/O, safe to call from an IPC handler. */
  status(): ProfileVaultStatus {
    return { mode: this.mode, lastError: this.lastError }
  }

  /** True when the plaintext profile is currently sealed into its container. */
  isSealed(): boolean {
    return existsSync(this.containerPath) && !this.hasPlaintextSync()
  }

  /**
   * Seal the profile for the lock screen / idle auto-lock.
   *
   * No-op when the vault is uninitialized or locked (no key is available to seal with) or when the
   * profile is already closed. On failure the plaintext profile is kept, the database is reopened
   * and `status().lastError` is set; the app stays usable.
   */
  async sealForLock(): Promise<ProfileVaultResult> {
    return this.seal(true)
  }

  /**
   * Seal the profile for application quit. Same guarantees as {@link sealForLock}, but on failure
   * the profile is not reopened (the process is about to exit).
   */
  async sealForQuit(): Promise<ProfileVaultResult> {
    return this.seal(false)
  }

  /**
   * Re-open the profile after a successful unlock.
   *
   * - container present + plaintext absent/empty → extract the container, reopen the profile;
   * - both present (crash between the two seal renames) → the container is authoritative only when
   *   the sealed marker is present **and** the container authenticates; otherwise the plaintext is
   *   kept and reopened;
   * - no container → the profile is normally already open; `reopen()` is called anyway so a
   *   previous failed/partial seal cannot leave the database closed.
   */
  async openAfterUnlock(): Promise<ProfileVaultResult> {
    if (this.busy) return this.fail('Profile operation already in progress')
    if (this.vault.status.state !== 'unlocked') {
      this.refreshIdleMode()
      return this.skip('vault-not-unlocked')
    }

    this.busy = 'unsealing'
    try {
      await this.cleanupStaleDirectories()
      const container = await this.containerExists()
      const rootState = await this.rootState()

      if (!container) {
        return await this.openWithoutContainer(rootState)
      }

      if (rootState === 'present') {
        return await this.openWhenBothExist()
      }

      // Only the container exists (normal sealed startup, or a crash after the plaintext rename).
      this.mode = 'unsealing'
      let opened
      try {
        opened = await this.vault.openProfile(this.containerPath, this.profileRoot)
      } catch (error) {
        return this.failWithMode(
          `Failed to open the sealed profile: ${describeError(error)}`,
          'open-failed'
        )
      }
      this.log(
        'info',
        `[ProfileVault] Opened the sealed profile (${opened.files} files, ${opened.totalBytes} bytes)`
      )
      const reopened = await this.tryReopen()
      if (!reopened)
        return this.failWithMode(this.lastError ?? 'Profile reopen failed', 'reopen-failed')
      await this.clearSealedStateAfterOpen()
      this.mode = 'plaintext'
      this.lastError = null
      return { ok: true, action: 'opened', reason: null }
    } finally {
      this.busy = null
    }
  }

  private async openWithoutContainer(
    rootState: 'missing' | 'empty' | 'present'
  ): Promise<ProfileVaultResult> {
    if (rootState === 'missing') {
      this.mode = 'error'
      const message =
        'Neither the plaintext profile nor the sealed container exists; the profile cannot be reopened'
      this.lastError = message
      this.log('error', `[ProfileVault] ${message}`)
      return { ok: false, action: 'failed', reason: 'neither-source' }
    }
    // The profile may have been quiesced by a failed/partial seal: reopen it idempotently.
    const reopened = await this.tryReopen()
    if (!reopened)
      return this.failWithMode(this.lastError ?? 'Profile reopen failed', 'reopen-failed')
    this.mode = 'plaintext'
    return { ok: true, action: 'skipped', reason: 'no-sealed-container' }
  }

  private async openWhenBothExist(): Promise<ProfileVaultResult> {
    if (!(await this.markerExists())) {
      // No verified-seal attestation: the plaintext directory is the live copy (for example after a
      // failed seal kept it while an older container was left on disk). Never replace it with a
      // snapshot we cannot prove to be the newest.
      this.log(
        'info',
        '[ProfileVault] Both the container and the plaintext profile exist without a sealed marker; keeping the plaintext'
      )
      const reopened = await this.tryReopen()
      if (!reopened) {
        return this.failWithMode(this.lastError ?? 'Profile reopen failed', 'reopen-failed')
      }
      this.mode = 'plaintext'
      return { ok: true, action: 'skipped', reason: 'plaintext-authoritative' }
    }

    this.mode = 'unsealing'
    try {
      await this.vault.verifyProfile(this.containerPath)
    } catch (error) {
      const message = `The sealed container failed verification: ${describeError(error)}`
      this.lastError = message
      this.log('warn', `[ProfileVault] ${message}; keeping the plaintext profile`)
      // Drop the attestation so the next unlock/open does not retry a container we cannot trust;
      // the plaintext copy is authoritative from now on.
      await this.removeSealedMarker()
      const reopened = await this.tryReopen()
      if (!reopened)
        return this.failWithMode(this.lastError ?? 'Profile reopen failed', 'reopen-failed')
      this.mode = 'plaintext'
      return { ok: true, action: 'skipped', reason: 'container-verification-failed' }
    }

    // The container is the verified snapshot: move the (older) plaintext aside atomically, then
    // extract. If extraction fails, put the plaintext back — the app must never lose its source.
    const trash = this.plaintextTrashPath()
    try {
      await renameWithRetry(this.profileRoot, trash)
    } catch (error) {
      return this.failWithMode(
        `Failed to move the plaintext profile aside: ${describeError(error)}`,
        'plaintext-move-failed'
      )
    }
    let opened
    try {
      opened = await this.vault.openProfile(this.containerPath, this.profileRoot)
    } catch (error) {
      await this.restorePlaintext(trash)
      return this.failWithMode(
        `Failed to open the sealed profile: ${describeError(error)}`,
        'open-failed'
      )
    }
    this.log(
      'info',
      `[ProfileVault] Recovered the sealed profile over the leftover plaintext (${opened.files} files)`
    )
    const reopened = await this.tryReopen()
    if (!reopened)
      return this.failWithMode(this.lastError ?? 'Profile reopen failed', 'reopen-failed')
    await this.clearSealedStateAfterOpen()
    await this.removeTrash(trash)
    this.mode = 'plaintext'
    this.lastError = null
    return { ok: true, action: 'opened', reason: null }
  }

  private async seal(reopenOnFailure: boolean): Promise<ProfileVaultResult> {
    if (this.busy) return this.fail('Profile operation already in progress')
    if (this.vault.status.state !== 'unlocked') {
      this.refreshIdleMode()
      return this.skip('vault-not-unlocked')
    }
    const rootState = await this.rootState()
    if (rootState !== 'present') {
      this.refreshIdleMode()
      return this.skip(rootState === 'missing' ? 'profile-not-open' : 'plaintext-empty')
    }

    this.busy = 'sealing'
    this.mode = 'sealing'
    this.lastError = null
    let markerWritten = false
    try {
      await this.cleanupStaleDirectories()
      // 1. Flush/close the database so the directory tree is stable and consistent on disk.
      await this.profile.quiesce()
      // 2. Seal atomically (previous container stays intact on failure) and fsync inside container.
      const sealed = await this.vault.sealProfile(this.profileRoot, {
        containerPath: this.containerPath,
        onProgress: this.onProgress
      })
      // 3. Read the finished container back: never delete plaintext for an unverified seal.
      if (this.verifySeal) await this.vault.verifyProfile(sealed.containerPath)
      // 4. Record that the container is now the authoritative snapshot (crash recovery marker).
      await this.writeSealedMarker()
      markerWritten = true
      // 5. Move the plaintext out of the working path (atomic rename), then clean it up.
      const trash = this.plaintextTrashPath()
      await renameWithRetry(this.profileRoot, trash)
      await fsyncDirectoryBestEffort(dirname(this.profileRoot))
      await this.removeTrash(trash)
      this.mode = 'sealed'
      this.lastError = null
      this.log(
        'info',
        `[ProfileVault] Profile sealed (${sealed.bytes} container bytes); plaintext directory removed`
      )
      return { ok: true, action: 'sealed', reason: null }
    } catch (error) {
      const message = describeError(error)
      // The plaintext directory is either untouched or (only after a successful verified seal) still
      // on disk at its working path until the final rename. A failure never leaves us without a
      // source: drop the marker so the plaintext stays authoritative for the next open.
      if (markerWritten) await this.removeSealedMarker()
      this.lastError = `Profile sealing failed: ${message}`
      this.log('error', `[ProfileVault] ${this.lastError}`)
      if (reopenOnFailure) {
        try {
          await this.profile.reopen()
        } catch (reopenError) {
          this.lastError = `${this.lastError}; the profile could not be reopened: ${describeError(reopenError)}`
          this.log('error', `[ProfileVault] ${this.lastError}`)
        }
      }
      this.mode = 'error'
      return { ok: false, action: 'failed', reason: message }
    } finally {
      this.busy = null
    }
  }

  // ── filesystem helpers ──────────────────────────────────────────────────────────────────────

  /** Mode inference for a controller that is not currently operating. */
  private refreshIdleMode(): void {
    if (this.busy) return
    const container = existsSync(this.containerPath)
    this.mode = container && !this.hasPlaintextSync() ? 'sealed' : 'plaintext'
  }

  private hasPlaintextSync(): boolean {
    try {
      const info = statSync(this.profileRoot)
      if (!info.isDirectory()) return true
      return readdirSync(this.profileRoot).length > 0
    } catch {
      return false
    }
  }

  private async rootState(): Promise<'missing' | 'empty' | 'present'> {
    let info
    try {
      info = await stat(this.profileRoot)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
      throw error
    }
    if (!info.isDirectory()) return 'present'
    const entries = await readdir(this.profileRoot)
    return entries.length === 0 ? 'empty' : 'present'
  }

  private async containerExists(): Promise<boolean> {
    try {
      return (await stat(this.containerPath)).isFile()
    } catch {
      return false
    }
  }

  private async markerExists(): Promise<boolean> {
    try {
      return (await stat(this.sealedMarkerPath)).isFile()
    } catch {
      return false
    }
  }

  private async writeSealedMarker(): Promise<void> {
    const body = JSON.stringify(
      {
        version: 1,
        container: basename(this.containerPath),
        sealedAt: new Date().toISOString()
      },
      null,
      2
    )
    await writeFileAtomic(this.sealedMarkerPath, `${body}\n`)
  }

  private async removeSealedMarker(): Promise<boolean> {
    for (let attempt = 0; attempt <= RENAME_ATTEMPTS; attempt += 1) {
      try {
        await rm(this.sealedMarkerPath, { force: true })
        return true
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? ''
        if (!RETRYABLE_RENAME_CODES.has(code) || attempt === RENAME_ATTEMPTS) {
          this.log(
            'warn',
            `[ProfileVault] Failed to remove the sealed marker: ${describeError(error)}`
          )
          return false
        }
        await sleep(RENAME_RETRY_BASE_MS * (attempt + 1))
      }
    }
    return false
  }

  /**
   * Leaves the "sealed" state after a successful open.
   *
   * The marker records that the container is authoritative. If it cannot be removed (a file lock is
   * plausible on Windows), leaving it behind would make a *later* open prefer the now-stale
   * container over newer plaintext. As a fallback, retire the container itself so the plaintext
   * stays the only source; both copies are known to be present and equal at this point, so this
   * cannot lose data.
   */
  private async clearSealedStateAfterOpen(): Promise<void> {
    if (await this.removeSealedMarker()) return
    const retired = `${this.containerPath}.stale-${process.pid}-${randomBytes(6).toString('hex')}`
    try {
      await renameWithRetry(this.containerPath, retired)
      this.log(
        'warn',
        `[ProfileVault] Retired the container as ${basename(retired)} because the sealed marker could not be removed`
      )
    } catch (error) {
      this.log(
        'error',
        `[ProfileVault] Could not clear the sealed state (marker or container): ${describeError(error)}`
      )
    }
  }

  private plaintextTrashPath(): string {
    return join(
      dirname(this.profileRoot),
      `${basename(this.profileRoot)}${PLAINTEXT_TRASH_PREFIX}${process.pid}-${randomBytes(6).toString('hex')}`
    )
  }

  private async restorePlaintext(trash: string): Promise<void> {
    try {
      await renameWithRetry(trash, this.profileRoot)
      this.log(
        'info',
        '[ProfileVault] Restored the plaintext profile after a failed container open'
      )
    } catch (error) {
      this.log(
        'error',
        `[ProfileVault] Failed to restore the plaintext profile from ${trash}: ${describeError(error)}`
      )
    }
  }

  private async removeTrash(trash: string): Promise<void> {
    try {
      await rm(trash, { recursive: true, force: true })
    } catch (error) {
      // The container is verified and the working path no longer holds plaintext; a leftover
      // sibling is a confidentiality concern only, not a data-loss risk. It is retried by the next
      // seal/open (`cleanupStaleDirectories`).
      this.log(
        'warn',
        `[ProfileVault] Failed to delete the moved plaintext directory ${trash}: ${describeError(error)}`
      )
    }
  }

  /** Remove leftovers from a crashed seal/open next to the profile root (never touches the root). */
  private async cleanupStaleDirectories(): Promise<void> {
    let entries: string[]
    try {
      entries = await readdir(dirname(this.profileRoot))
    } catch {
      return
    }
    const base = basename(this.profileRoot)
    for (const name of entries) {
      if (
        !name.startsWith(`${base}${PLAINTEXT_TRASH_PREFIX}`) &&
        !name.startsWith(`${base}${OPEN_STAGING_PREFIX}`)
      ) {
        continue
      }
      const target = join(dirname(this.profileRoot), name)
      try {
        await rm(target, { recursive: true, force: true })
        this.log('info', `[ProfileVault] Removed a stale profile artifact: ${name}`)
      } catch (error) {
        this.log('warn', `[ProfileVault] Failed to remove ${target}: ${describeError(error)}`)
      }
    }
  }

  private async tryReopen(): Promise<boolean> {
    try {
      await this.profile.reopen()
      return true
    } catch (error) {
      this.lastError = `Profile reopen failed: ${describeError(error)}`
      this.log('error', `[ProfileVault] ${this.lastError}`)
      return false
    }
  }

  private skip(reason: string): ProfileVaultResult {
    return { ok: true, action: 'skipped', reason }
  }

  private fail(reason: string): ProfileVaultResult {
    this.mode = 'error'
    this.lastError = reason
    this.log('error', `[ProfileVault] ${reason}`)
    return { ok: false, action: 'failed', reason }
  }

  private failWithMode(message: string, reason: string): ProfileVaultResult {
    this.mode = 'error'
    this.lastError = message
    this.log('error', `[ProfileVault] ${message}`)
    return { ok: false, action: 'failed', reason }
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.logger?.[level](message)
  }
}
