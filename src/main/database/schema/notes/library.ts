import { sql } from 'drizzle-orm'
import {
  pgTable,
  serial,
  text,
  timestamp,
  integer,
  index,
  foreignKey,
  check,
  uniqueIndex
} from 'drizzle-orm/pg-core'
// Relative imports for drizzle-kit (it does not resolve tsconfig paths).
import { images } from '../common'
import { documents } from './document'
import { todo_items } from './todo'

/**
 * Unified multi-library schema.
 *
 * A library is a self-contained tree of folders plus a mixed list of placed documents and todos.
 * The library root is implicit: entries with `folder_id IS NULL` live at the root of their library.
 * Documents and todos keep their own content tables; `library_entries` only owns placement and
 * manual ordering, so each item has at most one parent across all libraries.
 */

/** Library table (global data, not isolated per workspace) */
export const libraries = pgTable(
  'libraries',
  {
    id: serial().primaryKey().notNull(),
    name: text().notNull(),
    summary: text(),
    sort_order: integer().default(0),
    created_at: timestamp({ mode: 'string' }).defaultNow(),
    updated_at: timestamp({ mode: 'string' }).defaultNow()
  },
  (table) => [index('idx_libraries_sort_order').using('btree', table.sort_order.asc().nullsLast().op('int4_ops'))]
)

/** Folder table: hierarchical within a single library; `library_id` keeps folders library-scoped. */
export const library_folders = pgTable(
  'library_folders',
  {
    id: serial().primaryKey().notNull(),
    library_id: integer().notNull(),
    parent_id: integer(),
    name: text().notNull(),
    summary: text(),
    tags: text(),
    image_id: text(),
    sort_order: integer().default(0),
    created_at: timestamp({ mode: 'string' }).defaultNow(),
    updated_at: timestamp({ mode: 'string' }).defaultNow()
  },
  (table) => [
    index('idx_library_folders_library_parent').using(
      'btree',
      table.library_id.asc().nullsLast().op('int4_ops'),
      table.parent_id.asc().nullsLast().op('int4_ops'),
      table.sort_order.asc().nullsLast().op('int4_ops')
    ),
    index('idx_library_folders_parent_name').using(
      'btree',
      table.parent_id.asc().nullsLast().op('int4_ops'),
      table.name.asc().nullsLast().op('text_ops')
    ),
    foreignKey({
      columns: [table.library_id],
      foreignColumns: [libraries.id],
      name: 'library_folders_library_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.parent_id],
      foreignColumns: [table.id],
      name: 'library_folders_parent_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.image_id],
      foreignColumns: [images.id],
      name: 'library_folders_image_id_fkey'
    })
  ]
)

/** Placement entry: exactly one of document_id/todo_id is set; unique per item. */
export const library_entries = pgTable(
  'library_entries',
  {
    id: serial().primaryKey().notNull(),
    library_id: integer().notNull(),
    folder_id: integer(),
    document_id: integer(),
    todo_id: integer(),
    sort_order: integer().default(0),
    created_at: timestamp({ mode: 'string' }).defaultNow(),
    updated_at: timestamp({ mode: 'string' }).defaultNow()
  },
  (table) => [
    check(
      'library_entries_one_item_check',
      sql`(((document_id IS NOT NULL)::int + (todo_id IS NOT NULL)::int) = 1)`
    ),
    uniqueIndex('uq_library_entries_document')
      .on(table.document_id)
      .where(sql`${table.document_id} IS NOT NULL`),
    uniqueIndex('uq_library_entries_todo')
      .on(table.todo_id)
      .where(sql`${table.todo_id} IS NOT NULL`),
    index('idx_library_entries_library_folder').using(
      'btree',
      table.library_id.asc().nullsLast().op('int4_ops'),
      table.folder_id.asc().nullsLast().op('int4_ops')
    ),
    index('idx_library_entries_folder').using(
      'btree',
      table.folder_id.asc().nullsLast().op('int4_ops')
    ),
    foreignKey({
      columns: [table.library_id],
      foreignColumns: [libraries.id],
      name: 'library_entries_library_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.folder_id],
      foreignColumns: [library_folders.id],
      name: 'library_entries_folder_id_fkey'
    }).onDelete('set null'),
    foreignKey({
      columns: [table.document_id],
      foreignColumns: [documents.id],
      name: 'library_entries_document_id_fkey'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.todo_id],
      foreignColumns: [todo_items.id],
      name: 'library_entries_todo_id_fkey'
    }).onDelete('cascade')
  ]
)
