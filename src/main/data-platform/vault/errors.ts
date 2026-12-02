/**
 * Error type shared by the vault core.
 *
 * The vault is a security boundary, so failures must be distinguishable by machine (the caller
 * decides whether to show "wrong passphrase" or "vault file is corrupt") without ever carrying
 * secret material in the message. Callers should branch on `code`; the message is for logs and
 * diagnostics only and is safe to show to the user.
 *
 * Error messages never include the passphrase, the recovery code, the master key or raw ciphertext.
 */
export type VaultErrorCode =
  /** The caller passed a value the API cannot use (missing argument, bad chunk size, ...). */
  | 'invalid-argument'
  /** The unlock factor did not authenticate: wrong passphrase / recovery code (or a tampered slot). */
  | 'invalid-factor'
  /** A key-dependent operation was attempted while the vault is locked. */
  | 'locked'
  /** The vault has not been initialised yet (no vault.json). */
  | 'not-initialized'
  /** `initialize` was called on a directory that already holds a vault. */
  | 'already-initialized'
  /** vault.json is structurally invalid. */
  | 'invalid-vault'
  /** vault.json has a format version this build does not understand. */
  | 'unsupported-version'
  /** A vault.json field is not valid/canonical base64. */
  | 'invalid-base64'
  /** vault.json does not contain a key slot needed by the requested unlock factor. */
  | 'missing-slot'
  /** The payload envelope string is malformed (version, parts, base64, lengths). */
  | 'invalid-envelope'
  /** AEAD authentication failed: wrong key, wrong AAD or tampered ciphertext. */
  | 'decryption-failed'
  /** A path is absolute, contains `..`, a symlink, or otherwise cannot be stored safely. */
  | 'unsafe-path'
  /** Two manifest entries resolve to the same path (including case-insensitive collisions). */
  | 'duplicate-path'
  /** `openProfile` target directory exists and is not empty. */
  | 'target-not-empty'
  /** The container header/index/footer is invalid or a chunk failed authentication. */
  | 'container-corrupt'
  /** A source file changed while it was being sealed. */
  | 'source-changed'
  /** An operating-system file operation failed. */
  | 'io-error'

export class VaultError extends Error {
  readonly code: VaultErrorCode

  constructor(code: VaultErrorCode, message: string) {
    super(message)
    this.name = 'VaultError'
    this.code = code
  }
}

export function isVaultError(error: unknown): error is VaultError {
  return error instanceof VaultError
}

/** Formats an unknown thrown value for a diagnostic message without exposing its stack. */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return code ? `${error.message} (${code})` : error.message
  }
  return String(error)
}
