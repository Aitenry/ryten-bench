import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { withOrm } from '../../orm'
import { graph_build_jobs, graph_entities, graph_relations } from '../../schema'
import type { GraphScope } from '../../../../shared/notes/types'

// --- Type definitions (all inferred from the schema) ---

export type GraphEntity = typeof graph_entities.$inferSelect
export type GraphRelation = typeof graph_relations.$inferSelect
export type GraphBuildJob = typeof graph_build_jobs.$inferSelect

export interface GraphData {
  entities: GraphEntity[]
  relations: GraphRelation[]
}

function scopeFolder(scope: GraphScope): number | null {
  return scope.folderId ?? null
}

function scopeLabel(scope: GraphScope): string {
  return `${scope.libraryId}:${scopeFolder(scope) ?? 'root'}`
}

/** Ensure a valid JSON array string is written to source_note_ids */
function toSourceNoteIds(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/**
 * SQL predicate: every source document of the graph row still lives in the row's library scope
 * (the graph's folder root subtree, or any folder when `folder_id IS NULL`).
 */
function sourceDocsInScope(alias: 'ge' | 'gr'): SQL {
  const prefix = sql.raw(alias)
  return sql`
    EXISTS (
      SELECT 1
      FROM jsonb_array_elements(COALESCE(${prefix}.source_note_ids, '[]')::jsonb) src
      WHERE (src)::int IN (
        SELECT le.document_id
        FROM library_entries le
        WHERE le.library_id = ${prefix}.library_id
          AND le.document_id IS NOT NULL
          AND (
            ${prefix}.folder_id IS NULL
            OR le.folder_id IN (
              WITH RECURSIVE tree(id) AS (
                SELECT id FROM library_folders WHERE id = ${prefix}.folder_id
                UNION ALL
                SELECT f.id FROM library_folders f JOIN tree t ON f.parent_id = t.id
              )
              SELECT id FROM tree
            )
          )
      )
    )
  `
}

function entityScopeCondition(scope: GraphScope): SQL {
  const folder = scopeFolder(scope)
  return and(
    eq(graph_entities.library_id, scope.libraryId),
    folder === null ? isNull(graph_entities.folder_id) : eq(graph_entities.folder_id, folder)
  )!
}

function relationScopeCondition(scope: GraphScope): SQL {
  const folder = scopeFolder(scope)
  return and(
    eq(graph_relations.library_id, scope.libraryId),
    folder === null ? isNull(graph_relations.folder_id) : eq(graph_relations.folder_id, folder)
  )!
}

function jobScopeCondition(scope: GraphScope): SQL {
  const folder = scopeFolder(scope)
  return and(
    eq(graph_build_jobs.library_id, scope.libraryId),
    folder === null ? isNull(graph_build_jobs.folder_id) : eq(graph_build_jobs.folder_id, folder)
  )!
}

// ==================== Entity CRUD ====================

async function getEntitiesByScope(
  scope: GraphScope,
  typeFilter?: string,
  noteIds?: number[]
): Promise<GraphEntity[]> {
  return withOrm('getEntitiesByScope', async (db) => {
    const folder = scopeFolder(scope)
    const folderCondition =
      folder === null ? sql`AND ge.folder_id IS NULL` : sql`AND ge.folder_id = ${folder}`
    const typeCondition = typeFilter ? sql` AND ge.type = ${typeFilter}` : sql``
    const noteCondition =
      noteIds && noteIds.length > 0
        ? sql` AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(COALESCE(ge.source_note_ids, '[]')::jsonb) a
              CROSS JOIN jsonb_array_elements(${JSON.stringify(noteIds)}::jsonb) b
              WHERE a = b
            )`
        : sql``

    const result = await db.execute<GraphEntity>(sql`
      SELECT ge.* FROM graph_entities ge
      WHERE ge.library_id = ${scope.libraryId}
      ${folderCondition}
      AND ${sourceDocsInScope('ge')}
      ${typeCondition}
      ${noteCondition}
      ORDER BY ge.name
    `)
    return result.rows
  })
}

/** Batch entity lookup used when merging lexical candidates with semantic hits. */
async function getEntitiesByIds(ids: number[]): Promise<GraphEntity[]> {
  if (ids.length === 0) return []
  return withOrm('getEntitiesByIds', async (db) => {
    return db.select().from(graph_entities).where(inArray(graph_entities.id, ids))
  })
}

async function getEntityById(id: number): Promise<GraphEntity | null> {
  return withOrm('getEntityById', async (db) => {
    const rows = await db.select().from(graph_entities).where(eq(graph_entities.id, id)).limit(1)
    return rows[0] ?? null
  })
}

async function searchEntities(scope: GraphScope, query: string): Promise<GraphEntity[]> {
  return withOrm('searchEntities', async (db) => {
    const escaped = query.replace(/[\\%_]/g, (m) => `\\${m}`)
    const pattern = `%${escaped}%`
    const folder = scopeFolder(scope)
    const folderCondition =
      folder === null ? sql`AND ge.folder_id IS NULL` : sql`AND ge.folder_id = ${folder}`
    const result = await db.execute<GraphEntity>(sql`
      SELECT ge.* FROM graph_entities ge
      WHERE ge.library_id = ${scope.libraryId}
      ${folderCondition}
      AND ${sourceDocsInScope('ge')}
      AND (
        ge.name ILIKE ${pattern}
        OR ge.aliases ILIKE ${pattern}
        OR ge.description ILIKE ${pattern}
      )
      ORDER BY ge.name
    `)
    return result.rows
  })
}

/**
 * Scoped entity search across one or more libraries in one query.
 * `folderId` narrows to graphs rooted at that exact folder scope; omit it to search all scopes.
 */
async function searchEntitiesAcrossScopes(options: {
  libraryIds?: number[]
  folderId?: number | null
  query: string
  type?: string
  limit?: number
}): Promise<GraphEntity[]> {
  return withOrm('searchEntitiesAcrossScopes', async (db) => {
    const conditions: SQL[] = []
    if (options.libraryIds && options.libraryIds.length > 0) {
      conditions.push(inArray(graph_entities.library_id, options.libraryIds))
    }
    if (options.folderId != null && options.folderId > 0) {
      conditions.push(sql`
        EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(graph_entities.source_note_ids, '[]')::jsonb) src
          JOIN library_entries le ON le.document_id = (src)::int
          WHERE le.library_id = graph_entities.library_id
            AND le.folder_id IN (
              WITH RECURSIVE tree(id) AS (
                SELECT id FROM library_folders WHERE id = ${options.folderId}
                UNION ALL
                SELECT f.id FROM library_folders f JOIN tree t ON f.parent_id = t.id
              )
              SELECT id FROM tree
            )
        )
      `)
    }
    conditions.push(sql`
      EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(graph_entities.source_note_ids, '[]')::jsonb) src
        WHERE (src)::int IN (
          SELECT le.document_id
          FROM library_entries le
          WHERE le.library_id = graph_entities.library_id
            AND le.document_id IS NOT NULL
            AND (
              graph_entities.folder_id IS NULL
              OR le.folder_id IN (
                WITH RECURSIVE tree(id) AS (
                  SELECT id FROM library_folders WHERE id = graph_entities.folder_id
                  UNION ALL
                  SELECT f.id FROM library_folders f JOIN tree t ON f.parent_id = t.id
                )
                SELECT id FROM tree
              )
            )
        )
      )
    `)
    if (options.type) conditions.push(eq(graph_entities.type, options.type))
    if (options.query) {
      const escaped = options.query.replace(/[\\%_]/g, (match) => `\\${match}`)
      const pattern = `%${escaped}%`
      conditions.push(
        or(
          ilike(graph_entities.name, pattern),
          ilike(graph_entities.aliases, pattern),
          ilike(graph_entities.description, pattern)
        )!
      )
    }

    return db
      .select()
      .from(graph_entities)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(graph_entities.name))
      .limit(Math.min(2000, Math.max(1, options.limit ?? 1000)))
  })
}

