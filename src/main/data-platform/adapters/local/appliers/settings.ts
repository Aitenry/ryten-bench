/**
 * `settings.app` applier and the **portable-settings allow-list**.
 *
 * ## What syncs (and what never does)
 *
 * Only the top-level `settings.json` keys declared in {@link PORTABLE_SETTINGS} participate in the
 * `settings.app` dataset. The list is an **allow-list**: a key that is not declared here is never
 * exported, never accepted from a remote payload and never written by the applier, no matter how it
 * is named. That is what keeps API keys (`llm_providers` / the provider keystore, a different store),
 * the lock code digest, vault preferences, cached IP/weather data, machine paths (`harness.*Path`,
 * `musicDirectory`), tray/window behaviour, update-channel and automation configuration out of the
 * account even if a future version adds new machine-bound keys: they stay local until someone
 * explicitly adds them here with a comment.
 *
 * ## Identity: one entity, deterministic UUIDv5
 *
 * The dataset holds exactly one logical entity, the settings object as a whole. Its portable id is
 * the deterministic UUIDv5 of the dataset name (`uuidv5(NAMESPACE, 'settings.app')`), not a random
 * id: every device therefore records and merges the *same* entity, so the `lww-hlc` policy picks
 * one winner instead of accumulating one entity per device. The namespace is a wire-contract
 * constant and must never change.
 *
 * ## Payload
 *
 * Canonical JSON of the whitelisted values, e.g.
 *
 * ```json
 * { "language": "en-US", "notifications": { ... }, "theme": "dark" }
 * ```
 *
 * Unknown keys in an incoming payload are ignored (allow-list import): a newer/older device cannot
 * inject a non-portable setting. Values are validated/normalized on both directions, so the export
 * of an applied payload is byte-identical to the payload itself (`canonicalJson` sorts keys).
 *
 * ## Apply semantics
 *
 * - Only keys present in the payload are written; a key the remote payload omits keeps its local
 *   value (a merge, never a whole-object replacement, and never a removal).
 * - Object-valued settings are deep-merged, so unknown nested keys of this installation survive.
 * - The applier is idempotent: a replay of the same change (or a pull of the same entity) compares
 *   the canonical value of each key and writes nothing when it is already current.
 * - A tombstone is a **no-op**: settings are never deleted remotely, and a remote `delete` for this
 *   entity must never wipe the user's local preferences.
 * - The applier writes `settings.json` through the injected store port, which cannot share the
 *   PGlite transaction the sync store owns. The mapping row is written in that transaction, while
 *   the settings file is written directly; a crash between the two replays the same idempotent
 *   upsert on the next cycle. See `app/settings-sync.ts` for the local-write/outbox half.
 */
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import {
  resolveNotificationPreferences,
  type NotificationPreferences
} from '../../../../../shared/notifications.ts'
import type { AppLanguage, ThemeMode } from '../../../../types/settings.ts'
import { canonicalJson } from '../../../domain/change.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'

/** The dataset id this module applies (declared here so the exporter/recorder cannot drift). */
export const SETTINGS_APP_DATASET = 'settings.app' as const

const DATASET = SETTINGS_APP_DATASET

/** The single local key of the settings entity (`data_entity_map.local_id`). */
export const SETTINGS_APP_LOCAL_ID = 'app'

/**
 * Namespace of the deterministic `settings.app` entity id. Changing it re-keys the single entity,
 * so it is a wire-contract constant and must never be edited.
 */
const SETTINGS_APP_SYNC_ID_NAMESPACE = '5d0f8c0e-3b7a-4c2d-9e51-7a6b4c8d2f10'

