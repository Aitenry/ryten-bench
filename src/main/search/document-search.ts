import logger from 'electron-log'
import { tryResolveEmbeddingConfig } from '../embedding/config'
import { listChunksForDocuments } from '../database/mapper/notes/embedding'
import type { DocumentIndexStatus } from '../database/schema'
import {
  getDocumentsByIds,
  listDocumentIdsInScope,
  listRecentDocumentIds,
  listRecentDocumentIdsInScope,
  searchDocumentIdsByTerms,
  searchDocumentIdsByTermsInScope,
  type LibraryPlacementScope
} from '../database/mapper/notes/search'
import {
  analyzeQuery,
  cosineSimilarity,
  normalizeVector,
  scoreDocument,
  snippetFor,
  type DocumentLexicalScore,
  type QueryAnalysis,
  type SearchFieldName
} from './text-search'
import { cachedVectorCount, ensureVectorCache, queryVectorCache } from './vector-cache'
import { embedSearchQuery } from './query-embedding'

export interface DocumentSearchHit {
  docId: number
  title: string
  summary: string | null
  tags: string[]
  updatedAt: string | null
  snippet: string
  score: number
  lexicalScore: number
  semanticScore: number
  matchedFields: SearchFieldName[]
  phraseHit: boolean
  indexStatus: DocumentIndexStatus | 'missing'
}

export interface DocumentSearchResult {
  hits: DocumentSearchHit[]
  total: number
  page: number
  pageSize: number
  mode: 'list' | 'lexical' | 'semantic' | 'hybrid'
  semanticConfigured: boolean
  semanticUsed: boolean
  /** Human-readable reason semantic recall was skipped/failed; null when it worked. */
  semanticNote: string | null
  /**
   * True when the lexical (SQL keyword pre-filter) leg failed and its results were dropped.
   *
   * The caller still resolves with whatever semantic hits are available (degradation is intended),
   * but the failure must not look like a genuine "no matches": the UI renders an inline hint and
   * the `materials_docs_search` tool result states that keyword search is degraded.
   */
  lexicalFailed: boolean
}

export interface DocumentSearchOptions {
  query: string
  page?: number
  pageSize?: number
  /** Unified-library scope: all documents placed in a library. */
  libraryId?: number
  /** Unified-library scope: documents in this folder and its nested subfolders. */
  folderId?: number
}

function readTags(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map((tag) => String(tag))
  } catch {
    // Legacy plain-text tags: fall through to the comma split.
  }
  return raw
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
}

function recencyFactor(updatedAt: string | null): number {
  if (!updatedAt) return 0
  const time = new Date(updatedAt).getTime()
  if (!Number.isFinite(time)) return 0
  const days = Math.max(0, (Date.now() - time) / 86_400_000)
  return 1 / (1 + days / 45)
}

/** Attach the best matching chunk as a snippet; falls back to the document body or summary. */
async function chooseSnippets(
  analysis: QueryAnalysis,
  docs: Array<{ id: number; content: string | null; summary: string | null; title: string }>,
  queryVector: number[] | null
): Promise<Map<number, string>> {
  const result = new Map<number, string>()
  if (docs.length === 0) return result

  let chunksByDoc = new Map<
    number,
    Array<{ content: string; heading: string | null; embedding: number[] | null }>
  >()
  try {
    const chunks = await listChunksForDocuments(docs.map((doc) => doc.id))
    for (const chunk of chunks) {
      const list = chunksByDoc.get(chunk.docId) ?? []
      list.push({ content: chunk.content, heading: chunk.heading, embedding: chunk.embedding })
      chunksByDoc.set(chunk.docId, list)
    }
  } catch (error) {
    logger.warn('[search] Failed to load chunks for snippets:', error)
    chunksByDoc = new Map()
  }

  for (const doc of docs) {
    const chunks = chunksByDoc.get(doc.id) ?? []
    let best = ''
    let bestScore = -1
    for (const chunk of chunks) {
      let chunkScore = 0
      if (queryVector && chunk.embedding && chunk.embedding.length === queryVector.length) {
        chunkScore = cosineSimilarity(
          normalizeVector(queryVector),
          normalizeVector(chunk.embedding)
        )
      }
      if (chunkScore > bestScore) {
        bestScore = chunkScore
        best = chunk.content
      }
    }

    const lexicalSnippet = snippetFor(best || doc.content || doc.summary || doc.title, analysis)
    result.set(doc.id, lexicalSnippet)
  }
  return result
}