async function upsertEntity(
  entity: Omit<GraphEntity, 'id' | 'created_at' | 'updated_at'>
): Promise<number> {
  return withOrm('upsertEntity', async (db) => {
    const folderCondition =
      entity.folder_id === null
        ? isNull(graph_entities.folder_id)
        : eq(graph_entities.folder_id, entity.folder_id)
    const existing = await db
      .select({ id: graph_entities.id })
      .from(graph_entities)
      .where(
        and(
          eq(graph_entities.library_id, entity.library_id),
          folderCondition,
          eq(graph_entities.name, entity.name)
        )
      )
      .limit(1)

    if (existing.length > 0) {
      const id = existing[0].id
      await db
        .update(graph_entities)
        .set({
          type: entity.type,
          description: entity.description,
          aliases: entity.aliases,
          properties: entity.properties,
          confidence: entity.confidence,
          source_note_ids: entity.source_note_ids,
          updated_at: sql`now()`
        })
        .where(eq(graph_entities.id, id))
      return id
    }

    const rows = await db.insert(graph_entities).values(entity).returning({ id: graph_entities.id })
    return rows[0].id
  })
}

async function updateEntity(
  id: number,
  updates: Partial<Omit<GraphEntity, 'id' | 'created_at' | 'updated_at'>>
): Promise<boolean> {
  return withOrm('updateEntity', async (db) => {
    const patch: PgUpdateSetSource<typeof graph_entities> = {}
    if (updates.library_id !== undefined) patch.library_id = updates.library_id
    if (updates.folder_id !== undefined) patch.folder_id = updates.folder_id
    if (updates.name !== undefined) patch.name = updates.name
    if (updates.type !== undefined) patch.type = updates.type
    if (updates.description !== undefined) patch.description = updates.description
    if (updates.aliases !== undefined) patch.aliases = updates.aliases
    if (updates.properties !== undefined) patch.properties = updates.properties
    if (updates.confidence !== undefined) patch.confidence = updates.confidence
    if (updates.source_note_ids !== undefined) patch.source_note_ids = updates.source_note_ids

    if (Object.keys(patch).length === 0) return false

    patch.updated_at = sql`now()`
    const updated = await db
      .update(graph_entities)
      .set(patch)
      .where(eq(graph_entities.id, id))
      .returning({ id: graph_entities.id })
    return updated.length > 0
  })
}

