import { listDocumentsInWiki } from '../../database/mapper/notes/search'
import { assembleDocContent } from '../utils'

/**
 * Collect every document archived in a knowledge base.
 *
 * One query for the whole wiki (previously: one query per directory, then one `getDocById` per
 * document). Empty documents are skipped because they contribute no entities or relations.
 */
export async function collectWikiDocs(
  wikiId: number
): Promise<{ docId: number; content: string; title: string }[]> {
  const rows = await listDocumentsInWiki(wikiId)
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
