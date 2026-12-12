/**
 * Names of the per-account data containers under `userData`.
 *
 * These names are a cross-module contract: the database opens `RytenBenchDB`, the plugin host
 * writes `plugin-state`, the account client stores its cache in `lattice-sync.json`, file review
 * snapshots live in `file-history`, and the profile switcher moves all of them together when the
 * signed-in account changes. Before this module each owner repeated the literal and
 * `profiles/manager.ts` kept a fourth copy in `PROFILE_ITEMS`; renaming one container would have
 * made the switcher silently skip it (account A's data staying behind for account B).
 *
 * Only the names live here — resolving them against `app.getPath('userData')` stays with each
 * owner, because the profile manager must also work on a caller-supplied directory.
 */

/** Database directory created by `database/loading.ts`. */
export const DATABASE_DIR_NAME = 'RytenBenchDB'

/** Per-plugin settings/data directory (`<userData>/plugin-state/<pluginId>.json`). */
export const PLUGIN_STATE_DIR_NAME = 'plugin-state'

/** Account-client sync/cache cursor filename. */
export const LATTICE_SYNC_FILENAME = 'lattice-sync.json'

/** Account-client session filename (refresh token / identity). */
export const LATTICE_SESSION_FILENAME = 'lattice-session.json'

/** File-change snapshot directory (keyed by database change id). */
export const FILE_HISTORY_DIR_NAME = 'file-history'

/**
 * Containers that must move together when switching accounts.
 *
 * `file-history` is included because its snapshots are keyed by the database change id, and every
 * profile has its own id sequence; a machine-shared snapshot directory would let one account's
 * change overwrite another account's snapshot.
 */
export const ACCOUNT_DATA_ITEMS = [
  DATABASE_DIR_NAME,
  PLUGIN_STATE_DIR_NAME,
  LATTICE_SYNC_FILENAME,
  FILE_HISTORY_DIR_NAME
] as const
