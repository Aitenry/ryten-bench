import { and, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm'
import { withOrm } from '../../orm'
import { documents, documents_content } from '../../schema'

/** Escape LIKE wildcards so a literal query term cannot turn into a pattern. */
export function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`)
}

/**
 * Shared document projection for retrieval (body + computed word count).
 *
 * The cover image is deliberately **not** part of this projection: it is a full base64 data URL
 * (up to several MB) that every search/list row used to carry. Search only needs the body for
 * ranking/snippets; the editor still fetches the cover on demand through `getDocById`.
 */
const docColumns = {
  id: documents.id,
  title: documents.title,
  summary: documents.summary,
  tags: documents.tags,
  created_at: documents.created_at,
  updated_at: documents.updated_at,
  content: documents_content.content
}

export interface LibraryPlacementScope {
  libraryId?: number
  folderId?: number
}

/**
 * SQL predicate restricting documents/todos to a unified-library placement.
 * `libraryId` matches every item in that library; `folderId` additionally limits to the folder
 * subtree (the folder itself + all nested folders), matching the library tree search scope.
 */
export function libraryPlacementCondition(
  kind: 'document' | 'todo',
  target: SQL,
  scope: LibraryPlacementScope
): SQL | null {
  const hasLibrary = scope.libraryId != null && scope.libraryId > 0
  const hasFolder = scope.folderId != null && scope.folderId > 0
  if (!hasLibrary && !hasFolder) return null
  const parts: SQL[] = []
  if (hasLibrary) parts.push(sql`le.library_id = ${scope.libraryId}`)
  if (hasFolder) {
    parts.push(sql`le.folder_id IN (
      WITH RECURSIVE folder_scope(id) AS (
        SELECT id FROM library_folders WHERE id = ${scope.folderId}
        UNION ALL
        SELECT f.id FROM library_folders f
        JOIN folder_scope s ON f.parent_id = s.id
      )
      SELECT id FROM folder_scope
    )`)
  }
  const column = sql.raw(kind === 'document' ? 'document_id' : 'todo_id')
  return sql`exists (
    select 1 from library_entries le
    where le.${column} = ${target}
      and ${sql.join(parts, sql` and `)}
  )`
}

/**
 * Candidate document IDs for a lexical query: any term occurring in title / summary / tags / body.
 * This is deliberately a broad pre-filter; exact ranking happens in the pure search module.
 *
 * PostgreSQL rejects `SELECT DISTINCT id ... ORDER BY updated_at` (42P10: "for SELECT DISTINCT,
 * ORDER BY expressions must appear in select list"), so the ordering column is part of the
 * DISTINCT projection. `id` is the primary key, so (id, updated_at) has exactly one row per
 * document; the LIMIT still applies to the updated_at-descending order.
 */
async function searchDocumentIdsByTerms(
  terms: string[],
  limit: number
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

    const rows = await db
      .selectDistinct({ id: documents.id, updated_at: documents.updated_at })
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .where(and(...conditions))
      .orderBy(desc(documents.updated_at))
      .limit(limit)
    return rows.map((row) => row.id)
  })
}

/** Recent document IDs when there is no query (the "list" mode). */
async function listRecentDocumentIds(limit: number): Promise<number[]> {
  return withOrm('listRecentDocumentIds', async (db) => {
    const rows = await db
      .select({ id: documents.id })
      .from(documents)
      .orderBy(desc(documents.updated_at))
      .limit(limit)
    return rows.map((row) => row.id)
  })
}

function executeRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  const candidate = result as { rows?: T[] } | null
  return Array.isArray(candidate?.rows) ? candidate.rows : []
}

/** Lexical candidate ids restricted to a unified-library placement scope. */
async function searchDocumentIdsByTermsInScope(
  terms: string[],
  limit: number,
  scope: LibraryPlacementScope
): Promise<number[]> {
  if (terms.length === 0) return []
  return withOrm('searchDocumentIdsByTermsInScope', async (db) => {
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
    const scopeCondition = libraryPlacementCondition('document', sql`${documents.id}`, scope)
    if (scopeCondition) conditions.push(scopeCondition)
    const rows = await db
      .selectDistinct({ id: documents.id, updated_at: documents.updated_at })
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .where(and(...conditions))
      .orderBy(desc(documents.updated_at))
      .limit(limit)
    return rows.map((row) => row.id)
  })
}

/** Recent document ids restricted to a unified-library placement scope. */
async function listRecentDocumentIdsInScope(
  limit: number,
  scope: LibraryPlacementScope
): Promise<number[]> {
  return withOrm('listRecentDocumentIdsInScope', async (db) => {
    const scopeCondition = libraryPlacementCondition('document', sql`${documents.id}`, scope)
    const rows = await db
      .select({ id: documents.id })
      .from(documents)
      .where(scopeCondition ?? undefined)
      .orderBy(desc(documents.updated_at))
      .limit(limit)
    return rows.map((row) => row.id)
  })
}

/** Document ids placed in a library/folder scope, used to filter semantic recall. */
async function listDocumentIdsInScope(scope: LibraryPlacementScope): Promise<number[]> {
  return withOrm('listDocumentIdsInScope', async (db) => {
    const conditions: SQL[] = [sql`le.document_id is not null`]
    if (scope.libraryId != null && scope.libraryId > 0) {
      conditions.push(sql`le.library_id = ${scope.libraryId}`)
    }
    if (scope.folderId != null && scope.folderId > 0) {
      conditions.push(sql`le.folder_id IN (
        WITH RECURSIVE folder_scope(id) AS (
          SELECT id FROM library_folders WHERE id = ${scope.folderId}
          UNION ALL
          SELECT f.id FROM library_folders f
          JOIN folder_scope s ON f.parent_id = s.id
        )
        SELECT id FROM folder_scope
      )`)
    }
    const result = await db.execute(
      sql`SELECT DISTINCT le.document_id AS id FROM library_entries le WHERE ${sql.join(conditions, sql` AND `)}`
    )
    return executeRows<{ id: number }>(result).map((row) => Number(row.id))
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
    content: string | null
  }>
> {
  if (ids.length === 0) return []
  return withOrm('getDocumentsByIds', async (db) => {
    const rows = await db
      .select(docColumns)
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .where(inArray(documents.id, ids))
    return rows
  })
}

/**
 * Every document placed in a library/folder scope with its body, in a single query.
 * Scope requires `libraryId`; `folderId` limits to that folder and its descendants.
 */
async function listDocumentsInScope(
  scope: LibraryPlacementScope
): Promise<
  Array<{ id: number; title: string; content: string | null; updated_at: string | null }>
> {
  return withOrm('listDocumentsInScope', async (db) => {
    const scopeCondition = libraryPlacementCondition('document', sql`${documents.id}`, {
      libraryId: scope.libraryId,
      folderId: scope.folderId
    })
    if (!scopeCondition) throw new Error('listDocumentsInScope requires a library or folder scope')
    const rows = await db
      .selectDistinct({
        id: documents.id,
        title: documents.title,
        content: documents_content.content,
        updated_at: documents.updated_at
      })
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .where(scopeCondition)
      .orderBy(documents.title)
    return rows
  })
}

/** Titles only: the graph toolbar only needs a list of documents, not their bodies. */
async function listDocumentTitlesInScope(
  scope: LibraryPlacementScope
): Promise<Array<{ id: number; title: string }>> {
  return withOrm('listDocumentTitlesInScope', async (db) => {
    const scopeCondition = libraryPlacementCondition('document', sql`${documents.id}`, {
      libraryId: scope.libraryId,
      folderId: scope.folderId
    })
    if (!scopeCondition) throw new Error('listDocumentTitlesInScope requires a library or folder scope')
    const rows = await db
      .selectDistinct({ id: documents.id, title: documents.title })
      .from(documents)
      .where(scopeCondition)
      .orderBy(documents.title)
    return rows
  })
}

export {
  searchDocumentIdsByTerms,
  listRecentDocumentIds,
  searchDocumentIdsByTermsInScope,
  listRecentDocumentIdsInScope,
  listDocumentIdsInScope,
  getDocumentsByIds,
  listDocumentsInScope,
  listDocumentTitlesInScope
}
