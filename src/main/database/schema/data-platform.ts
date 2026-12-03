import {
  bigint,
  bigserial,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid
} from 'drizzle-orm/pg-core'

/**
 * Data-platform tables (edition-independent: they exist in both the pristine and connected builds).
 *
 * `data_change` is the transactional outbox described in
 * `docs/design/2026-12-data-platform-and-editions.md` §4.4. A domain write and its change row are
 * committed in one transaction; the sync engine drains `pending` rows and marks them `acked` only
 * after the server confirmed the `op_id`.
 *
 * `payload` and `payload_hash` are opaque strings to the platform: the payload is the canonical,
 * possibly encrypted, entity envelope and the hash is its SHA-256. Neither is interpreted by SQL,
 * which keeps the schema unchanged when the vault is enabled.
 */
export const data_change = pgTable(
  'data_change',
  {
    seq: bigserial({ mode: 'number' }).primaryKey().notNull(),
    op_id: uuid().notNull(),
    dataset: text().notNull(),
    entity_id: uuid().notNull(),
    op: text().notNull(),
    base_cursor: bigint({ mode: 'number' }).notNull().default(0),
    hlc: text().notNull(),
    payload: text().notNull(),
    payload_hash: text().notNull(),
    state: text().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    /**
     * Why the sync engine stopped sending this row automatically (`attempts` reached the cap).
     *
     * `null` means a generic poison change (a conflict the dataset's merge policy cannot resolve);
     * `'payload-too-large'` means the row can never fit the account server's per-payload cap even
     * after wire compression, so it is reported as "too large to sync" instead of retried forever.
     */
    stall_reason: text(),
    created_at: timestamp({ mode: 'string' }).defaultNow().notNull(),
    updated_at: timestamp({ mode: 'string' }).defaultNow().notNull()
  },
  (table) => [
    unique('data_change_op_id_key').on(table.op_id),
    index('data_change_state_seq_idx').on(table.state, table.seq),
    index('data_change_entity_idx').on(table.dataset, table.entity_id)
  ]
)

/**
 * Per-account synchronisation state. `id` is a stable key rather than a single logical row so the
 * table can later hold one row per account data space without a migration.
 */
export const data_sync_state = pgTable('data_sync_state', {
  id: text().primaryKey().notNull(),
  cursor: bigint({ mode: 'number' }).notNull().default(0),
  /** Last push batch the account accepted for this device. */
  device_seq: bigint({ mode: 'number' }).notNull().default(0),
  /** Batch persisted before sending; replayed verbatim after a crash or lost acknowledgement. */
  open_batch: jsonb().$type<{ deviceSeq: number; changes: unknown[] }>(),
  device_id: text().notNull(),
  updated_at: timestamp({ mode: 'string' }).defaultNow().notNull()
})

/**
 * Maps a local integer key (the historical primary-key shape of every domain table) to the portable
 * `sync_id` used on the wire and by other devices. Rows are never deleted while a tombstone may
 * still reference them, so `deleted_at` marks the local row's removal instead.
 */
export const data_entity_map = pgTable(
  'data_entity_map',
  {
    dataset: text().notNull(),
    local_id: text().notNull(),
    sync_id: uuid().notNull(),
    deleted_at: timestamp({ mode: 'string' })
  },
  (table) => [
    primaryKey({ columns: [table.dataset, table.local_id] }),
    unique('data_entity_map_sync_id_key').on(table.dataset, table.sync_id)
  ]
)

/**
 * Tombstones for "remove one synced item" (forget): the entity was deleted locally **and** purged
 * from the account, so a later pull of the same dataset/sync id must never resurrect it. The
 * marker outlives the local row and its identity mapping (the mapping is kept as a tombstone too).
 *
 * A row is written in the same transaction that deletes the local row and records the outbox
 * delete change; the sync store skips inbound upserts for every `(dataset, sync_id)` present here.
 * There is deliberately no TTL column: a forgotten entity must stay forgotten (the server purge is
 * the durable half; this table is the local half).
 */
export const data_forgotten = pgTable(
  'data_forgotten',
  {
    dataset: text().notNull(),
    sync_id: uuid().notNull(),
    forgotten_at: timestamp({ mode: 'string' }).defaultNow().notNull()
  },
  (table) => [primaryKey({ columns: [table.dataset, table.sync_id] })]
)

/**
 * Payloads of inbound entities that cannot be materialised yet because a referenced local row is
 * missing (for example an `assistant.messages` change whose `assistant.topics` topic has not been
 * applied on this device yet).
 *
 * The `data_entity_map` row of such an entity carries the marker local id `pending:`; this table
 * keeps the canonical payload until the referenced entity arrives (see `appliers/messages.ts` and
 * `appliers/topics.ts`). It exists as a table rather than as an encoded `local_id` because message
 * bodies are unbounded: a btree index entry cannot hold them. The row is deleted as soon as the
 * entity materialises or its tombstone arrives.
 */
export const data_deferred_entity = pgTable(
  'data_deferred_entity',
  {
    dataset: text().notNull(),
    sync_id: uuid().notNull(),
    /** Canonical payload exactly as received, so the deferred entity applies byte-identically later. */
    payload: text().notNull(),
    created_at: timestamp({ mode: 'string' }).defaultNow().notNull()
  },
  (table) => [primaryKey({ columns: [table.dataset, table.sync_id] })]
)

/**
 * Local store of record for the `plugins.state` dataset: one row per plugin.
 *
 * Plugin data is opaque (a JSON snapshot the plugin itself exports, or the `plugin-state/<id>.json`
 * settings file), so the data platform cannot map it onto a domain table the way it does for notes
 * or conversations. This table is that domain table: the applier writes it inside the sync
 * transaction and **never** runs plugin code there, and a post-apply effect runner delivers a row to
 * the plugin afterwards (`app/plugins-state-sync.ts`).
 *
 * - `plugin_id` is the plugin's manifest id and the primary key (one entity per plugin).
 * - `rev` is the monotonic data revision of the entity; `hlc` is the last writer's HLC and breaks
 *   the tie when two devices produce the same revision. Older revisions are rejected (LWW).
 * - `data` is the canonical JSON of the plugin snapshot; `updated_at` is the snapshot's ISO time.
 * - `mode` records how the payload reaches the plugin (`snapshot` = `PLUGIN_SYNC_SNAPSHOT`,
 *   `file` = `plugin-state/<id>.json`). It is local knowledge, not part of the wire payload.
 * - `applied_rev` is the revision the effect runner last delivered; the row is pending while
 *   `rev > applied_rev` (a remote change always lands pending, a local record was already applied).
 * - `origin` is diagnostic only (`local` / `remote` / `backup` / `migration`).
 */
export const plugin_state_sync = pgTable('plugin_state_sync', {
  plugin_id: text().primaryKey().notNull(),
  rev: bigint({ mode: 'number' }).notNull().default(0),
  data: text().notNull(),
  updated_at: text().notNull(),
  hlc: text().notNull().default(''),
  mode: text(),
  applied_rev: bigint({ mode: 'number' }).notNull().default(0),
  origin: text().notNull().default('local')
})

/**
 * Small key/value store for data-platform bookkeeping that must live in the account database.
 *
 * The first user is the one-shot `plugins.state` legacy migration marker. It intentionally lives in
 * the account's PGlite database (which is swapped together with the account data space) instead of
 * `settings.json` (machine level), so "this account was migrated" cannot leak into another account.
 */
export const data_platform_meta = pgTable('data_platform_meta', {
  key: text().primaryKey().notNull(),
  value: text().notNull(),
  updated_at: timestamp({ mode: 'string' }).defaultNow().notNull()
})
