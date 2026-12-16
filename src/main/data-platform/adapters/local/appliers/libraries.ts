/**
 * `notes.libraries` applier: one remote entity is a library **with its whole folder tree embedded**.
 *
 * Libraries are the only container; folders belong to exactly one library and deleting a library
 * cascades its folders. Embedding the folder tree keeps one LWW value per library and one tombstone
 * per library (same tradeoff as other embedded-tree datasets: a concurrent folder edit resolves at
 * library granularity). Placements (`notes.library-entries`) are a separate per-item dataset.
 *
 * Missing referenced cover images are resolved through the content-addressed `images` table; a
 * missing image falls back to null instead of failing the library update.
 */
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import { isUuid } from '../../../domain/change.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'
import { data_entity_map } from '../../../../database/schema/data-platform.ts'
import {
  clearDeferredPayload,
  deleteEntityMapping,
  ensureEntityMapping,
  findEntityMapping,
  isDeferredLocalId
} from './deferred.ts'
import {
  cleanupLibraryEntriesForLibrary,
  replayDeferredLibraryEntries
} from './library-entries.ts'
import { libraryFolderLocalId } from './library-identity.ts'
import { pruneSnapshotRows } from './snapshot.ts'

const DATASET = 'notes.libraries' as const

export interface LibraryFolderPayload {
  id: string
  parentId: string | null
  name: string
  summary: string | null
  tags: string[]
  coverImageId: string | null
  order: number
}

export interface LibraryPayload {
  name: string
  summary: string | null
  order: number
  folders: LibraryFolderPayload[]
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new Error(`notes.libraries payload: ${field} must be a string or null`)
  }
  return value
}

function stringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`notes.libraries payload: ${field} must be a string array`)
  }
  return value as string[]
}

/** Validates the canonical `notes.libraries` payload, including folder parent references/cycles. */
export function parseLibraryPayload(payload: string): LibraryPayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('notes.libraries payload is not valid JSON')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('notes.libraries payload must be an object')
  }
  const record = raw as Record<string, unknown>
  if (typeof record.name !== 'string' || record.name.trim() === '') {
    throw new Error('notes.libraries payload: name must be a non-empty string')
  }
  if (typeof record.order !== 'number' || !Number.isInteger(record.order)) {
    throw new Error('notes.libraries payload: order must be an integer')
  }
  const rawFolders = record.folders ?? []
  if (!Array.isArray(rawFolders)) {
    throw new Error('notes.libraries payload: folders must be an array')
  }
  const folders: LibraryFolderPayload[] = []
  const seen = new Set<string>()
  for (const rawFolder of rawFolders) {
    if (!rawFolder || typeof rawFolder !== 'object' || Array.isArray(rawFolder)) {
      throw new Error('notes.libraries payload: folder must be an object')
    }
    const folder = rawFolder as Record<string, unknown>
    if (typeof folder.id !== 'string' || !isUuid(folder.id)) {
      throw new Error('notes.libraries payload: folder id must be a UUID')
    }
    if (seen.has(folder.id)) {
      throw new Error('notes.libraries payload: duplicate folder id')
    }
    seen.add(folder.id)
    if (folder.parentId !== null && (typeof folder.parentId !== 'string' || !isUuid(folder.parentId))) {
      throw new Error('notes.libraries payload: folder parentId must be a UUID or null')
    }
    if (typeof folder.name !== 'string' || folder.name.trim() === '') {
      throw new Error('notes.libraries payload: folder name must be a non-empty string')
    }
    if (typeof folder.order !== 'number' || !Number.isInteger(folder.order)) {
      throw new Error('notes.libraries payload: folder order must be an integer')
    }
    const coverImageId = optionalString(folder.coverImageId, 'folder coverImageId')
    folders.push({
      id: folder.id,
      parentId: folder.parentId as string | null,
      name: folder.name,
      summary: optionalString(folder.summary, 'folder summary'),
      tags: stringArray(folder.tags, 'folder tags'),
      coverImageId,
      order: folder.order
    })
  }
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  for (const folder of folders) {
    if (folder.parentId !== null && !byId.has(folder.parentId)) {
      throw new Error('notes.libraries payload: folder parentId references an unknown folder')
    }
    const visited = new Set<string>()
    let current: LibraryFolderPayload | undefined = folder
    while (current) {
      if (visited.has(current.id)) {
        throw new Error('notes.libraries payload: folder hierarchy contains a cycle')
      }
      visited.add(current.id)
      current = current.parentId === null ? undefined : byId.get(current.parentId)
    }
  }
  return {
    name: record.name,
    summary: optionalString(record.summary, 'summary'),
    order: record.order,
    folders
  }
}

