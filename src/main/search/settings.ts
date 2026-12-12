/**
 * Web search settings service (main process): read view, save/clear keys, switch the default engine
 * and behavior.
 *
 * Security conventions:
 * - Keys are encrypted with the same **machine-derived key + AES-256-GCM** as model providers before
 *   being stored in the database;
 * - The renderer only sees "configured or not + mask (first 6 + last 6 / short keys expose only the last 4)";
 * - Decryption happens only right before an actual search (`getProviderApiKey`).
 *
 * Availability: the settings page shows `defaultProvider: null` while no engine is usable, and every
 * mutation refreshes the process-local cache that gates the `web_search` tool
 * (`search/availability.ts`).
 */
import { decryptApiKey, encryptApiKey } from '../crypto/provider-key'
import {
  clearSearchProviderRow,
  getSearchProviderRow,
  getSearchSettingsRow,
  hasModelProviderWithKey,
  listSearchProviderRows,
  updateSearchSettingsRow,
  upsertSearchProviderRow
} from '../database/mapper/search'
import { setAvailableSearchProvider } from './availability'
import type { SearchProviderId } from './types'

import { SEARCH_PROVIDER_IDS, asSearchProviderId, maskApiKey } from './mask'

/** All available engines (order matches UI order; re-exported for callers) */
export { SEARCH_PROVIDER_IDS, asSearchProviderId, maskApiKey }
/** External state of one engine */
export interface SearchProviderState {
  provider: SearchProviderId
  /** Whether a key is stored (every engine requires one) */
  configured: boolean
  /** Masked key (first 6 + last 6); empty when not configured */
  maskedKey?: string
  /** A key for the same vendor already exists under "Settings -> Models" and can be reused */
  canReuseModelKey?: boolean
}

/** Full view read by the settings page */
export interface SearchSettingsView {
  /** null = no engine configured, so `web_search` is not offered to the model */
  defaultProvider: SearchProviderId | null
  includeContent: boolean
  providers: SearchProviderState[]
}

/** Stable error codes (the page is responsible for translation) */
export type SearchSettingsError =
  'invalid-provider' | 'invalid-key' | 'not-configured' | 'save-failed'

/**
 * Resolve the engine that can serve searches right now: a key must exist for the selected engine.
 * Returns null when nothing is usable.
 */
export async function refreshSearchAvailability(): Promise<SearchProviderId | null> {
  const settings = await getSearchSettingsRow()
  const provider = asSearchProviderId(settings.defaultProvider)
  if (!provider) {
    setAvailableSearchProvider(null)
    return null
  }
  const row = await getSearchProviderRow(provider)
  const usable = row?.apiKeyEncrypted ? provider : null
  setAvailableSearchProvider(usable)
  return usable
}

/** Read the settings view (including masks and reuse hints for each engine) */
export async function getSearchSettingsView(): Promise<SearchSettingsView> {
  const settings = await getSearchSettingsRow()
  const rows = await listSearchProviderRows()
  const rowMap = new Map(rows.map((row) => [row.provider, row]))
  const providers: SearchProviderState[] = []
  for (const provider of SEARCH_PROVIDER_IDS) {
    const row = rowMap.get(provider)
    const configured = Boolean(row?.apiKeyEncrypted)
    const state: SearchProviderState = { provider, configured }
    if (row?.keyMask) state.maskedKey = row.keyMask
    if (!configured) {
      // Hint only: a key for the same vendor already exists among model providers (not decrypted, not returned)
      state.canReuseModelKey = await hasModelProviderWithKey(provider)
    }
    providers.push(state)
  }
  const selected = asSearchProviderId(settings.defaultProvider)
  const defaultProvider =
    selected && providers.some((p) => p.provider === selected && p.configured) ? selected : null
  // Keep the tool gate in sync with what the page shows (the page also refreshes on every mutation).
  setAvailableSearchProvider(defaultProvider)
  return { defaultProvider, includeContent: settings.includeContent, providers }
}

/** Set the default engine (must already be configured) */
export async function setSearchDefaultProvider(
  provider: unknown
): Promise<{ ok: true; provider: SearchProviderId } | { ok: false; error: SearchSettingsError }> {
  const id = asSearchProviderId(provider)
  if (!id) return { ok: false, error: 'invalid-provider' }
  const row = await getSearchProviderRow(id)
  if (!row?.apiKeyEncrypted) return { ok: false, error: 'not-configured' }
  await updateSearchSettingsRow({ defaultProvider: id })
  setAvailableSearchProvider(id)
  return { ok: true, provider: id }
}

/** Update the behavior toggle */
export async function setSearchBehaviors(patch: { includeContent?: boolean }): Promise<void> {
  await updateSearchSettingsRow({
    ...(typeof patch.includeContent === 'boolean' ? { includeContent: patch.includeContent } : {})
  })
}

/**
 * Save an engine key (encrypted before storing; returns the mask).
 *
 * The first configured engine also becomes the default, so saving a key is enough to enable
 * `web_search`; the page still lets the user switch engines afterwards.
 */
export async function saveSearchProviderKey(
  provider: unknown,
  apiKey: unknown
): Promise<{ ok: true; maskedKey: string } | { ok: false; error: SearchSettingsError }> {
  const id = asSearchProviderId(provider)
  if (!id) return { ok: false, error: 'invalid-provider' }
  const plaintext = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!plaintext || plaintext.length > 512 || /\s/.test(plaintext)) {
    return { ok: false, error: 'invalid-key' }
  }
  try {
    const encrypted = encryptApiKey(plaintext)
    const maskedKey = maskApiKey(plaintext)
    await upsertSearchProviderRow(id, encrypted, maskedKey)
    const settings = await getSearchSettingsRow()
    if (!asSearchProviderId(settings.defaultProvider)) {
      await updateSearchSettingsRow({ defaultProvider: id })
    }
    await refreshSearchAvailability()
    return { ok: true, maskedKey }
  } catch {
    return { ok: false, error: 'save-failed' }
  }
}

/** Clear an engine key; when it was the default, switch to another configured engine (or to none) */
export async function clearSearchProviderKey(
  provider: unknown
): Promise<{ ok: boolean; error?: SearchSettingsError }> {
  const id = asSearchProviderId(provider)
  if (!id) return { ok: false, error: 'invalid-provider' }
  await clearSearchProviderRow(id)
  const settings = await getSearchSettingsRow()
  if (asSearchProviderId(settings.defaultProvider) === id) {
    const rows = await listSearchProviderRows()
    const next = rows.find((row) => row.provider !== id && row.apiKeyEncrypted)
    await updateSearchSettingsRow({
      defaultProvider: next ? asSearchProviderId(next.provider) : null
    })
  }
  await refreshSearchAvailability()
  return { ok: true }
}

/** Get the plaintext key of an engine (only used inside the main process when starting a search); returns undefined when not configured or decryption fails */
export async function getProviderApiKey(provider: SearchProviderId): Promise<string | undefined> {
  const row = await getSearchProviderRow(provider)
  if (!row?.apiKeyEncrypted) return undefined
  try {
    const key = decryptApiKey(row.apiKeyEncrypted).trim()
    return key || undefined
  } catch {
    return undefined
  }
}