/** Deterministic UUIDv5 of the dataset name, used as the portable id of the settings entity. */
export function settingsAppSyncId(): string {
  const namespace = Buffer.from(SETTINGS_APP_SYNC_ID_NAMESPACE.replace(/-/g, ''), 'hex')
  const digest = createHash('sha1').update(namespace).update(DATASET, 'utf8').digest()
  const bytes = Buffer.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x50 // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC 4122 variant
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** The portable id every device uses for the single settings entity. */
export const SETTINGS_APP_ENTITY_ID = settingsAppSyncId()

/** Keys the `settings.app` dataset may carry. */
export type PortableSettingsKey = 'theme' | 'language' | 'notifications'

/**
 * Why a key is portable, used only for documentation/grouping of the allow-list.
 *
 * - `appearance` — purely visual, device-independent;
 * - `localization` — which language the UI speaks;
 * - `attention` — how the app asks for attention (OS notification preferences); the closest thing
 *   to "chat display preferences" this app persists in `settings.json` today. Editor display
 *   preferences (word wrap, markdown source view) are currently renderer-local `localStorage` and
 *   deliberately not synced; when one becomes a device-independent persisted setting it must be
 *   added to this list explicitly.
 */
export type PortableSettingGroup = 'appearance' | 'localization' | 'attention'

interface PortableSettingSpec {
  readonly key: PortableSettingsKey
  readonly group: PortableSettingGroup
  /**
   * Normalizes a persisted/remote value into the canonical portable value. Returns `undefined` when
   * the value is not a usable portable value: exports omit it, imports reject it.
   */
  readonly normalize: (value: unknown) => unknown
}

const THEME_MODES: readonly ThemeMode[] = ['light', 'dark', 'auto']
const APP_LANGUAGES: readonly AppLanguage[] = ['zh-CN', 'en-US']

function normalizeTheme(value: unknown): ThemeMode | undefined {
  return typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value)
    ? (value as ThemeMode)
    : undefined
}

function normalizeLanguage(value: unknown): AppLanguage | undefined {
  return typeof value === 'string' && (APP_LANGUAGES as readonly string[]).includes(value)
    ? (value as AppLanguage)
    : undefined
}

/**
 * Validates notifications with the shared preference resolver: unknown kinds and wrong types fall
 * back to defaults instead of leaking into the whitelisted payload.
 */
function normalizeNotifications(value: unknown): NotificationPreferences | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return resolveNotificationPreferences(value)
}

/**
 * The allow-list. Add a key here (with its group and normalizer) to make it sync; removing one
 * stops it from being exported and written. Never turn this into a deny-list.
 */
export const PORTABLE_SETTINGS: readonly PortableSettingSpec[] = Object.freeze([
  // Appearance: the UI colour theme.
  { key: 'theme', group: 'appearance', normalize: normalizeTheme },
  // Localization: the UI language.
  { key: 'language', group: 'localization', normalize: normalizeLanguage },
  // Attention/chat display: OS notification preferences (master switch, inactivity filter, kinds).
  { key: 'notifications', group: 'attention', normalize: normalizeNotifications }
])

/** The whitelisted top-level keys, in allow-list order. */
export const PORTABLE_SETTINGS_KEYS: readonly PortableSettingsKey[] = Object.freeze(
  PORTABLE_SETTINGS.map((spec) => spec.key)
)

/** True when `key` is a whitelisted top-level settings key. */
export function isPortableSettingsKey(key: string): key is PortableSettingsKey {
  return (PORTABLE_SETTINGS_KEYS as readonly string[]).includes(key)
}

