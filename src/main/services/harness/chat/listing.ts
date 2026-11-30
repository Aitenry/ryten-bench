/**
 * What the resource explorer may show when it is rooted at the **chat root**
 * (`<userData>/chat/`, see chat/workspace.ts).
 *
 * The chat root is the shared container of every chat session's working directory; its children
 * are directories named after the topic id (`50`, `53`, …). Those names are internal ids, not
 * files the user created: listing them makes the explorer look like it "read the id itself in"
 * (user report with a screenshot: the blank-session explorer showed a folder named `1`), and it
 * would let one session browse another session's files.
 *
 * A blank chat session deliberately stays on the chat root (no topic exists yet, so there is no
 * `<chat>/<topic id>/` to point at), so the fix belongs at the listing boundary: hide the
 * per-session directories when — and only when — the chat root itself is listed. Files that
 * happen to live in the root, and the contents of a session directory, are unaffected.
 *
 * Pure module (no electron / fs imports) so the rule can be unit-tested offline.
 */

/** A directory entry as the workspace listing projects it (Name + is-directory flag) */
export interface ChatRootEntry {
  name: string
  isDirectory: boolean
}

/** Chat session directories are named after the topic id: an auto-increment integer, nothing else */
export function isChatSessionDirName(name: string): boolean {
  return /^\d+$/.test(name)
}

/**
 * Drop the per-session working directories from a chat-root listing.
 *
 * Only directories are dropped: a *file* named `123` is something the user (or the model) put
 * there on purpose and has every right to see.
 */
export function visibleChatRootEntries<T extends ChatRootEntry>(entries: T[]): T[] {
  return entries.filter((entry) => !(entry.isDirectory && isChatSessionDirName(entry.name)))
}
