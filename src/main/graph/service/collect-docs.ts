import { listDocumentsInScope } from '../../database/mapper/notes/search'
import { assembleDocContent } from '../utils'
import type { GraphScope } from '../../../shared/notes/types'

/**
 * Collect every document placed in a library/folder graph scope. Empty documents are skipped.
 */
export async function collectScopeDocs(
  scope: GraphScope
): Promise<{ docId: number; content: string; title: string }[]> {
  const rows = await listDocumentsInScope({
    libraryId: scope.libraryId,
    folderId: scope.folderId ?? undefined
  })
  const results: { docId: number; content: string; title: string }[] = []
  for (const row of rows) {
    if (!row.content) continue
    results.push({
      docId: row.id,
      content: assembleDocContent(row.title, row.content),
      title: row.title
    })
  }
  return results
}