async function resolveImageId(tx: PgliteTransaction, imageId: string | null): Promise<string | null> {
  if (!imageId) return null
  const rows = await tx.execute(sql`select id from images where id = ${imageId} limit 1`)
  return rows.rows.length > 0 ? imageId : null
}

function tagsText(tags: string[]): string | null {
  return tags.length > 0 ? JSON.stringify(tags) : null
}

interface FolderReconcileRow {
  id: number
  sync_id: string | null
}

async function reconcileFolders(
  tx: PgliteTransaction,
  libraryId: number,
  folders: LibraryFolderPayload[]
): Promise<void> {
  const existing = await tx.execute(sql`
    select f.id, m.sync_id
    from library_folders f
    left join data_entity_map m
      on m.dataset = ${DATASET}
      and m.local_id = ${'folder:'} || f.id::text
      and m.local_id ~ '^folder:[0-9]+$'
    where f.library_id = ${libraryId}
  `)
  const existingRows = existing.rows as unknown as FolderReconcileRow[]
  const existingIds = new Set(existingRows.map((row) => Number(row.id)))
  const localBySync = new Map<string, number>()
  for (const row of existingRows) {
    if (row.sync_id) localBySync.set(row.sync_id, Number(row.id))
  }

  const localByPayloadId = new Map<string, number>()
  const keptIds = new Set<number>()
  for (const folder of folders) {
    const cover = await resolveImageId(tx, folder.coverImageId)
    const tags = tagsText(folder.tags)
    const mappedId = localBySync.get(folder.id)
    let localId: number
    if (mappedId !== undefined && existingIds.has(mappedId)) {
      localId = mappedId
      await tx.execute(sql`
        update library_folders
        set name = ${folder.name},
            summary = ${folder.summary},
            tags = ${tags},
            image_id = ${cover},
            sort_order = ${folder.order},
            updated_at = now()
        where id = ${localId}
      `)
    } else {
      const inserted = await tx.execute(sql`
        insert into library_folders (library_id, parent_id, name, summary, tags, image_id, sort_order)
        values (${libraryId}, null, ${folder.name}, ${folder.summary}, ${tags}, ${cover}, ${folder.order})
        returning id
      `)
      localId = Number((inserted.rows as Array<{ id: number }>)[0].id)
      await ensureEntityMapping(tx, DATASET, libraryFolderLocalId(localId), folder.id)
    }
    localByPayloadId.set(folder.id, localId)
    keptIds.add(localId)
  }

  // Allocate local ids first, then link parents (handles arbitrary payload order).
  for (const folder of folders) {
    const localId = localByPayloadId.get(folder.id)!
    const parentLocal = folder.parentId ? (localByPayloadId.get(folder.parentId) ?? null) : null
    await tx.execute(sql`
      update library_folders set parent_id = ${parentLocal}, updated_at = now() where id = ${localId}
    `)
  }

  const obsoleteIds = [...existingIds].filter((id) => !keptIds.has(id))
  for (const id of obsoleteIds) {
    await tx.execute(sql`
      delete from data_entity_map
      where dataset = ${DATASET} and local_id = ${libraryFolderLocalId(id)}
    `)
  }
  if (obsoleteIds.length > 0) {
    await tx.execute(sql`
      delete from library_folders where id in (${sql.join(
        obsoleteIds.map((id) => sql`${id}`),
        sql`, `
      )})
    `)
  }
  // Drop orphan folder mappings left by earlier failed/cascaded deletes.
  await tx.execute(sql`
    delete from data_entity_map m
    where m.dataset = ${DATASET}
      and m.local_id ~ '^folder:[0-9]+$'
      and not exists (
        select 1 from library_folders f
        where ${'folder:'} || f.id::text = m.local_id
      )
  `)
}

