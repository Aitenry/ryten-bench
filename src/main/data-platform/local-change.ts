/**
 * Edition-neutral local-write observer hook.
 *
 * The notes write cores (`database/mapper/notes/*-transaction.ts`) run in plain Node unit tests and
 * therefore must not import `live.ts`: that module is the Electron composition root (device id file,
 * process-wide recorder). This file is the tiny hook they call instead, and `live.ts` re-exports the
 * same functions as part of the data-platform composition surface.
 *
 * Semantics
 * ---------
 * - A write core calls {@link notifyLocalChange} **after** its transaction committed and **only**
 *   when it actually appended an outbox row (`record` enabled and a row matched). A rolled-back or
 *   unrecorded write therefore never asks for a push.
 * - The listener is a scheduling hint, not part of the transaction: it is invoked outside the
 *   transaction and any listener error is swallowed so a domain write cannot fail because the sync
 *   loop misbehaved.
 * - At most one listener is registered. The connected composition
 *   (`src/main/cloud/data-platform-sync.ts`) registers `scheduler.requestPush()` and clears it when
 *   the loop stops; a pristine build registers none, so this is a no-op there.
 */

/** Called after a recorded local write has been committed. */
export type LocalChangeListener = () => void

let listener: LocalChangeListener | null = null

/** Registers the process-wide local-write listener; pass `null` to clear it. */
export function setLocalChangeListener(next: LocalChangeListener | null): void {
  listener = next
}

/**
 * Notifies the registered listener that a recorded local write committed.
 *
 * Never throws: the domain write is already durable, and the listener only requests a debounced
 * sync cycle.
 */
export function notifyLocalChange(): void {
  if (listener === null) return
  try {
    listener()
  } catch {
    // The listener is a scheduling hint; a failure here must never surface as a write failure.
  }
}
