/**
 * Process-wide account/key identity conflict state.
 *
 * A device can end up with a local data key that differs from the account's escrowed key (an older
 * build created a vault independently, or a second machine generated a key before signing in).
 * Pushing with that key would make the already-synced data unreadable everywhere else, so the sync
 * loop treats the conflict as a hard stop and the UI explains it. This module is the single place
 * that records the state; the cloud wiring sets it, the sync transport and status readers consult
 * it, and no key material is stored here.
 */
let conflictMessage: string | null = null

/** Records (or clears, with `null`) the current account key conflict. */
export function setAccountKeyConflict(message: string | null): void {
  conflictMessage = message && message.length > 0 ? message : null
}

/** The current conflict diagnostic, or `null` when this device's key matches the account. */
export function getAccountKeyConflict(): string | null {
  return conflictMessage
}

/** True while syncing must stay paused because the encryption identity does not match. */
export function hasAccountKeyConflict(): boolean {
  return conflictMessage !== null
}