async function deleteEntity(id: number): Promise<boolean> {
  return withOrm('deleteEntity', async (db) => {
    const deleted = await db
      .delete(graph_entities)
      .where(eq(graph_entities.id, id))
      .returning({ id: graph_entities.id })
    return deleted.length > 0
  })
}

async function deleteEntitiesByScope(scope: GraphScope): Promise<number> {
  return withOrm('deleteEntitiesByScope', async (db) => {
    const deleted = await db
      .delete(graph_entities)
      .where(entityScopeCondition(scope))
      .returning({ id: graph_entities.id })
    return deleted.length
  })
}

// ==================== Relation CRUD ====================

async function getRelationsByScope(scope: GraphScope, noteIds?: number[]): Promise<GraphRelation[]> {
  return withOrm('getRelationsByScope', async (db) => {
    const folder = scopeFolder(scope)
    const folderCondition =
      folder === null ? sql`AND gr.folder_id IS NULL` : sql`AND gr.folder_id = ${folder}`
    const noteCondition =
      noteIds && noteIds.length > 0
        ? sql` AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(COALESCE(gr.source_note_ids, '[]')::jsonb) a
              CROSS JOIN jsonb_array_elements(${JSON.stringify(noteIds)}::jsonb) b
              WHERE a = b
            )`
        : sql``

    const result = await db.execute<GraphRelation>(sql`
      SELECT gr.* FROM graph_relations gr
      WHERE gr.library_id = ${scope.libraryId}
      ${folderCondition}
      AND ${sourceDocsInScope('gr')}
      ${noteCondition}
    `)
    return result.rows
  })
}

