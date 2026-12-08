/**
 * One-shot "open this knowledge-base document when the library page mounts" request.
 *
 * The chat card lives on the harness route while documents are edited on the notes route, so
 * opening a delivered document has to cross a route change. Router state would force every caller
 * to thread it through, and the notes view only exists after the navigation; a tiny one-shot
 * module value is the least invasive channel (same pattern as `utils/harness/pending-file`): the
 * card stores the document id, navigates, and the notes view consumes it once on mount.
 *
 * Deliberately not persisted: navigating away without reaching the library page simply drops the
 * request instead of opening an old document later.
 *
 * Only the id travels: the notes view resolves the document's knowledge-base directory when it
 * consumes the request, so an archived document opens with its knowledge-base breadcrumb and tree
 * context instead of as an unarchived document in the library section.
 */
let pendingDocId: number | null = null

/** Ask the library page to open this document once it mounts */
export function requestOpenDocument(docId: number): void {
  pendingDocId = docId
}

/** Take (and clear) the pending request */
export function consumePendingDocument(): number | null {
  const value = pendingDocId
  pendingDocId = null
  return value
}