async function deleteLibraryBySyncId(tx: PgliteTransaction, entityId: string): Promise<void> {
  const rows = await tx.execute(sql`
    select l.id
    from data_entity_map m
    join libraries l on l.id::text = m.local_id
    where m.dataset = ${DATASET} and m.sync_id = ${entityId} and m.local_id ~ '^[0-9]+$'
    limit 1
  `)
  const localId = (rows.rows as Array<{ id: number }>)[0]?.id
  if (localId !== undefined) {
    const libraryId = Number(localId)
    await cleanupLibraryEntriesForLibrary(tx, libraryId, entityId)
    await tx.execute(sql`
      delete from data_entity_map
      where dataset = ${DATASET}
        and local_id in (
          select ${'folder:'} || id::text from library_folders where library_id = ${libraryId}
        )
    `)
    await tx.execute(sql`delete from libraries where id = ${libraryId}`)
  }
  await deleteEntityMapping(tx, DATASET, entityId)
  await clearDeferredPayload(tx, DATASET, entityId)
}

async function upsertLibrary(
  tx: PgliteTransaction,
  entityId: string,
  payload: LibraryPayload
): Promise<void> {
  const mapped = await tx.execute(sql`
    select l.id
    from data_entity_map m
    join libraries l on l.id::text = m.local_id
    where m.dataset = ${DATASET} and m.sync_id = ${entityId} and m.local_id ~ '^[0-9]+$'
    limit 1
  `)
  let localId = (mapped.rows as Array<{ id: number }>)[0]?.id
  if (localId !== undefined) {
    const libraryId = Number(localId)
    await tx.execute(sql`
      update libraries
      set name = ${payload.name}, summary = ${payload.summary}, sort_order = ${payload.order}, updated_at = now()
      where id = ${libraryId}
    `)
  } else {
    // On a fresh device the default library may exist locally before the remote library entity
    // arrives (e.g. a document sync materialised a root placement). Adopt one unmapped local
    // library instead of creating a duplicate.
    const unmapped = await tx.execute(sql`
      select l.id from libraries l
      where not exists (
        select 1 from data_entity_map m
        where m.dataset = ${DATASET} and m.local_id = l.id::text
      )
      order by l.id
      limit 1
    `)
    const adopted = (unmapped.rows as Array<{ id: number }>)[0]?.id
    if (adopted !== undefined) {
      localId = adopted
      await tx.execute(sql`
        update libraries
        set name = ${payload.name}, summary = ${payload.summary}, sort_order = ${payload.order}, updated_at = now()
        where id = ${Number(adopted)}
      `)
    } else {
      const inserted = await tx.execute(sql`
        insert into libraries (name, summary, sort_order)
        values (${payload.name}, ${payload.summary}, ${payload.order})
        returning id
      `)
      localId = Number((inserted.rows as Array<{ id: number }>)[0].id)
    }
  }
  const libraryId = Number(localId)
  await ensureEntityMapping(tx, DATASET, String(libraryId), entityId)
  await reconcileFolders(tx, libraryId, payload.folders)
  await replayDeferredLibraryEntries(tx)
}

export class LibrariesApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) {
      throw new Error(`LibrariesApplier received ${change.dataset}`)
    }
    if (change.op === 'delete') {
      await deleteLibraryBySyncId(tx, change.entityId)
      return
    }
    const payload = parseLibraryPayload(change.payload)
    const currentMapping = await findEntityMapping(tx, DATASET, change.entityId)
    if (currentMapping !== null && isDeferredLocalId(currentMapping)) {
      await deleteEntityMapping(tx, DATASET, change.entityId)
    }
    await upsertLibrary(tx, change.entityId, payload)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) {
      throw new Error(`LibrariesApplier received ${dataset}`)
    }
    await pruneSnapshotRows(
      tx,
      DATASET,
      entities,
      async (innerTx, row) => deleteLibraryBySyncId(innerTx, row.syncId),
      sql`${data_entity_map.local_id} ~ '^[0-9]+$'`
    )
    for (const entity of entities) {
      await upsertLibrary(tx, entity.entityId, parseLibraryPayload(entity.payload))
    }
    await replayDeferredLibraryEntries(tx)
  }
}