/** Relation unique key: library_id + source_id + target_id + relation_type */
function relationKey(
  relation: Pick<GraphRelation, 'library_id' | 'source_id' | 'target_id' | 'relation_type'>
): SQL | undefined {
  return and(
    eq(graph_relations.library_id, relation.library_id),
    eq(graph_relations.source_id, relation.source_id),
    eq(graph_relations.target_id, relation.target_id),
    eq(graph_relations.relation_type, relation.relation_type)
  )
}

async function upsertRelation(relation: Omit<GraphRelation, 'id' | 'created_at'>): Promise<number> {
  return withOrm('upsertRelation', async (db) => {
    const existing = await db
      .select({ id: graph_relations.id })
      .from(graph_relations)
      .where(relationKey(relation))
      .limit(1)

    if (existing.length > 0) {
      const id = existing[0].id
      await db
        .update(graph_relations)
        .set({
          folder_id: relation.folder_id,
          description: relation.description,
          properties: relation.properties,
          confidence: relation.confidence,
          source_note_ids: relation.source_note_ids
        })
        .where(eq(graph_relations.id, id))
      return id
    }

    const rows = await db
      .insert(graph_relations)
      .values(relation)
      .returning({ id: graph_relations.id })
    return rows[0].id
  })
}

async function deleteRelation(id: number): Promise<boolean> {
  return withOrm('deleteRelation', async (db) => {
    const deleted = await db
      .delete(graph_relations)
      .where(eq(graph_relations.id, id))
      .returning({ id: graph_relations.id })
    return deleted.length > 0
  })
}

async function deleteRelationsByScope(scope: GraphScope): Promise<number> {
  return withOrm('deleteRelationsByScope', async (db) => {
    const deleted = await db
      .delete(graph_relations)
      .where(relationScopeCondition(scope))
      .returning({ id: graph_relations.id })
    return deleted.length
  })
}

// ==================== Build Job CRUD ====================

/**
 * Upsert a build job (one record per scope). Resets the scope's existing job to pending,
 * otherwise creates a new one.
 */
async function upsertBuildJob(scope: GraphScope, config?: Record<string, unknown>): Promise<number> {
  return withOrm('upsertBuildJob', async (db) => {
    const configValue = config ? JSON.stringify(config) : null
    return db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: graph_build_jobs.id })
        .from(graph_build_jobs)
        .where(jobScopeCondition(scope))
        .limit(1)
      if (existing.length > 0) {
        await tx
          .update(graph_build_jobs)
          .set({
            status: 'pending',
            config: configValue,
            total_notes: 0,
            processed_notes: 0,
            entity_count: 0,
            relation_count: 0,
            error_message: null,
            started_at: null,
            completed_at: null,
            created_at: sql`now()`
          })
          .where(eq(graph_build_jobs.id, existing[0].id))
        return existing[0].id
      }
      const rows = await tx
        .insert(graph_build_jobs)
        .values({
          library_id: scope.libraryId,
          folder_id: scopeFolder(scope),
          status: 'pending',
          config: configValue
        })
        .returning({ id: graph_build_jobs.id })
      return rows[0].id
    })
  })
}

async function updateBuildJob(
  id: number,
  updates: Partial<
    Pick<
      GraphBuildJob,
      | 'status'
      | 'total_notes'
      | 'processed_notes'
      | 'entity_count'
      | 'relation_count'
      | 'error_message'
      | 'processed_note_ids'
      | 'started_at'
      | 'completed_at'
    >
  >
): Promise<boolean> {
  return withOrm('updateBuildJob', async (db) => {
    const patch: PgUpdateSetSource<typeof graph_build_jobs> = {}
    if (updates.status !== undefined) patch.status = updates.status
    if (updates.total_notes !== undefined) patch.total_notes = updates.total_notes
    if (updates.processed_notes !== undefined) patch.processed_notes = updates.processed_notes
    if (updates.entity_count !== undefined) patch.entity_count = updates.entity_count
    if (updates.relation_count !== undefined) patch.relation_count = updates.relation_count
    if (updates.error_message !== undefined) patch.error_message = updates.error_message
    if (updates.processed_note_ids !== undefined) {
      patch.processed_note_ids = updates.processed_note_ids
    }

    if (updates.status === 'running' && !updates.started_at) {
      patch.started_at = sql`now()`
    }
    if (updates.status === 'completed' || updates.status === 'failed') {
      patch.completed_at = sql`now()`
    }

    if (Object.keys(patch).length === 0) return false

    const updated = await db
      .update(graph_build_jobs)
      .set(patch)
      .where(eq(graph_build_jobs.id, id))
      .returning({ id: graph_build_jobs.id })
    return updated.length > 0
  })
}