/**
 * Hybrid document search used by `materials_docs_search` (and available to the library UI).
 *
 * Lexical recall is a broad SQL pre-filter followed by weighted ranking. Semantic recall comes
 * from the in-memory document-vector cache. The two lists are fused with fixed weights; when no
 * embedding model is configured (or the provider fails) the function returns lexical results and
 * says why semantic recall was unavailable.
 */
export async function searchDocumentsHybrid(
  options: DocumentSearchOptions
): Promise<DocumentSearchResult> {
  const query = options.query.trim()
  // Bound pagination at the contract boundary: callers pass user/LLM-provided numbers, and a
  // fractional or non-finite page must not produce a fractional slice index. pageSize is capped so
  // one result page stays a bounded IPC payload.
  const rawPage = Number.isFinite(options.page) ? Math.floor(options.page as number) : 1
  const rawPageSize = Number.isFinite(options.pageSize)
    ? Math.floor(options.pageSize as number)
    : 10
  const page = Math.max(1, rawPage)
  const pageSize = Math.min(50, Math.max(1, rawPageSize))
  const analysis = analyzeQuery(query)
  const placementScope: LibraryPlacementScope | null =
    (options.libraryId != null && options.libraryId > 0) ||
    (options.folderId != null && options.folderId > 0)
      ? { libraryId: options.libraryId, folderId: options.folderId }
      : null

  if (!query) {
    const limit = Math.min(2_000, page * pageSize + pageSize)
    const ids = placementScope
      ? await listRecentDocumentIdsInScope(limit, placementScope)
      : await listRecentDocumentIds(limit)
    const rows = await getDocumentsByIds(ids.slice((page - 1) * pageSize, page * pageSize))
    const ordered = ids
      .slice((page - 1) * pageSize, page * pageSize)
      .map((id) => rows.find((row) => row.id === id))
      .filter((row): row is NonNullable<typeof row> => row != null)
    return {
      hits: ordered.map((row) => ({
        docId: row.id,
        title: row.title,
        summary: row.summary,
        tags: readTags(row.tags),
        updatedAt: row.updated_at,
        snippet: snippetFor(row.content ?? row.summary ?? '', analysis),
        score: 1,
        lexicalScore: 0,
        semanticScore: 0,
        matchedFields: [],
        phraseHit: false,
        indexStatus: 'missing'
      })),
      total: ids.length,
      page,
      pageSize,
      mode: 'list',
      semanticConfigured: false,
      semanticUsed: false,
      semanticNote: null,
      lexicalFailed: false
    }
  }

  const config = await tryResolveEmbeddingConfig()
  const semanticConfigured = config != null
  const candidateLimit = Math.min(400, Math.max(60, page * pageSize * 8))

  let lexicalIds: number[] = []
  let lexicalFailed = false
  try {
    const terms = analysis.terms.map((term) => term.text)
    lexicalIds = placementScope
      ? await searchDocumentIdsByTermsInScope(terms, candidateLimit, placementScope)
      : await searchDocumentIdsByTerms(terms, candidateLimit)
  } catch (error) {
    // Degrade to semantic-only results, but keep the failure observable on the result object:
    // silently returning an empty list made a broken keyword query indistinguishable from a
    // genuine "no matches" (SEARCH-02).
    lexicalFailed = true
    logger.warn('[search] Lexical candidate query failed:', error)
  }

  const semanticScores = new Map<number, number>()
  let semanticUsed = false
  let semanticNote: string | null = null
  let queryVector: number[] | null = null

  if (config) {
    try {
      queryVector = await embedSearchQuery(config, query)
      await ensureVectorCache(config.modelKey)
      let semanticHits = queryVectorCache(queryVector, candidateLimit)
      if (placementScope) {
        const allowed = new Set(await listDocumentIdsInScope(placementScope))
        semanticHits = semanticHits.filter((hit) => allowed.has(hit.docId))
      }
      for (const hit of semanticHits) {
        // Keep the absolute cosine similarity: normalizing by the best hit would turn a weak
        // 0.3-similarity match into 1.0 and let it outrank an exact lexical title hit.
        semanticScores.set(hit.docId, Math.max(0, Math.min(1, hit.score)))
      }
      semanticUsed = semanticHits.length > 0
      if (!semanticUsed) {
        semanticNote =
          cachedVectorCount() > 0
            ? 'No semantically similar documents were found'
            : 'The semantic index has no documents yet'
      }
    } catch (error) {
      semanticNote = error instanceof Error ? error.message : String(error)
      logger.warn('[search] Semantic recall unavailable, using lexical results:', error)
    }
  } else {
    semanticNote = 'No embedding model is configured'
  }

  const mergedIds = [...new Set([...lexicalIds, ...semanticScores.keys()])]
  if (mergedIds.length === 0) {
    return {
      hits: [],
      total: 0,
      page,
      pageSize,
      mode: semanticConfigured ? 'hybrid' : 'lexical',
      semanticConfigured,
      semanticUsed,
      semanticNote,
      lexicalFailed
    }
  }

  const rows = await getDocumentsByIds(mergedIds)
  const scored: Array<{
    row: (typeof rows)[number]
    lexical: DocumentLexicalScore
    semantic: number
    fused: number
  }> = rows.map((row) => {
    const lexical = scoreDocument(analysis, [
      { field: 'title', text: row.title },
      { field: 'tags', text: readTags(row.tags).join(' ') },
      { field: 'summary', text: row.summary },
      { field: 'content', text: row.content }
    ])
    return { row, lexical, semantic: semanticScores.get(row.id) ?? 0, fused: 0 }
  })

  const maxLexical = Math.max(1, ...scored.map((entry) => entry.lexical.score))
  for (const entry of scored) {
    const lexicalNorm = entry.lexical.score / maxLexical
    const recency = recencyFactor(entry.row.updated_at) * 0.02
    entry.lexical.score = lexicalNorm
    entry.fused = semanticUsed
      ? 0.45 * lexicalNorm + 0.55 * entry.semantic + recency
      : lexicalNorm + recency
  }

  const ranked = scored.filter((entry) => entry.fused > 0).sort((a, b) => b.fused - a.fused)

  const total = ranked.length
  const pageRows = ranked.slice((page - 1) * pageSize, page * pageSize)
  const snippets = await chooseSnippets(
    analysis,
    pageRows.map((entry) => ({
      id: entry.row.id,
      title: entry.row.title,
      content: entry.row.content,
      summary: entry.row.summary
    })),
    queryVector
  )

  const hits: DocumentSearchHit[] = pageRows.map((entry) => {
    const lexical: DocumentLexicalScore = entry.lexical
    return {
      docId: entry.row.id,
      title: entry.row.title,
      summary: entry.row.summary,
      tags: readTags(entry.row.tags),
      updatedAt: entry.row.updated_at,
      snippet: snippets.get(entry.row.id) ?? '',
      score: entry.fused,
      lexicalScore: lexical.score,
      semanticScore: entry.semantic,
      matchedFields: lexical.matchedFields,
      phraseHit: lexical.phraseHit,
      indexStatus: semanticUsed ? (entry.semantic > 0 ? 'indexed' : 'missing') : 'missing'
    }
  })

  const mode: DocumentSearchResult['mode'] = semanticUsed
    ? lexicalIds.length > 0
      ? 'hybrid'
      : 'semantic'
    : 'lexical'

  return {
    hits,
    total,
    page,
    pageSize,
    mode,
    semanticConfigured,
    semanticUsed,
    semanticNote,
    lexicalFailed
  }
}