/** True when at least one of the changed top-level keys is whitelisted. */
export function hasPortableSettingsChange(changedKeys: readonly string[]): boolean {
  return changedKeys.some((key) => isPortableSettingsKey(key))
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Projects a settings object onto the allow-list.
 *
 * A missing key is omitted (not replaced by a default: a device that never chose a theme must not
 * overwrite another device's choice with the default) and a corrupt local value is omitted too
 * rather than spreading the corruption. The result is the canonical payload value; serialise it
 * with `canonicalJson`.
 */
export function pickPortableSettings(source: unknown): Record<string, unknown> {
  if (!isPlainRecord(source)) return {}
  const payload: Record<string, unknown> = {}
  for (const spec of PORTABLE_SETTINGS) {
    if (!(spec.key in source)) continue
    const value = spec.normalize(source[spec.key])
    if (value !== undefined) payload[spec.key] = value
  }
  return payload
}

/** Canonical `settings.app` payload (sorted-key JSON) of a settings object. */
export function portableSettingsPayload(source: unknown): string {
  return canonicalJson(pickPortableSettings(source))
}

/**
 * Validates an incoming canonical payload.
 *
 * Only whitelisted keys are returned; unknown keys are ignored deliberately (a payload from a
 * newer/older device may carry keys this build does not sync yet, and they must not reach the
 * settings file). A known key with an unusable value rejects the whole payload, so a malformed
 * remote change is never half-applied.
 */
export function parseSettingsAppPayload(payload: string): Record<string, unknown> {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('settings.app payload is not valid JSON')
  }
  if (!isPlainRecord(raw)) throw new Error('settings.app payload must be an object')
  const parsed: Record<string, unknown> = {}
  for (const spec of PORTABLE_SETTINGS) {
    if (!(spec.key in raw)) continue
    const value = spec.normalize(raw[spec.key])
    if (value === undefined) throw new Error(`settings.app payload: invalid ${spec.key} value`)
    parsed[spec.key] = value
  }
  return parsed
}

/**
 * Merges one incoming value into the current local value.
 *
 * Plain objects are merged recursively so unknown nested keys a local version stores are never
 * dropped; arrays and scalars are replaced (a set of notification kinds is a value, not a union).
 */
function mergeSettingValue(current: unknown, incoming: unknown): unknown {
  if (!isPlainRecord(current) || !isPlainRecord(incoming)) return incoming
  const merged: Record<string, unknown> = { ...current }
  for (const [key, value] of Object.entries(incoming)) {
    merged[key] = mergeSettingValue(current[key], value)
  }
  return merged
}

/**
 * Electron-free port over the `settings.json` store.
 *
 * Production passes the process-wide electron-store instance (`ipc/settings.ts`); tests pass an
 * in-memory object. Implementations must never replace the whole settings object: the applier calls
 * `writeSetting` once per whitelisted key, so excluded keys and unknown local keys stay untouched.
 */
export interface SettingsAppStore {
  /** Snapshot of the whole settings object (top-level keys). */
  readAll(): Record<string, unknown>
  /** Writes one top-level key, preserving every other key. */
  writeSetting(key: string, value: unknown): void
}

/** Applies remote `settings.app` upserts onto the injected settings store. */
export class SettingsApplier implements DatasetApplier {
  private readonly store: SettingsAppStore

  constructor(store: SettingsAppStore) {
    if (!store || typeof store.readAll !== 'function' || typeof store.writeSetting !== 'function') {
      throw new Error('SettingsApplier requires a settings store port')
    }
    this.store = store
  }

  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) throw new Error(`SettingsApplier received ${change.dataset}`)
    if (change.entityId !== SETTINGS_APP_ENTITY_ID) {
      throw new Error('settings.app has exactly one entity; the entity id is not the settings id')
    }
    // A tombstone must never delete local preferences: the dataset has no remote-deletion concept.
    if (change.op === 'delete') return

    const payload = parseSettingsAppPayload(change.payload)
    const current = this.store.readAll()
    // One mapping row, written in the sync transaction, keeps the portable id resolvable for status
    // views and a future per-entity surface. The settings file itself is written below, outside the
    // DB transaction (see the module comment).
    await tx.execute(sql`
      insert into data_entity_map (dataset, local_id, sync_id)
      values (${DATASET}, ${SETTINGS_APP_LOCAL_ID}, ${change.entityId})
      on conflict (dataset, local_id) do update set sync_id = excluded.sync_id
    `)
    for (const [key, value] of Object.entries(payload)) {
      const existing = current[key]
      const next = mergeSettingValue(existing, value)
      // `canonicalJson` gives a deterministic deep equality: a replayed change (or a pull of an
      // entity the device already has) must not rewrite settings.json and emit a change event.
      // A key the local store does not have yet is always written (nothing to compare against).
      if (existing !== undefined && canonicalJson(existing) === canonicalJson(next)) continue
      this.store.writeSetting(key, next)
    }
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`SettingsApplier received ${dataset}`)
    // A snapshot contains zero or one settings entity. An absent entity means "this backup/profile
    // had no known portable settings", never "erase the local ones"; extra ids are ignored.
    for (const entity of entities) {
      if (entity.entityId !== SETTINGS_APP_ENTITY_ID) continue
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
  }
}
