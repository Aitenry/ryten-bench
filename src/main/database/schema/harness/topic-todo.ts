import { foreignKey, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { harness_topic } from './harness'

/**
 * Persisted conversation task list (`write_todos`), one row per topic.
 *
 * Why a separate table instead of a `harness_topic` column: the list changes on every model write,
 * while the topic row carries activity ordering (`updated_at`) and settings; a side table keeps
 * those write paths apart and cascades away with the topic.
 */
export const topic_todos = pgTable(
  'topic_todos',
  {
    topic_id: integer().primaryKey().notNull(),
    /** JSON-encoded `TodoItem[]` (content/status/activeForm), the same shape the tools use. */
    items: text().notNull(),
    updated_at: timestamp({ mode: 'string' }).defaultNow()
  },
  (table) => [
    foreignKey({
      columns: [table.topic_id],
      foreignColumns: [harness_topic.id],
      name: 'topic_todos_topic_id_fkey'
    }).onDelete('cascade')
  ]
)