async function getBuildJobByScope(scope: GraphScope): Promise<GraphBuildJob | null> {
  return withOrm('getBuildJobByScope', async (db) => {
    const rows = await db
      .select()
      .from(graph_build_jobs)
      .where(jobScopeCondition(scope))
      .limit(1)
    return rows[0] ?? null
  })
}

async function getLatestBuildJob(scope: GraphScope): Promise<GraphBuildJob | null> {
  return withOrm('getLatestBuildJob', async (db) => {
    const rows = await db
      .select()
      .from(graph_build_jobs)
      .where(jobScopeCondition(scope))
      .orderBy(desc(graph_build_jobs.created_at))
      .limit(1)
    return rows[0] ?? null
  })
}

// ==================== Batch Operations ====================

/**
 * Batch upsert entities (completed in a single transaction, greatly improving performance).
 * Returns a mapping of entity name → entity id.
 */
async function batchUpsertEntities(
  entities: Omit<GraphEntity, 'id' | 'created_at' | 'updated_at'>[]
): Promise<Map<string, number>> {
  const nameToId = new Map<string, number>()
  if (entities.length === 0) return nameToId

  return withOrm('batchUpsertEntities', async (db) => {
    await db.transaction(async (tx) => {
      const libraryIds = [...new Set(entities.map((e) => e.library_id))]
      const names = entities.map((e) => e.name)

      const existingRows = await tx
        .select({
          id: graph_entities.id,
          name: graph_entities.name,
          library_id: graph_entities.library_id,
          folder_id: graph_entities.folder_id
        })
        .from(graph_entities)
        .where(
          and(inArray(graph_entities.library_id, libraryIds), inArray(graph_entities.name, names))
        )

      const existingMap = new Map<string, number>()
      for (const row of existingRows) {
        existingMap.set(`${row.library_id}:${row.folder_id ?? 'root'}:${row.name}`, row.id)
      }

      for (const entity of entities) {
        const key = `${entity.library_id}:${entity.folder_id ?? 'root'}:${entity.name}`
        const existingId = existingMap.get(key)
        if (existingId !== undefined) {
          nameToId.set(entity.name, existingId)
          await tx
            .update(graph_entities)
            .set({
              type: entity.type,
              description: entity.description,
              aliases: entity.aliases,
              properties: entity.properties,
              confidence: entity.confidence,
              source_note_ids: sql`COALESCE((
                SELECT jsonb_agg(DISTINCT elem)::text
                FROM jsonb_array_elements(
                  COALESCE(${graph_entities.source_note_ids}::jsonb, '[]'::jsonb) || ${toSourceNoteIds(entity.source_note_ids)}::jsonb
                ) AS elem
              ), '[]')`,
              updated_at: sql`now()`
            })
            .where(eq(graph_entities.id, existingId))
        } else {
          const rows = await tx
            .insert(graph_entities)
            .values(entity)
            .returning({ id: graph_entities.id })
          const id = rows[0].id
          nameToId.set(entity.name, id)
          existingMap.set(key, id)
        }
      }
    })
    return nameToId
  })
}

/**
 * Merge two `source_note_ids` segments (JSON array strings) and return a JSON string deduplicated
 * by element.
 */
