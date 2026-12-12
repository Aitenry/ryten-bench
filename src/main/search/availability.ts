/**
 * Process-local cache of "is a web search engine configured".
 *
 * Why a cache instead of a database read: the tool set (`buildTools` / `buildSubAgentTools`) is
 * assembled **synchronously** on every turn, and the tool layer must stay free of database and
 * electron imports (plugin bundles and the workshop reuse it). The search settings service
 * (`search/settings.ts`) refreshes this flag whenever the keys or the default engine change, and
 * once more at startup, so the assembly point only has to read a boolean.
 *
 * `false` means: no engine is selected/configured, so `web_search` is not offered to the model at
 * all (web_fetch is unaffected).
 */
import type { SearchProviderId } from './types'

let availableProvider: SearchProviderId | null = null

/** Update the cache (called by the settings service after every mutation and at startup) */
export function setAvailableSearchProvider(provider: SearchProviderId | null): void {
  availableProvider = provider
}

/** The engine that can serve searches right now, or null when none is configured */
export function getAvailableSearchProvider(): SearchProviderId | null {
  return availableProvider
}

/** Whether the `web_search` tool should be mounted for the next turn */
export function isWebSearchAvailable(): boolean {
  return availableProvider !== null
}
