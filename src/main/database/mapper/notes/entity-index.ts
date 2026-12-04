import { and, count, eq, sql } from 'drizzle-orm'
import { withOrm } from '../../orm'
import { graph_entities, graph_entity_index } from '../../schema'

/** One entity vector loaded for the in-memory semantic cache. */
export interface EntityVectorRow {
  entityId: number
  embedding: number[]
  dim: number
}

/** Entity id + wiki id for the indexer work queue. */
export interface EntityIndexTask {
  entityId: number
  wikiId: number
}

/** Aggregate entity-index counters (settings / diagnostics). */
export interface EntityIndexStats {
  entities: number
  indexedEntities: number
}

/** Load every entity vector produced by the current model. */
async function loadEntityVectors(modelKey: string): Promise<EntityVectorRow[]> {
  return withOrm('loadEntityVectors', async (db) => {
    const rows = await db
      .select({
        entityId: graph_entity_index.entity_id,
        embedding: graph_entity_index.embedding,
        dim: graph_entity_index.dim
      })
      .from(graph_entity_index)
      .where(eq(graph_entity_index.embedding_model, modelKey))
    return rows
      .filter((row) => Array.isArray(row.embedding) && row.embedding.length > 0)
      .map((row) => ({
        entityId: row.entityId,
        embedding: row.embedding,
        dim: row.dim ?? row.embedding.length
      }))
  })
}

/** Insert or replace one entity vector. */
async function upsertEntityIndex(input: {
  entityId: number
  modelKey: string
  embedding: number[]
  dim: number
  textHash: string
}): Promise<void> {
  await withOrm('upsertEntityIndex', async (db) => {
    await db
      .insert(graph_entity_index)
      .values({
        entity_id: input.entityId,
        embedding_model: input.modelKey,
        embedding: input.embedding,
        dim: input.dim,
        text_hash: input.textHash,
        updated_at: new Date().toISOString()
      })
      .onConflictDoUpdate({
        target: graph_entity_index.entity_id,
        set: {
          embedding_model: input.modelKey,
          embedding: input.embedding,
          dim: input.dim,
          text_hash: input.textHash,
          updated_at: new Date().toISOString()
        }
      })
  })
}

/** Multi-row upsert for the indexer (one statement per chunk instead of one per entity). */
async function upsertEntityIndexBatch(
  entries: Array<{
    entityId: number
    modelKey: string
    embedding: number[]
    dim: number
    textHash: string
  }>
): Promise<void> {
  if (entries.length === 0) return
  await withOrm('upsertEntityIndexBatch', async (db) => {
    const BATCH = 100
    for (let i = 0; i < entries.length; i += BATCH) {
      const batch = entries.slice(i, i + BATCH)
      await db
        .insert(graph_entity_index)
        .values(
          batch.map((entry) => ({
            entity_id: entry.entityId,
            embedding_model: entry.modelKey,
            embedding: entry.embedding,
            dim: entry.dim,
            text_hash: entry.textHash,
            updated_at: new Date().toISOString()
          }))
        )
        .onConflictDoUpdate({
          target: graph_entity_index.entity_id,
          set: {
            embedding_model: sql`excluded.embedding_model`,
            embedding: sql`excluded.embedding`,
            dim: sql`excluded.dim`,
            text_hash: sql`excluded.text_hash`,
            updated_at: sql`excluded.updated_at`
          }
        })
    }
  })
}

/**
 * Entities whose index row is missing, produced by another model, or describes different text.
 * Newest entities first; bounded so the indexer can run in small batches.
 */
async function listEntitiesNeedingIndex(options: {
  modelKey: string
  limit?: number
  wikiId?: number
}): Promise<EntityIndexTask[]> {
  return withOrm('listEntitiesNeedingIndex', async (db) => {
    const conditions = [
      sql`(i.entity_id is null
        or i.embedding_model <> ${options.modelKey}
        or i.text_hash <> md5(
          coalesce(ge.name, '') || chr(1) ||
          coalesce(ge.type, '') || chr(1) ||
          coalesce(ge.aliases, '') || chr(1) ||
          coalesce(ge.description, '')
        ))`
    ]
    if (options.wikiId != null && options.wikiId > 0) {
      conditions.push(sql`ge.wiki_id = ${options.wikiId}`)
    }
    const rows = await db.execute<{ id: number; wiki_id: number }>(sql`
      SELECT ge.id, ge.wiki_id
      FROM graph_entities ge
      LEFT JOIN graph_entity_index i ON i.entity_id = ge.id
      WHERE ${and(...conditions)}
      ORDER BY ge.updated_at DESC NULLS LAST, ge.id DESC
      LIMIT ${Math.min(2000, Math.max(1, options.limit ?? 200))}
    `)
    return rows.rows.map((row) => ({ entityId: Number(row.id), wikiId: Number(row.wiki_id) }))
  })
}

/** Drop every entity vector (manual rebuild; the entity rows themselves are untouched). */
async function clearEntityIndex(): Promise<void> {
  await withOrm('clearEntityIndex', async (db) => {
    await db.delete(graph_entity_index)
  })
}

/** Delete index rows for entities that were removed or no longer belong to a wiki. */
async function deleteOrphanEntityIndex(): Promise<number> {
  return withOrm('deleteOrphanEntityIndex', async (db) => {
    const removed = await db
      .delete(graph_entity_index)
      .where(
        sql`not exists (
          select 1 from graph_entities ge where ge.id = ${graph_entity_index.entity_id}
        )`
      )
      .returning({ entityId: graph_entity_index.entity_id })
    return removed.length
  })
}

/** Index counters for the current model (indexed entities are model-specific). */
async function getEntityIndexStats(modelKey: string): Promise<EntityIndexStats> {
  return withOrm('getEntityIndexStats', async (db) => {
    const [entityRow] = await db.select({ entities: count() }).from(graph_entities)
    const [indexedRow] = await db
      .select({ indexed: count() })
      .from(graph_entity_index)
      .where(eq(graph_entity_index.embedding_model, modelKey))
    return {
      entities: Number(entityRow?.entities) || 0,
      indexedEntities: Number(indexedRow?.indexed) || 0
    }
  })
}

export {
  loadEntityVectors,
  upsertEntityIndex,
  upsertEntityIndexBatch,
  listEntitiesNeedingIndex,
  clearEntityIndex,
  deleteOrphanEntityIndex,
  getEntityIndexStats
}
