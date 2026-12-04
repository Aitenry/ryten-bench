import { pgTable, text, timestamp, integer, real, index, foreignKey } from 'drizzle-orm/pg-core'
import { graph_entities } from './graph'

/**
 * Semantic index for graph entities.
 *
 * Entity search used to be lexical only, while document search already had vectors. This table
 * stores one normalized embedding per entity (name + type + aliases + description) so
 * `materials_graph` can recall entities that do not contain the exact query words. Embeddings are
 * native `real[]` arrays for the same portability reason as document chunks.
 */
export const graph_entity_index = pgTable(
  'graph_entity_index',
  {
    entity_id: integer().primaryKey().notNull(),
    embedding_model: text().notNull(),
    embedding: real().array().notNull(),
    dim: integer().default(0),
    /** Hash of the embedded entity text; a name/alias/description change invalidates the row. */
    text_hash: text().notNull(),
    updated_at: timestamp({ mode: 'string' }).defaultNow()
  },
  (table) => [
    foreignKey({
      columns: [table.entity_id],
      foreignColumns: [graph_entities.id],
      name: 'graph_entity_index_entity_id_fkey'
    }).onDelete('cascade'),
    index('idx_graph_entity_index_model').using(
      'btree',
      table.embedding_model.asc().nullsLast().op('text_ops')
    )
  ]
)
