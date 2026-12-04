import { and, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm'
import { withOrm } from '../../orm'
import {
  directory_documents,
  documents,
  documents_content,
  images,
  wiki_directories
} from '../../schema'

/** Escape LIKE wildcards so a literal query term cannot turn into a pattern. */
export function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`)
}

/** Shared document projection for retrieval (body + computed word count). */
const docColumns = {
  id: documents.id,
  title: documents.title,
  summary: documents.summary,
  tags: documents.tags,
  created_at: documents.created_at,
  updated_at: documents.updated_at,
  image: images.data,
  content: documents_content.content
}

/** Joined query that limits documents to the ones archived in one knowledge base. */
function inWiki(wikiId: number): SQL {
  return sql`exists (
    select 1
    from ${directory_documents}
    inner join ${wiki_directories}
      on ${wiki_directories.id} = ${directory_documents.directory_id}
    where ${directory_documents.doc_id} = ${documents.id}
      and ${wiki_directories.wiki_id} = ${wikiId}
  )`
}

/**
 * Candidate document IDs for a lexical query: any term occurring in title / summary / tags / body.
 * This is deliberately a broad pre-filter; exact ranking happens in the pure search module.
 */
async function searchDocumentIdsByTerms(
  terms: string[],
  limit: number,
  wikiId?: number
): Promise<number[]> {
  if (terms.length === 0) return []
  return withOrm('searchDocumentIdsByTerms', async (db) => {
    const patternConditions = terms.flatMap((term) => {
      const pattern = `%${escapeLikePattern(term)}%`
      return [
        ilike(documents.title, pattern),
        ilike(documents.summary, pattern),
        ilike(documents.tags, pattern),
        ilike(documents_content.content, pattern)
      ]
    })
    const conditions: SQL[] = [or(...patternConditions)!]
    if (wikiId != null && wikiId > 0) conditions.push(inWiki(wikiId))

    const rows = await db
      .selectDistinct({ id: documents.id })
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .where(and(...conditions))
      .orderBy(desc(documents.updated_at))
      .limit(limit)
    return rows.map((row) => row.id)
  })
}

/** Recent document IDs when there is no query (the "list" mode). */
async function listRecentDocumentIds(limit: number, wikiId?: number): Promise<number[]> {
  return withOrm('listRecentDocumentIds', async (db) => {
    const conditions: SQL[] = []
    if (wikiId != null && wikiId > 0) conditions.push(inWiki(wikiId))
    const rows = await db
      .select({ id: documents.id })
      .from(documents)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(documents.updated_at))
      .limit(limit)
    return rows.map((row) => row.id)
  })
}

/** Load full document rows (body included) by ID in one query. */
async function getDocumentsByIds(ids: number[]): Promise<
  Array<{
    id: number
    title: string
    summary: string | null
    tags: string | null
    created_at: string | null
    updated_at: string | null
    image: string | null
    content: string | null
  }>
> {
  if (ids.length === 0) return []
  return withOrm('getDocumentsByIds', async (db) => {
    const rows = await db
      .select(docColumns)
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .leftJoin(images, eq(documents_content.image_id, images.id))
      .where(inArray(documents.id, ids))
    return rows
  })
}

/** Document IDs archived in one knowledge base. */
async function listDocumentIdsInWiki(wikiId: number): Promise<number[]> {
  return withOrm('listDocumentIdsInWiki', async (db) => {
    const rows = await db
      .selectDistinct({ id: directory_documents.doc_id })
      .from(directory_documents)
      .innerJoin(wiki_directories, eq(directory_documents.directory_id, wiki_directories.id))
      .where(eq(wiki_directories.wiki_id, wikiId))
    return rows.map((row) => row.id)
  })
}

/**
 * Every document archived in a knowledge base with its body, in a single query.
 * The graph toolbar used to issue one `getDocById` request per document (N+1).
 */
async function listDocumentsInWiki(
  wikiId: number
): Promise<
  Array<{ id: number; title: string; content: string | null; updated_at: string | null }>
> {
  return withOrm('listDocumentsInWiki', async (db) => {
    const rows = await db
      .selectDistinct({
        id: documents.id,
        title: documents.title,
        content: documents_content.content,
        updated_at: documents.updated_at
      })
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .innerJoin(directory_documents, eq(documents.id, directory_documents.doc_id))
      .innerJoin(wiki_directories, eq(directory_documents.directory_id, wiki_directories.id))
      .where(eq(wiki_directories.wiki_id, wikiId))
      .orderBy(documents.title)
    return rows
  })
}

/** Titles only: the graph toolbar only needs a list of documents, not their bodies. */
async function listDocumentTitlesInWiki(
  wikiId: number
): Promise<Array<{ id: number; title: string }>> {
  return withOrm('listDocumentTitlesInWiki', async (db) => {
    const rows = await db
      .selectDistinct({ id: documents.id, title: documents.title })
      .from(documents)
      .innerJoin(directory_documents, eq(documents.id, directory_documents.doc_id))
      .innerJoin(wiki_directories, eq(directory_documents.directory_id, wiki_directories.id))
      .where(eq(wiki_directories.wiki_id, wikiId))
      .orderBy(documents.title)
    return rows
  })
}

export {
  searchDocumentIdsByTerms,
  listRecentDocumentIds,
  getDocumentsByIds,
  listDocumentIdsInWiki,
  listDocumentsInWiki,
  listDocumentTitlesInWiki
}
