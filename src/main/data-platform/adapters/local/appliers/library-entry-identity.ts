/**
 * Deterministic identity of a unified-library placement entry (`notes.library-entries`).
 *
 * A document or todo has exactly one placement, so its entry entity is derived from the item's
 * portable identity:
 *
 * ```
 * entity_id = uuidv5(LIBRARY_ENTRY_NAMESPACE, "<kind>:<item sync_id>")
 * ```
 *
 * All devices therefore agree on one entry entity per item across moves and concurrent creation;
 * the entity id changes only if the item identity changes (never during normal sync).
 */
import { uuidV5 } from './uuid.ts'

/** Wire-contract namespace; never edit (re-keys every library entry). */
const LIBRARY_ENTRY_NAMESPACE = '4f1c2b7d-8e90-4a6b-9c3d-2e5f7a8b9c01'

export type LibraryEntryKind = 'doc' | 'todo'

export function libraryEntrySyncId(kind: LibraryEntryKind, itemSyncId: string): string {
  return uuidV5(LIBRARY_ENTRY_NAMESPACE, `${kind}:${itemSyncId}`)
}
