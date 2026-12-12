/**
 * Recovery routing for an encrypted-at-rest database snapshot that cannot be opened after a
 * successful vault unlock (PKG-02).
 *
 * The documented failure recovery ("back up and start empty" / quit) is triggered by
 * `windows/startup.ts` around the PGlite-open step. In the encrypted-at-rest layout the snapshot is
 * authenticated **while unsealing the profile** (`EncryptedSnapshotFile.read` →
 * `openProfileAfterUnlock`), i.e. before/outside that catch: a truncated snapshot surfaced as
 * "the vault unlocked but the profile could not be opened" and left the user on the vault splash
 * with no way forward, no archive and no dialog.
 *
 * This module is the Electron-free decision half: it classifies the failure (only an authenticated
 * vault may conclude "the snapshot is corrupt") and decides whether the startup recovery dialog may
 * be offered. The runtime half (archive + dialog) lives in
 * `data-platform/vault/profile-vault-runtime.ts`.
 */
import { VaultError } from './errors.ts'

/** Classification of a failure raised while opening the encrypted database. */
export type SnapshotOpenFailureKind = 'corrupt-encrypted-snapshot' | 'other'

/**
 * `VaultError` codes thrown by `EncryptedPGlite.open` / `EncryptedSnapshotFile.read` when the
 * snapshot file itself is unusable. `not-initialized` (fresh profile) is a normal state, not an
 * error; `io-error` / `invalid-argument` / `locked` are not corruption.
 */
const CORRUPT_SNAPSHOT_ERROR_CODES: ReadonlySet<string> = new Set([
  'decryption-failed',
  'container-corrupt',
  'invalid-envelope'
])

/**
 * Fallback message markers, used when the error crosses a boundary that loses the `VaultError`
 * class (for example an Electron IPC/cross-realm error). They match only messages that can only be
 * produced by reading this snapshot, never a generic database failure.
 */
const CORRUPT_SNAPSHOT_MESSAGE_MARKERS: readonly RegExp[] = [
  /Payload authentication failed/i,
  /PGlite snapshot is truncated/i,
  /PGlite snapshot envelope is malformed/i,
  /PGlite snapshot has an empty payload/i,
  /decrypted PGlite snapshot could not be loaded/i,
  /decrypted PGlite snapshot is too small/i
]

/** Walks the error + `cause` chain (the real PGlite/vault cause can be wrapped). */
function errorChain(error: unknown, maxDepth = 5): unknown[] {
  const chain: unknown[] = []
  let current: unknown = error
  for (let depth = 0; depth < maxDepth && current !== undefined && current !== null; depth += 1) {
    chain.push(current)
    current = (current as { cause?: unknown }).cause
  }
  return chain
}

/**
 * Classifies a failure raised while opening the encrypted database.
 *
 * Only errors produced by authenticating/loading the encrypted snapshot are `corrupt-encrypted-snapshot`;
 * a `decryption-failed` here means the AEAD envelope did not authenticate even though the vault
 * factor was already verified (truncated/tampered snapshot, or a snapshot written by another
 * master key), which is exactly the documented back-up-and-start-empty case.
 */
export function classifySnapshotOpenFailure(error: unknown): SnapshotOpenFailureKind {
  for (const entry of errorChain(error)) {
    if (entry instanceof VaultError && CORRUPT_SNAPSHOT_ERROR_CODES.has(entry.code)) {
      return 'corrupt-encrypted-snapshot'
    }
    if (entry instanceof Error) {
      for (const marker of CORRUPT_SNAPSHOT_MESSAGE_MARKERS) {
        if (marker.test(entry.message)) return 'corrupt-encrypted-snapshot'
      }
    }
  }
  return 'other'
}

/** Runtime facts the caller contributes to the recovery decision. */
export interface SnapshotRecoveryContext {
  /**
   * True when the failure happened after an **explicit user unlock** verified the master key.
   *
   * A silent device-key auto-unlock cannot prove that the key in the OS keystore is the current
   * one (the keystore copy can be stale after a re-key), so it must fall back to the vault gate
   * instead of offering to archive the user's data.
   */
  readonly vaultUnlockVerified: boolean
  /** Recovery was already offered once in this open flow; never loop the dialog. */
  readonly recoveryOffered: boolean
}

export type SnapshotRecoveryDecision = 'offer-recovery' | 'fail'

/**
 * Decides whether the documented "back up and start empty" recovery may be offered for an open
 * failure, or whether the failure must surface as-is.
 */
export function decideSnapshotRecovery(
  error: unknown,
  context: SnapshotRecoveryContext
): SnapshotRecoveryDecision {
  if (context.recoveryOffered) return 'fail'
  if (!context.vaultUnlockVerified) return 'fail'
  return classifySnapshotOpenFailure(error) === 'corrupt-encrypted-snapshot'
    ? 'offer-recovery'
    : 'fail'
}

/**
 * Human-readable, secret-free description of an open failure for the log (the dialog itself uses
 * static localized copy; the raw chain is only written to `main.log`).
 */
export function describeSnapshotOpenFailure(error: unknown): string {
  const parts: string[] = []
  for (const entry of errorChain(error)) {
    if (entry instanceof Error) parts.push(`${entry.name}: ${entry.message}`)
    else parts.push(String(entry))
  }
  return parts.length > 0 ? parts.join(' ← ') : String(error)
}
