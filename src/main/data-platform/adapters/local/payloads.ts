/**
 * Canonical payload builders shared by the backup exporter and importer.
 *
 * A backup must store exactly the bytes the change recorder appends to `data_change` and the
 * dataset appliers parse back: otherwise a backup would not be a faithful snapshot of what sync
 * would have sent, and a restore would silently produce different rows than the live write path.
 * The builders are therefore taken from the transactional write core
 * (`database/mapper/notes/{document,todo}-transaction.ts`) instead of being re-invented here:
 *
 * - documents: `{ title, summary, tags: string[], content }` — `documents.tags` is TEXT, so the
 *   stored JSON array (or legacy raw string) is converted with the mapper's `tagsFromColumn`, and a
 *   NULL body becomes `''` because the applier requires a string;
 * - todos: `{ title, content, dueDate, priority, status, category, createdAt, updatedAt,
 *   startedAt, completedAt }` — built by the mapper's `todoPayloadFromRow`, so nullable
 *   `priority`/`status` become 0 exactly like a recorded local edit.
 */
import { tagsFromColumn } from '../../../database/mapper/notes/document-transaction.ts'
import { todoPayloadFromRow } from '../../../database/mapper/notes/todo-transaction.ts'
import type { DocumentPayload } from './appliers/documents.ts'

/** Canonical `notes.documents` value; `properties` is omitted because the table has no column. */
export type DocumentChangeValue = Omit<DocumentPayload, 'properties'>

/** The `documents` columns that participate in the canonical payload. */
export interface DocumentPayloadRow {
  title: string
  summary: string | null
  tags: string | null
}

/** Builds the canonical `notes.documents` payload from the persisted metadata row and its body. */
export function documentPayloadFromRow(
  row: DocumentPayloadRow,
  content: string | null
): DocumentChangeValue {
  return {
    title: row.title,
    summary: row.summary,
    tags: tagsFromColumn(row.tags),
    // The applier requires a string body; a local "no content" row maps to an empty document.
    content: content ?? ''
  }
}

export { todoPayloadFromRow }
