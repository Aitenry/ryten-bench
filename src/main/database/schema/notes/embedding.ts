import {
  pgTable,
  serial,
  text,
  timestamp,
  integer,
  real,
  index,
  foreignKey,
  unique,
  primaryKey
} from 'drizzle-orm/pg-core'
import { documents } from './document'

/**
 * Retrieval index for the document library.
 *
 * The embedding model is configurable and may be absent; every table here is optional state that
 * the hybrid search degrades without. Embeddings are stored as native `real[]` arrays instead of a
 * pgvector column so the schema also migrates on the plain PGlite instance used by the Node test
 * runner (pgvector is an optional external package for this PGlite version).
 */

/** Status of one document's index row. */
export type DocumentIndexStatus = 'pending' | 'indexed' | 'skipped' | 'failed'

/**
 * Heading-aware chunks of a document body.
 *
 * `content_hash` is the hash of `content` (and the chunk's position) so the indexer can reuse a
 * chunk and its embedding when the document is edited elsewhere. `embedding_model` identifies the
 * provider/model pair; a change invalidates every vector.
 */
export const document_chunks = pgTable(
  'document_chunks',
  {
    id: serial().primaryKey().notNull(),
    doc_id: integer().notNull(),
    chunk_index: integer().notNull(),
    heading: text(),
    content: text().notNull(),
    content_hash: text().notNull(),
    token_count: integer().default(0),
    embedding: real().array(),
    embedding_model: text(),
    embedded_at: timestamp({ mode: 'string' }),
    created_at: timestamp({ mode: 'string' }).defaultNow(),
    updated_at: timestamp({ mode: 'string' }).defaultNow()
  },
  (table) => [
    foreignKey({
      columns: [table.doc_id],
      foreignColumns: [documents.id],
      name: 'document_chunks_doc_id_fkey'
    }).onDelete('cascade'),
    unique('document_chunks_doc_index_key').on(table.doc_id, table.chunk_index),
    index('idx_document_chunks_doc').using('btree', table.doc_id.asc().nullsLast().op('int4_ops')),
    index('idx_document_chunks_hash').using(
      'btree',
      table.content_hash.asc().nullsLast().op('text_ops')
    ),
    index('idx_document_chunks_model').using(
      'btree',
      table.embedding_model.asc().nullsLast().op('text_ops')
    )
  ]
)

/**
 * Per-document index state, including the mean-pooled document vector used for fast semantic
 * document recall. One row per document; deleted with the document.
 */
export const document_index_state = pgTable(
  'document_index_state',
  {
    doc_id: integer().primaryKey().notNull(),
    content_hash: text().notNull(),
    embedding_model: text(),
    embedding: real().array(),
    dim: integer().default(0),
    chunk_count: integer().default(0),
    embedded_chunks: integer().default(0),
    status: text().$type<DocumentIndexStatus>().default('pending').notNull(),
    error: text(),
    updated_at: timestamp({ mode: 'string' }).defaultNow()
  },
  (table) => [
    foreignKey({
      columns: [table.doc_id],
      foreignColumns: [documents.id],
      name: 'document_index_state_doc_id_fkey'
    }).onDelete('cascade'),
    index('idx_document_index_state_model').using(
      'btree',
      table.embedding_model.asc().nullsLast().op('text_ops')
    )
  ]
)

/**
 * Content-addressed embedding cache. The key is `(content_hash, model_key)` where `content_hash`
 * covers the exact input text and `model_key` is `provider:model`. Shared by documents and graph
 * entities so identical text is embedded once.
 */
export const embedding_cache = pgTable(
  'embedding_cache',
  {
    content_hash: text().notNull(),
    model_key: text().notNull(),
    dim: integer().notNull(),
    embedding: real().array().notNull(),
    created_at: timestamp({ mode: 'string' }).defaultNow()
  },
  (table) => [
    primaryKey({
      columns: [table.content_hash, table.model_key],
      name: 'embedding_cache_pkey'
    }),
    index('idx_embedding_cache_model').using(
      'btree',
      table.model_key.asc().nullsLast().op('text_ops')
    )
  ]
)
