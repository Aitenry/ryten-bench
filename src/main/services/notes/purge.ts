import { inArray, isNotNull } from 'drizzle-orm'
import logger from 'electron-log'
import { settingsStore } from '../../context'
import { withOrm } from '../../database/orm'
import { images, node_positions } from '../../database/schema/common'
import { documents, documents_content } from '../../database/schema/notes/document'
import {
  graph_build_jobs,
  graph_entities,
  graph_relations
} from '../../database/schema/notes/graph'
import {
  libraries,
  library_entries,
  library_folders
} from '../../database/schema/notes/library'
import { task_dependencies, todo_items } from '../../database/schema/notes/todo'

/**
 * **Self-purge data** implementation for the notes plugin (contributed via `plugin.purge`).
 *
 * Called by the host when the plugin is uninstalled and the user checked "also delete all data for
 * this plugin". The plugin owns documents, todos, libraries/folders/entries, graph data and the
 * images referenced by document bodies, todo covers and folder covers; music cover images are
 * untouched. Tables are never dropped (migrations stay centrally managed).
 */
export async function purgeHomeData(): Promise<void> {
  const counts = await withOrm('purgeHomeData.deleteRows', async (db) =>
    db.transaction(async (tx) => {
      // 1. Collect image ids owned by the notes domain before deleting the referencing rows.
      const imageIds = new Set<string>()
      const docImages = await tx
        .select({ image_id: documents_content.image_id })
        .from(documents_content)
        .where(isNotNull(documents_content.image_id))
      for (const row of docImages) if (row.image_id) imageIds.add(row.image_id)
      const todoImages = await tx
        .select({ image_id: todo_items.image_id })
        .from(todo_items)
        .where(isNotNull(todo_items.image_id))
      for (const row of todoImages) if (row.image_id) imageIds.add(row.image_id)
      const folderImages = await tx
        .select({ image_id: library_folders.image_id })
        .from(library_folders)
        .where(isNotNull(library_folders.image_id))
      for (const row of folderImages) if (row.image_id) imageIds.add(row.image_id)

      // 2. Graph (hangs off the library scope).
      const relations = await tx.delete(graph_relations).returning({ id: graph_relations.id })
      const entities = await tx.delete(graph_entities).returning({ id: graph_entities.id })
      const jobs = await tx.delete(graph_build_jobs).returning({ id: graph_build_jobs.id })

      // 3. Library placements, documents and todo content.
      const entries = await tx
        .delete(library_entries)
        .returning({ id: library_entries.id })
      const contents = await tx
        .delete(documents_content)
        .returning({ id: documents_content.id })
      const docs = await tx.delete(documents).returning({ id: documents.id })
      const deps = await tx
        .delete(task_dependencies)
        .returning({ id: task_dependencies.id })
      const todos = await tx.delete(todo_items).returning({ id: todo_items.id })
      const folders = await tx
        .delete(library_folders)
        .returning({ id: library_folders.id })
      const libs = await tx.delete(libraries).returning({ id: libraries.id })

      // 4. Canvas positions + images referenced only by this domain.
      const positions = await tx
        .delete(node_positions)
        .returning({ node_id: node_positions.node_id })
      const removedImages =
        imageIds.size > 0
          ? await tx
              .delete(images)
              .where(inArray(images.id, [...imageIds]))
              .returning({ id: images.id })
          : []

      return {
        relations: relations.length,
        entities: entities.length,
        jobs: jobs.length,
        entries: entries.length,
        contents: contents.length,
        docs: docs.length,
        deps: deps.length,
        todos: todos.length,
        folders: folders.length,
        libraries: libs.length,
        positions: positions.length,
        images: removedImages.length
      }
    })
  )

  settingsStore.delete('graph')

  logger.info(
    `[notes] Purged plugin data: docs ${counts.docs}, contents ${counts.contents}, ` +
      `libraries ${counts.libraries}, folders ${counts.folders}, entries ${counts.entries}, ` +
      `graph entities ${counts.entities}, graph relations ${counts.relations}, build jobs ${counts.jobs}, ` +
      `todos ${counts.todos}, todo dependencies ${counts.deps}, canvas positions ${counts.positions}, ` +
      `images ${counts.images} (table schema untouched)`
  )
}
