import { eq, sql } from 'drizzle-orm'
import { withOrm } from '../../orm'
import { topic_todos } from '../../schema'

/** Persisted conversation task-list row */
export type TopicTodoRow = typeof topic_todos.$inferSelect

/**
 * Read a topic's persisted task list.
 * @param topicId - owning topic.
 * @returns the row, or `null` when the topic never wrote a list.
 */
export async function getTopicTodos(topicId: number): Promise<TopicTodoRow | null> {
  return withOrm('getTopicTodos', async (db) => {
    const rows = await db
      .select()
      .from(topic_todos)
      .where(eq(topic_todos.topic_id, topicId))
      .limit(1)
    return rows[0] ?? null
  })
}

/**
 * Write/overwrite a topic's task list (one row per topic).
 * @param topicId - owning topic.
 * @param items - JSON-encoded `TodoItem[]`.
 */
export async function upsertTopicTodos(topicId: number, items: string): Promise<void> {
  await withOrm('upsertTopicTodos', async (db) => {
    await db
      .insert(topic_todos)
      .values({ topic_id: topicId, items })
      .onConflictDoUpdate({
        target: topic_todos.topic_id,
        set: { items, updated_at: sql`now()` }
      })
  })
}

/**
 * Delete a topic's persisted task list (topic deletion or an intentional clear).
 * @param topicId - owning topic.
 */
export async function deleteTopicTodos(topicId: number): Promise<void> {
  await withOrm('deleteTopicTodos', async (db) => {
    await db.delete(topic_todos).where(eq(topic_todos.topic_id, topicId))
  })
}
