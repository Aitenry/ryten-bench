import { and, count, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import logger from 'electron-log'
import { withOrm } from '../../orm'
import {
  document_chunks,
  document_index_state,
  documents,
  documents_content,
  embedding_cache,
  type DocumentIndexStatus
} from '../../schema'

/** One chunk produced by the indexer. */
export interface ChunkWrite {
  chunkIndex: number
  heading: string | null
  content: string
  contentHash: string
  tokenCount: number
  embedding: number[] | null
  embeddingModel: string | null
  embeddedAt: string | null
}

/** Stored chunk row used by the indexer to decide what can be reused. */
export interface StoredChunk {
  chunkIndex: number
  heading: string | null
  content: string
  contentHash: string
  tokenCount: number
  embedding: number[] | null
  embeddingModel: string | null
}

/** Index state of one document. */
export interface DocumentIndexState {
  docId: number
  contentHash: string
  embeddingModel: string | null
  embedding: number[] | null
  dim: number
  chunkCount: number
  embeddedChunks: number
  status: DocumentIndexStatus
  error: string | null
  updatedAt: string | null
}

/** Aggregate counters for the settings page. */
export interface EmbeddingIndexStats {
  documents: number
  indexedDocuments: number
  skippedDocuments: number
  failedDocuments: number
  chunks: number
  embeddedChunks: number
  cachedEmbeddings: number
}

/** Embedding cache entry. */
export interface EmbeddingCacheEntry {
  contentHash: string
  modelKey: string
  dim: number
  embedding: number[]
}

async function getDocumentIndexState(docId: number): Promise<DocumentIndexState | null> {
  return withOrm('getDocumentIndexState', async (db) => {
    const rows = await db
      .select()
      .from(document_index_state)
      .where(eq(document_index_state.doc_id, docId))
      .limit(1)
    const row = rows[0]
    if (!row) return null
    return {
      docId: row.doc_id,
      contentHash: row.content_hash,
      embeddingModel: row.embedding_model,
      embedding: row.embedding,
      dim: row.dim ?? 0,
      chunkCount: row.chunk_count ?? 0,
      embeddedChunks: row.embedded_chunks ?? 0,
      status: row.status,
      error: row.error,
      updatedAt: row.updated_at
    }
  })
}

async function listStoredChunks(docId: number): Promise<StoredChunk[]> {
  return withOrm('listStoredChunks', async (db) => {
    const rows = await db
      .select({
        chunkIndex: document_chunks.chunk_index,
        heading: document_chunks.heading,
        content: document_chunks.content,
        contentHash: document_chunks.content_hash,
        tokenCount: document_chunks.token_count,
        embedding: document_chunks.embedding,
        embeddingModel: document_chunks.embedding_model
      })
      .from(document_chunks)
      .where(eq(document_chunks.doc_id, docId))
      .orderBy(document_chunks.chunk_index)
    return rows.map((row) => ({
      chunkIndex: row.chunkIndex,
      heading: row.heading,
      content: row.content,
      contentHash: row.contentHash,
      tokenCount: row.tokenCount ?? 0,
      embedding: row.embedding,
      embeddingModel: row.embeddingModel
    }))
  })
}

/**
 * Replace every chunk and the state row of one document in a single transaction.
 * The indexer computes all embeddings before this call; a failed provider request therefore
 * never leaves the document with half-updated chunks.
 */
async function replaceDocumentIndex(input: {
  docId: number
  contentHash: string
  embeddingModel: string | null
  embedding: number[] | null
  dim: number
  chunks: ChunkWrite[]
  status: DocumentIndexStatus
  error?: string | null
}): Promise<void> {
  await withOrm('replaceDocumentIndex', async (db) => {
    await db.transaction(async (tx) => {
      await tx.delete(document_chunks).where(eq(document_chunks.doc_id, input.docId))
      if (input.chunks.length > 0) {
        await tx.insert(document_chunks).values(
          input.chunks.map((chunk) => ({
            doc_id: input.docId,
            chunk_index: chunk.chunkIndex,
            heading: chunk.heading,
            content: chunk.content,
            content_hash: chunk.contentHash,
            token_count: chunk.tokenCount,
            embedding: chunk.embedding,
            embedding_model: chunk.embeddingModel,
            embedded_at: chunk.embeddedAt
          }))
        )
      }
      await tx
        .insert(document_index_state)
        .values({
          doc_id: input.docId,
          content_hash: input.contentHash,
          embedding_model: input.embeddingModel,
          embedding: input.embedding,
          dim: input.dim,
          chunk_count: input.chunks.length,
          embedded_chunks: input.chunks.filter((chunk) => chunk.embedding != null).length,
          status: input.status,
          error: input.error ?? null,
          updated_at: new Date().toISOString()
        })
        .onConflictDoUpdate({
          target: document_index_state.doc_id,
          set: {
            content_hash: input.contentHash,
            embedding_model: input.embeddingModel,
            embedding: input.embedding,
            dim: input.dim,
            chunk_count: input.chunks.length,
            embedded_chunks: input.chunks.filter((chunk) => chunk.embedding != null).length,
            status: input.status,
            error: input.error ?? null,
            updated_at: new Date().toISOString()
          }
        })
    })
  })
}

/**
 * Record that a document cannot be indexed right now (no embedding model configured, or the body
 * is empty). Existing chunks are removed so a stale model's vectors are never searched.
 */
async function markDocumentIndexSkipped(input: {
  docId: number
  contentHash: string
  reason: string | null
}): Promise<void> {
  await replaceDocumentIndex({
    docId: input.docId,
    contentHash: input.contentHash,
    embeddingModel: null,
    embedding: null,
    dim: 0,
    chunks: [],
    status: 'skipped',
    error: input.reason
  })
}

/** Record a failed indexing attempt while keeping any previous state content hash visible. */
async function markDocumentIndexFailed(input: {
  docId: number
  contentHash: string
  error: string
}): Promise<void> {
  await withOrm('markDocumentIndexFailed', async (db) => {
    await db
      .insert(document_index_state)
      .values({
        doc_id: input.docId,
        content_hash: input.contentHash,
        status: 'failed',
        error: input.error,
        updated_at: new Date().toISOString()
      })
      .onConflictDoUpdate({
        target: document_index_state.doc_id,
        set: {
          content_hash: input.contentHash,
          status: 'failed',
          error: input.error,
          updated_at: new Date().toISOString()
        }
      })
  })
}

async function getEmbeddingIndexStats(): Promise<EmbeddingIndexStats> {
  return withOrm('getEmbeddingIndexStats', async (db) => {
    const [stateRow] = await db
      .select({
        documents: count(),
        indexedDocuments: sql<number>`count(*) filter (where ${document_index_state.status} = 'indexed')`,
        skippedDocuments: sql<number>`count(*) filter (where ${document_index_state.status} = 'skipped')`,
        failedDocuments: sql<number>`count(*) filter (where ${document_index_state.status} = 'failed')`
      })
      .from(document_index_state)

    const [chunkRow] = await db
      .select({
        chunks: count(),
        embeddedChunks: sql<number>`count(*) filter (where ${document_chunks.embedding} is not null)`
      })
      .from(document_chunks)

    const [cacheRow] = await db.select({ cached: count() }).from(embedding_cache)

    return {
      documents: Number(stateRow?.documents) || 0,
      indexedDocuments: Number(stateRow?.indexedDocuments) || 0,
      skippedDocuments: Number(stateRow?.skippedDocuments) || 0,
      failedDocuments: Number(stateRow?.failedDocuments) || 0,
      chunks: Number(chunkRow?.chunks) || 0,
      embeddedChunks: Number(chunkRow?.embeddedChunks) || 0,
      cachedEmbeddings: Number(cacheRow?.cached) || 0
    }
  })
}

/**
 * Document vectors for the in-memory semantic cache.
 * Only rows produced by the currently configured model are returned; a model switch therefore
 * starts from an empty semantic index while lexical search keeps working.
 */
async function loadDocumentVectors(
  modelKey: string
): Promise<Array<{ docId: number; embedding: number[]; dim: number }>> {
  return withOrm('loadDocumentVectors', async (db) => {
    const rows = await db
      .select({
        docId: document_index_state.doc_id,
        embedding: document_index_state.embedding,
        dim: document_index_state.dim
      })
      .from(document_index_state)
      .where(
        and(
          eq(document_index_state.embedding_model, modelKey),
          eq(document_index_state.status, 'indexed'),
          sql`${document_index_state.embedding} is not null`
        )
      )
    return rows.flatMap((row) =>
      row.embedding
        ? [
            {
              docId: row.docId,
              embedding: row.embedding,
              dim: row.dim ?? row.embedding.length
            }
          ]
        : []
    )
  })
}

/** Read cached vectors for a set of content hashes (batch, one query). */
async function getCachedEmbeddings(
  modelKey: string,
  contentHashes: string[]
): Promise<Map<string, number[]>> {
  if (contentHashes.length === 0) return new Map()
  return withOrm('getCachedEmbeddings', async (db) => {
    const rows = await db
      .select({
        contentHash: embedding_cache.content_hash,
        embedding: embedding_cache.embedding
      })
      .from(embedding_cache)
      .where(
        and(
          eq(embedding_cache.model_key, modelKey),
          inArray(embedding_cache.content_hash, contentHashes)
        )
      )
    return new Map(rows.map((row) => [row.contentHash, row.embedding]))
  })
}

/** Persist newly computed vectors in the content-addressed cache. */
async function putEmbeddingCache(entries: EmbeddingCacheEntry[]): Promise<void> {
  if (entries.length === 0) return
  await withOrm('putEmbeddingCache', async (db) => {
    const BATCH = 100
    for (let i = 0; i < entries.length; i += BATCH) {
      const batch = entries.slice(i, i + BATCH)
      await db
        .insert(embedding_cache)
        .values(
          batch.map((entry) => ({
            content_hash: entry.contentHash,
            model_key: entry.modelKey,
            dim: entry.dim,
            embedding: entry.embedding
          }))
        )
        .onConflictDoNothing()
    }
  })
}

/**
 * Documents whose stored body differs from their index row (or that have no row for the current
 * model). Newest first, bounded by `limit`, so a backfill can run in small batches.
 */
async function listStaleDocumentIds(modelKey: string, limit = 50): Promise<number[]> {
  return withOrm('listStaleDocumentIds', async (db) => {
    const rows = await db
      .select({ id: documents.id })
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .leftJoin(document_index_state, eq(documents.id, document_index_state.doc_id))
      .where(
        and(
          or(
            isNull(document_index_state.doc_id),
            and(
              // A failed document is not retried by the low-priority backfill (that could hammer a
              // broken provider every batch). A manual rebuild clears state and retries it.
              ne(document_index_state.status, 'failed'),
              or(
                // Indexed/pending rows: the model or the document changed.
                and(
                  ne(document_index_state.status, 'skipped'),
                  or(
                    isNull(document_index_state.embedding_model),
                    ne(document_index_state.embedding_model, modelKey),
                    ne(
                      document_index_state.content_hash,
                      sql`md5(${documents.title} || chr(1) || coalesce(${documents.summary}, '') || chr(1) || coalesce(${documents_content.content}, ''))`
                    )
                  )
                ),
                // Skipped rows (empty body): only retry when the document changed.
                and(
                  eq(document_index_state.status, 'skipped'),
                  ne(
                    document_index_state.content_hash,
                    sql`md5(${documents.title} || chr(1) || coalesce(${documents.summary}, '') || chr(1) || coalesce(${documents_content.content}, ''))`
                  )
                )
              )
            )
          )
        )
      )
      .orderBy(desc(documents.updated_at))
      .limit(limit)
    return rows.map((row) => row.id)
  })
}

/** Chunk rows for a small set of documents (used to refine snippets after semantic recall). */
async function listChunksForDocuments(docIds: number[]): Promise<
  Array<{
    docId: number
    chunkIndex: number
    heading: string | null
    content: string
    embedding: number[] | null
    embeddingModel: string | null
  }>
> {
  if (docIds.length === 0) return []
  return withOrm('listChunksForDocuments', async (db) => {
    const rows = await db
      .select({
        docId: document_chunks.doc_id,
        chunkIndex: document_chunks.chunk_index,
        heading: document_chunks.heading,
        content: document_chunks.content,
        embedding: document_chunks.embedding,
        embeddingModel: document_chunks.embedding_model
      })
      .from(document_chunks)
      .where(inArray(document_chunks.doc_id, docIds))
      .orderBy(document_chunks.doc_id, document_chunks.chunk_index)
    return rows.map((row) => ({
      docId: row.docId,
      chunkIndex: row.chunkIndex,
      heading: row.heading,
      content: row.content,
      embedding: row.embedding,
      embeddingModel: row.embeddingModel
    }))
  })
}

/** Remove every chunk/state row; the content-addressed cache is kept so a rebuild is cheap. */
async function clearDocumentIndex(): Promise<void> {
  await withOrm('clearDocumentIndex', async (db) => {
    await db.delete(document_chunks)
    await db.delete(document_index_state)
    logger.info('[embedding-index] Cleared document chunks and index state')
  })
}

/** Drop chunks/state for one deleted document (normally handled by the cascade). */
async function deleteDocumentIndex(docId: number): Promise<void> {
  await withOrm('deleteDocumentIndex', async (db) => {
    await db.delete(document_chunks).where(eq(document_chunks.doc_id, docId))
    await db.delete(document_index_state).where(eq(document_index_state.doc_id, docId))
  })
}

export {
  getDocumentIndexState,
  listStoredChunks,
  replaceDocumentIndex,
  markDocumentIndexSkipped,
  markDocumentIndexFailed,
  getEmbeddingIndexStats,
  loadDocumentVectors,
  getCachedEmbeddings,
  putEmbeddingCache,
  listStaleDocumentIds,
  listChunksForDocuments,
  clearDocumentIndex,
  deleteDocumentIndex
}