function mergeSourceNoteIds(a: string | null, b: string | null): string | null {
  const parse = (value: string | null): unknown[] => {
    if (!value) return []
    try {
      const parsed: unknown = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  const merged = new Map<string, unknown>()
  for (const item of [...parse(a), ...parse(b)]) {
    if (item === null || item === undefined) continue
    const key = typeof item === 'object' ? JSON.stringify(item) : String(item)
    if (!merged.has(key)) merged.set(key, item)
  }
  return merged.size > 0 ? JSON.stringify([...merged.values()]) : null
}

/**
 * Batch upsert relations (in a single statement), relying on `uq_graph_relations_key`
 * (library_id/source_id/target_id/relation_type) and merging duplicate batch members' sources.
 */
async function batchUpsertRelations(
  relations: Omit<GraphRelation, 'id' | 'created_at'>[]
): Promise<number> {
  if (relations.length === 0) return 0

  return withOrm('batchUpsertRelations', async (db) => {
    const deduped = new Map<string, Omit<GraphRelation, 'id' | 'created_at'>>()
    for (const relation of relations) {
      const key = `${relation.library_id}:${relation.source_id}:${relation.target_id}:${relation.relation_type}`
      const next: Omit<GraphRelation, 'id' | 'created_at'> = {
        ...relation,
        source_note_ids: toSourceNoteIds(relation.source_note_ids)
      }
      const previous = deduped.get(key)
      deduped.set(
        key,
        previous
          ? {
              ...next,
              source_note_ids: mergeSourceNoteIds(previous.source_note_ids, next.source_note_ids)
            }
          : next
      )
    }

    const values = [...deduped.values()]
    await db
      .insert(graph_relations)
      .values(values)
      .onConflictDoUpdate({
        target: [
          graph_relations.library_id,
          graph_relations.source_id,
          graph_relations.target_id,
          graph_relations.relation_type
        ],
        set: {
          folder_id: sql`excluded.folder_id`,
          description: sql`excluded.description`,
          properties: sql`excluded.properties`,
          confidence: sql`excluded.confidence`,
          source_note_ids: sql`excluded.source_note_ids`
        }
      })
    return values.length
  })
}

// ==================== Aggregate ====================

async function getFullGraphData(
  scope: GraphScope,
  typeFilter?: string,
  noteIds?: number[]
): Promise<GraphData> {
  const [entities, relations] = await Promise.all([
    getEntitiesByScope(scope, typeFilter, noteIds),
    getRelationsByScope(scope, noteIds)
  ])
  return { entities, relations }
}

async function batchUpdateEntityConfidence(
  updates: Array<{ id: number; confidence: number }>
): Promise<void> {
  if (updates.length === 0) return

  await withOrm('batchUpdateEntityConfidence', async (db) => {
    await db.transaction(async (tx) => {
      const byConfidence = new Map<number, number[]>()
      for (const { id, confidence } of updates) {
        const bucket = byConfidence.get(confidence)
        if (bucket) bucket.push(id)
        else byConfidence.set(confidence, [id])
      }
      for (const [confidence, ids] of byConfidence) {
        await tx
          .update(graph_entities)
          .set({ confidence, updated_at: sql`now()` })
          .where(inArray(graph_entities.id, ids))
      }
    })
  })
}

/**
 * Persist entity merge results (used by the disambiguation merge stage of build-graph).
 */
async function persistEntityMerges(
  scope: GraphScope,
  merged: Array<{
    name: string
    type: string
    description: string
    aliases: string[]
    confidence: number
    source_doc_ids: number[]
  }>,
  renameMap: Map<string, string>
): Promise<Map<string, number>> {
  const nameToId = new Map<string, number>()
  if (merged.length === 0) return nameToId
  const folder = scopeFolder(scope)

  return withOrm('persistEntityMerges', async (db) => {
    await db.transaction(async (tx) => {
      const existingRows = await tx
        .select({
          id: graph_entities.id,
          name: graph_entities.name,
          source_note_ids: graph_entities.source_note_ids
        })
        .from(graph_entities)
        .where(entityScopeCondition(scope))

      const rowsByName = new Map<string, { id: number; sourceIds: number[] }>()
      for (const row of existingRows) {
        let sourceIds: number[] = []
        if (row.source_note_ids) {
          try {
            const parsed = JSON.parse(row.source_note_ids)
            if (Array.isArray(parsed)) sourceIds = parsed as number[]
          } catch {
            sourceIds = []
          }
        }
        rowsByName.set(row.name, { id: row.id, sourceIds })
      }

      const removedByCanonical = new Map<string, string[]>()
      for (const [oldName, canonical] of renameMap) {
        if (oldName === canonical) continue
        const list = removedByCanonical.get(canonical)
        if (list) list.push(oldName)
        else removedByCanonical.set(canonical, [oldName])
      }

      for (const entity of merged) {
        const canonical = entity.name
        const existing = rowsByName.get(canonical)
        const removed = removedByCanonical.get(canonical) ?? []

        const unionSourceIds = new Set<number>(entity.source_doc_ids)
        if (existing) {
          for (const id of existing.sourceIds) unionSourceIds.add(id)
        }
        for (const oldName of removed) {
          const oldRow = rowsByName.get(oldName)
          if (oldRow) {
            for (const id of oldRow.sourceIds) unionSourceIds.add(id)
          }
        }
        const sourceIds = [...unionSourceIds]

        let canonicalId: number
        if (existing) {
          canonicalId = existing.id
          await tx
            .update(graph_entities)
            .set({
              type: entity.type,
              description: entity.description,
              aliases: JSON.stringify(entity.aliases),
              properties: null,
              confidence: entity.confidence,
              source_note_ids: JSON.stringify(sourceIds),
              updated_at: sql`now()`
            })
            .where(eq(graph_entities.id, canonicalId))
        } else {
          const inserted = await tx
            .insert(graph_entities)
            .values({
              library_id: scope.libraryId,
              folder_id: folder,
              name: canonical,
              type: entity.type,
              description: entity.description,
              aliases: JSON.stringify(entity.aliases),
              properties: null,
              confidence: entity.confidence,
              source_note_ids: JSON.stringify(sourceIds)
            })
            .returning({ id: graph_entities.id })
          canonicalId = inserted[0].id
          rowsByName.set(canonical, { id: canonicalId, sourceIds })
        }
        nameToId.set(canonical, canonicalId)

        for (const oldName of removed) {
          const oldRow = rowsByName.get(oldName)
          if (!oldRow || oldRow.id === canonicalId) continue
          await tx
            .update(graph_relations)
            .set({ source_id: canonicalId })
            .where(
              and(
                relationScopeCondition(scope),
                eq(graph_relations.source_id, oldRow.id)
              )
            )
          await tx
            .update(graph_relations)
            .set({ target_id: canonicalId })
            .where(
              and(
                relationScopeCondition(scope),
                eq(graph_relations.target_id, oldRow.id)
              )
            )
          await tx.delete(graph_entities).where(eq(graph_entities.id, oldRow.id))
          rowsByName.delete(oldName)
        }
      }

      await tx
        .delete(graph_relations)
        .where(
          and(
            relationScopeCondition(scope),
            sql`${graph_relations.source_id} = ${graph_relations.target_id}`
          )
        )
    })
    return nameToId
  })
}

export {
  getEntitiesByScope,
  getEntityById,
  getEntitiesByIds,
  searchEntities,
  searchEntitiesAcrossScopes,
  upsertEntity,
  updateEntity,
  deleteEntity,
  deleteEntitiesByScope,
  getRelationsByScope,
  upsertRelation,
  deleteRelation,
  deleteRelationsByScope,
  getFullGraphData,
  upsertBuildJob,
  updateBuildJob,
  getBuildJobByScope,
  getLatestBuildJob,
  batchUpsertEntities,
  persistEntityMerges,
  batchUpsertRelations,
  batchUpdateEntityConfidence,
  scopeLabel
}
