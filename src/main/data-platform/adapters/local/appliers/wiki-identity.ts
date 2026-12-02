/**
 * Portable identity of a `wiki_directories` row.
 *
 * Directories have no `sync_id` column, so they are mapped in `data_entity_map` under the
 * `notes.wikis` dataset with a `dir:` prefix on `local_id` (see `appliers/wiki.ts`):
 *
 * ```
 * data_entity_map(dataset = 'notes.wikis', local_id = 'dir:7', sync_id = <directory uuid>)
 * ```
 *
 * The helper lives in a neutral module instead of `appliers/wiki.ts` because the
 * `notes.document-links` applier also resolves directory ids: its payload carries the directory's
 * portable id and it must map that id back to a `wiki_directories.id`. A document-link applier
 * importing the wiki applier would be a cycle (the wiki applier imports the document-link applier
 * to replay deferred links). `appliers/wiki.ts` re-exports both names, so existing importers are
 * unaffected.
 */
export const WIKI_DIRECTORY_LOCAL_ID_PREFIX = 'dir:'

/** `data_entity_map.local_id` of a directory row. */
export function wikiDirectoryLocalId(localId: number | string): string {
  return `${WIKI_DIRECTORY_LOCAL_ID_PREFIX}${localId}`
}
