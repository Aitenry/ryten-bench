/**
 * Error type for the local backup store.
 *
 * Backup failures are a security and data-integrity boundary, so callers must be able to branch on
 * a stable machine-readable code instead of matching English text. The message is safe for logs and
 * diagnostics: it never contains payload bytes, key material or ciphertext.
 *
 * The important distinctions:
 * - `vault-locked` — the caller must unlock the vault; no backup operation can proceed without the
 *   key, and this is not a backup defect;
 * - `backup-not-found` / `backup-invalid` — the backup directory is absent or its encrypted
 *   manifest cannot be read/validated (the catalog reports such backups as invalid, it does not
 *   throw for the whole list);
 * - `unsafe-path` — a manifest contains an id that could escape the backup store (path traversal);
 * - `chunk-missing` / `chunk-corrupt` / `chunk-auth-failed` / `chunk-hash-mismatch` — a chunk file
 *   is missing, structurally broken, fails AEAD authentication, or decrypts to bytes whose sha256
 *   does not match the content address. Restore and verify fail closed on all of them.
 */
export type BackupErrorCode =
  /** The caller passed input the backup store cannot use. */
  | 'invalid-argument'
  /** A key-dependent operation was attempted while the vault is locked. */
  | 'vault-locked'
  /** The requested backup directory does not exist. */
  | 'backup-not-found'
  /** A backup directory exists but its manifest is missing, unreadable or structurally invalid. */
  | 'backup-invalid'
  /** The backup manifest declares a format version this build does not understand. */
  | 'unsupported-version'
  /** The manifest's recorded sizes do not match the chunk files actually stored. */
  | 'manifest-mismatch'
  /** A manifest id would traverse outside the backup store or is not a single safe path segment. */
  | 'unsafe-path'
  /** The backup id generated internally is already in use (extremely unlikely with random ids). */
  | 'backup-exists'
  /** A chunk file referenced by the manifest is missing from the chunk store. */
  | 'chunk-missing'
  /** A chunk file is structurally malformed (not a valid backup chunk envelope). */
  | 'chunk-corrupt'
  /** A chunk file failed AES-256-GCM authentication (wrong key, wrong AAD or tampering). */
  | 'chunk-auth-failed'
  /** A chunk decrypted successfully but its plaintext sha256 does not match its content address. */
  | 'chunk-hash-mismatch'
  /** Deleting a pinned backup was refused; unpin it or pass `keepPinned: false`. */
  | 'pinned'
  /** An operating-system file operation failed. */
  | 'io-error'

export class BackupError extends Error {
  readonly code: BackupErrorCode

  constructor(code: BackupErrorCode, message: string) {
    super(message)
    this.name = 'BackupError'
    this.code = code
  }
}

export function isBackupError(error: unknown): error is BackupError {
  return error instanceof BackupError
}

/** Formats an unknown thrown value for a diagnostic message without exposing its stack. */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return code ? `${error.message} (${code})` : error.message
  }
  return String(error)
}

/** Serialisable error summary stored in list entries for backups that cannot be read. */
export interface BackupErrorInfo {
  readonly code: BackupErrorCode | 'unknown'
  readonly message: string
}

/** Converts any thrown value into the `{ code, message }` shape used by the backup catalog. */
export function toBackupErrorInfo(error: unknown): BackupErrorInfo {
  if (isBackupError(error)) return { code: error.code, message: error.message }
  return { code: 'unknown', message: describeError(error) }
}
