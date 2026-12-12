/**
 * Renderer-side classification of the connected sync availability snapshot (GUI-C-01).
 *
 * The main process publishes one boolean plus a free-form English reason for every state where
 * cloud sync is not running. That conflates three very different situations in the UI:
 * - the account server does not support the data API at all (nothing the user can do locally);
 * - the loop is temporarily paused (database swap, account switch, signed out, key conflict) and
 *   resumes by itself;
 * - an unexpected start failure.
 *
 * Showing "Not supported" plus the raw English internal string for the paused cases is what the QA
 * lane reported. This module maps the known reasons to small codes and i18n keys, so the panel can
 * render a localized, actionable state. It is pure (no React / IPC) and covered by
 * `tests/sync-availability.test.mts`.
 *
 * Coupling note: the reason strings originate in `src/main/cloud/data-platform-sync.ts` and
 * `src/main/data-platform/app/sync-loop-runtime.ts`. The renderer must not import main modules
 * (layer boundary) and this fix deliberately leaves the main-process wording untouched, so the
 * known reason texts are matched here; unknown reasons fall back to the generic paused state
 * instead of leaking an internal English string into the UI.
 */
import type { SyncAvailabilityDto } from '@shared/data-platform/api'

/**
 * `/v1/data` contract version this build understands. Mirrors `DATA_API_VERSION` in
 * `src/main/data-platform/adapters/cloud/lattice-transport.ts` (not importable across the
 * renderer→main boundary).
 */
export const REQUIRED_DATA_API_VERSION = 1

/** Stable pause causes the renderer can explain in the user's language. */
export type SyncPauseReasonCode =
  | 'signedOut'
  | 'databaseReplacing'
  | 'accountChanged'
  | 'accountSwitching'
  | 'keyConflict'
  | 'unknown'

/** Classified availability: supported / unsupported (old server) / paused for a known cause. */
export type SyncAvailabilityState =
  | { readonly kind: 'supported'; readonly dataApiVersion: number }
  | { readonly kind: 'unsupported'; readonly dataApiVersion: number }
  | { readonly kind: 'paused'; readonly reason: SyncPauseReasonCode }

/** Main-process reason for a server that predates the data API. */
const UNSUPPORTED_REASON = 'The account server does not support the data API'

/**
 * Known main-process reasons, mapped to the pause cause they describe (exact match first).
 *
 * `Not signed in` is the initial availability before a session exists; `Signed out` is recorded by
 * the loop runtime when the session ends. Both mean the same thing to the user.
 */
const PAUSED_REASON_CODES: ReadonlyMap<string, SyncPauseReasonCode> = new Map([
  ['Not signed in', 'signedOut'],
  ['Signed out', 'signedOut'],
  ['The database is being replaced', 'databaseReplacing'],
  ['Database instance changed', 'databaseReplacing'],
  ['Account changed', 'accountChanged'],
  ['The account data space is switching', 'accountSwitching'],
  ['The local data key conflicts with the account', 'keyConflict']
])

/** i18n key of the explanation line for each pause cause. */
const PAUSE_REASON_I18N_KEYS: Readonly<Record<SyncPauseReasonCode, string>> = {
  signedOut: 'data.sync.dataApiPausedSignedOut',
  databaseReplacing: 'data.sync.dataApiPausedDatabaseReplacing',
  accountChanged: 'data.sync.dataApiPausedAccountChanged',
  accountSwitching: 'data.sync.dataApiPausedAccountSwitching',
  keyConflict: 'data.sync.dataApiPausedKeyConflict',
  unknown: 'data.sync.dataApiPausedUnknown'
}

/** i18n key of the control label shown while sync is paused for any reason. */
export const SYNC_PAUSED_LABEL_KEY = 'data.sync.dataApiPaused'

/** A free-form conflict message from the vault escrow can replace the default conflict text. */
function isKeyConflictReason(reason: string): boolean {
  return /key conflict|conflicts with the account/i.test(reason)
}

/**
 * Classifies the availability snapshot. Returns `null` for `null` input: a pristine build has no
 * sync runtime, and the row is not rendered at all in that case.
 */
export function classifySyncAvailability(
  availability: SyncAvailabilityDto | null
): SyncAvailabilityState | null {
  if (!availability) return null
  if (availability.enabled) {
    return { kind: 'supported', dataApiVersion: availability.dataApiVersion }
  }
  const reason = (availability.reason ?? '').trim()
  const known = reason === '' ? undefined : PAUSED_REASON_CODES.get(reason)
  if (known) return { kind: 'paused', reason: known }
  if (isKeyConflictReason(reason)) return { kind: 'paused', reason: 'keyConflict' }
  // "Not supported" is only honest when the server advertised an older data API; an arbitrary
  // start failure with version 0 is a temporary pause, not a missing capability.
  if (reason === UNSUPPORTED_REASON && availability.dataApiVersion < REQUIRED_DATA_API_VERSION) {
    return { kind: 'unsupported', dataApiVersion: availability.dataApiVersion }
  }
  return { kind: 'paused', reason: 'unknown' }
}

/** i18n key of the localized explanation for a classified pause cause. */
export function syncPauseReasonI18nKey(reason: SyncPauseReasonCode): string {
  return PAUSE_REASON_I18N_KEYS[reason]
}
