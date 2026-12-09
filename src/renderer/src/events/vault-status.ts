/**
 * Renderer-side broadcast for vault state transitions.
 *
 * The vault state (uninitialized / locked / unlocked) is read from the main process, and several
 * independent surfaces show it (the shell activity dock, the System data page, the lock screen).
 * The main process has no push channel for it, so a surface that changes the state announces the
 * change here and interested readers refetch the snapshot. Without this the shell footer kept
 * saying "Not set"/"Locked" after the user created the vault or unlocked the screen.
 */

const EVENT = 'rytenbench:vault-status-changed'

/** Announce that the caller changed the vault state (created, restored, locked, unlocked). */
export function notifyVaultStatusChanged(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(EVENT))
}

/** Subscribe to vault-state announcements. Returns an unsubscribe function. */
export function subscribeVaultStatusChanged(listener: () => void): () => void {
  window.addEventListener(EVENT, listener)
  return () => window.removeEventListener(EVENT, listener)
}
