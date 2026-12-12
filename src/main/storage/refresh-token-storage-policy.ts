/**
 * At-rest storage policy for the Lattice refresh token (`userData/lattice-session.json`).
 *
 * The refresh token is a bearer secret: anyone holding it can mint access tokens until it is
 * rotated. It is normally persisted as `safeStorage` (OS keychain) ciphertext; the old code fell
 * back to writing it in **plaintext** whenever safeStorage was unavailable or threw — including in
 * packaged builds — and only logged a warning that called it "acceptable in development"
 * (PRIV-06 / DATA-02).
 *
 * The policy is: plaintext persistence is allowed only in development builds (`app.isPackaged` is
 * false). A shipped build fails closed — the token is not written, the previous session file is
 * removed and the user signs in again after a restart. The on-disk format is unchanged (the
 * `encrypted` flag keeps old files readable), so this only changes what a new build is willing to
 * write/read.
 *
 * Electron-free so the decision can be unit-tested under plain Node; `lattice/session.ts` supplies
 * the safeStorage result and `app.isPackaged`.
 */

/** How the refresh token should be persisted. */
export type RefreshTokenStorageDecision =
  /** safeStorage is available: persist the OS-keychain ciphertext. */
  | 'encrypt'
  /** safeStorage is unavailable/failed, but this is a development build: plaintext is tolerated. */
  | 'plaintext-development'
  /** safeStorage is unavailable/failed in a packaged build: do not persist the token at all. */
  | 'refuse'

export interface RefreshTokenStorageContext {
  /** `safeStorage.isEncryptionAvailable()` result. */
  encryptionAvailable: boolean
  /** Whether `safeStorage.encryptString` threw (availability can be true and encryption still fail). */
  encryptionFailed: boolean
  /** `app.isPackaged`: true for a shipped build, false for the development checkout. */
  packaged: boolean
}

/**
 * Decides whether a refresh token may be written to disk and in which form.
 *
 * `encrypt` is returned whenever encryption worked; the caller only reaches the decision after a
 * successful encryption or after availability/encryption failed.
 */
export function decideRefreshTokenStorage(
  context: RefreshTokenStorageContext
): RefreshTokenStorageDecision {
  if (context.encryptionAvailable && !context.encryptionFailed) return 'encrypt'
  return context.packaged ? 'refuse' : 'plaintext-development'
}

/**
 * Whether a **legacy plaintext** refresh token already on disk may still be read.
 *
 * Development builds keep accepting their own plaintext session so an existing dev login keeps
 * working; a packaged build treats a plaintext token as unusable (it must never have been written
 * by a shipped build) and requires a fresh sign-in instead of using a plaintext bearer secret.
 */
export function canReadPlaintextRefreshToken(packaged: boolean): boolean {
  return !packaged
}
