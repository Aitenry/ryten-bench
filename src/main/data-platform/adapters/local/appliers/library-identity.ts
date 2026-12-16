/**
 * Portable identity helpers for the unified-library dataset (`notes.libraries`).
 *
 * A library is one entity; its folders are embedded in the library payload (a folder tree belongs
 * to exactly one library and deleting a library cascades its folders). Folder rows have no
 * sync_id column, so they are mapped in `data_entity_map` under the `notes.libraries` dataset with
 * a `folder:` prefix on `local_id`:
 *
 * ```
 * data_entity_map(dataset = 'notes.libraries', local_id = '42',        sync_id = <library uuid>)
 * data_entity_map(dataset = 'notes.libraries', local_id = 'folder:7',  sync_id = <folder uuid>)
 * ```
 */
export const LIBRARY_FOLDER_LOCAL_ID_PREFIX = 'folder:'

/** `data_entity_map.local_id` of a folder row. */
export function libraryFolderLocalId(localId: number | string): string {
  return `${LIBRARY_FOLDER_LOCAL_ID_PREFIX}${localId}`
}
