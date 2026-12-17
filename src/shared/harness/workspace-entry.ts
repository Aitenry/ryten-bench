/**
 * Shared contract and name rules for workspace explorer entry operations.
 *
 * The main process owns the actual filesystem work, while the explorer validates the same names
 * locally (for inline editing) and maps the typed result codes to localized messages. Keeping the
 * union and validation here prevents the two sides from drifting.
 */

export type WorkspaceEntryKind = 'file' | 'directory'

/** Why a proposed entry name was rejected. */
export type WorkspaceEntryNameIssue =
  'empty' | 'separator' | 'invalid-characters' | 'reserved' | 'too-long'

/** Typed failure codes for create / rename / delete / reveal operations. */
export type WorkspaceEntryErrorCode =
  | 'invalid-name'
  | 'exists'
  | 'not-found'
  | 'not-allowed'
  | 'outside-workspace'
  | 'cancelled'
  | 'failed'

export interface WorkspaceEntryOpFailure {
  ok: false
  code: WorkspaceEntryErrorCode
  /** Present when `code === 'invalid-name'`. */
  reason?: WorkspaceEntryNameIssue
  /** Raw OS / main-process error text, used as the toast fallback for unexpected failures. */
  message?: string
}

export interface WorkspaceEntryOpSuccess {
  ok: true
  /** Absolute path of the created / renamed / deleted / revealed entry. */
  path: string
  /** Previous absolute path (rename only). */
  oldPath?: string
  /** Whether the target is a directory. */
  isDirectory: boolean
}

export type WorkspaceEntryOpResult = WorkspaceEntryOpSuccess | WorkspaceEntryOpFailure

export type WorkspaceEntryNameResult =
  { ok: true; name: string } | { ok: false; reason: WorkspaceEntryNameIssue }

/** Single source for the maximum entry name length (matches common filesystem limits). */
export const MAX_WORKSPACE_ENTRY_NAME_LENGTH = 255

/** Windows device names are rejected even when an extension follows (`CON.txt` is still `CON`). */
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
const WINDOWS_INVALID_CHARS = /[<>:"|?*]/

/** Control characters are rejected on every platform without a control-character regex. */
function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 0x20) return true
  }
  return false
}

/** Trim the user's input; the trimmed value is what both validation and the filesystem receive. */
export function normalizeWorkspaceEntryName(raw: string): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * Validate one path segment for a new or renamed workspace entry.
 *
 * Backslashes are rejected on every platform: a name containing one would be ambiguous between
 * Windows separators and POSIX filename characters in the explorer's path handling.
 */
export function validateWorkspaceEntryName(
  raw: string,
  platform: string
): WorkspaceEntryNameResult {
  const name = normalizeWorkspaceEntryName(raw)
  if (!name) return { ok: false, reason: 'empty' }
  if (name === '.' || name === '..') return { ok: false, reason: 'reserved' }
  if (name.includes('/') || name.includes('\\')) return { ok: false, reason: 'separator' }
  if (hasControlCharacters(name)) return { ok: false, reason: 'invalid-characters' }
  if (platform === 'win32') {
    if (WINDOWS_INVALID_CHARS.test(name)) return { ok: false, reason: 'invalid-characters' }
    if (name.endsWith('.') || name.endsWith(' ')) {
      return { ok: false, reason: 'invalid-characters' }
    }
    if (WINDOWS_RESERVED_NAME.test(name)) return { ok: false, reason: 'reserved' }
  }
  if (name.length > MAX_WORKSPACE_ENTRY_NAME_LENGTH) return { ok: false, reason: 'too-long' }
  return { ok: true, name }
}
