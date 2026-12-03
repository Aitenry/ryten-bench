import { sql } from 'drizzle-orm'
import logger from 'electron-log'
import { waitForDatabaseDuringInitialization } from '@host/main/database/instance'
import { withOrm } from '@host/main/database/orm'

/**
 * ${vars.title} **creates its own tables** (an independent plugin owns its DDL).
 *
 * Three constraints:
 * - **Idempotent**: always `IF NOT EXISTS`; it runs on every plugin load;
 * - **Upgrades only add**: to add a column later, append an `ALTER TABLE … ADD COLUMN IF NOT EXISTS`,
 *   and write data migrations as idempotent UPDATEs guarded by `WHERE`; **never drop columns or
 *   change column types** (old data would be lost);
 * - **Only touch your own tables**: table names carry the plugin prefix; never touch other
 *   plugins' tables or the host's;
 * - **Callable during loading**: the host loads the plugin main module **before database
 *   initialization** (`initPluginHost()` runs before the startup flow opens the database), so you
 *   cannot assume the database is ready here at load time. `waitForDatabaseDuringInitialization()`
 *   is the host's readiness guard: it waits while initialization is still running / parked at the
 *   vault gate and returns `null` when the profile is locked, so the schema promise resolves
 *   quietly instead of rejecting (a rejection here used to surface as an unhandled rejection and a
 *   wall of "Database has not been initialized yet." errors). It is executed immediately below, but
 *   **do not await it synchronously during loading**, and do not "read the database first, then
 *   export synchronous state".
 */
const DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS ${vars.itemsToolName} (
     id         SERIAL PRIMARY KEY,
     title      TEXT NOT NULL,
     note       TEXT,
     done       BOOLEAN DEFAULT FALSE,
     created_at TIMESTAMP DEFAULT NOW(),
     updated_at TIMESTAMP DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_${vars.itemsToolName}_created ON ${vars.itemsToolName}(created_at DESC)`
]

/** Schema promise: mapper / purge both await it first so no access runs before the tables exist */
export const schemaReady: Promise<void> = (async () => {
  const database = await waitForDatabaseDuringInitialization()
  if (!database) {
    logger.debug(
      '[${vars.id}] Schema creation skipped: the local profile is unavailable (locked/starting); it will run on the next launch'
    )
    return
  }
  await withOrm('${vars.id}.ensureSchema', async (db) => {
    for (const statement of DDL) await db.execute(sql.raw(statement))
  })
  logger.info('[${vars.id}] Schema ready (${vars.itemsToolName})')
})().catch((err) => {
  // Never rethrow: this promise is started with `void schemaReady` during plugin load, so a
  // rejection would become an unhandled rejection in the host process.
  logger.error('[${vars.id}] Failed to create tables, plugin cannot read or write data:', err)
})
