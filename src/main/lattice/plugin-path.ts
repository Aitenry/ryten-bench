import { canonicalizeLatticeRequestPath } from './request-path'

/**
 * **Plugin Lattice proxy allowlist** (pure; no Electron imports so the offline suite can exercise it).
 *
 * Security boundary (`ctx.lattice.request`, `lattice-request` permission): a plugin may reach the
 * IM/user-facing path families only. `/v1/admin/**` and `/v1/hub/**` stay host-only (a plugin must
 * not be able to moderate users or publish under the host's identity), and `/v1/ws` is intentionally
 * absent — the WebSocket handshake needs a long-lived connection owned by the plugin; it receives a
 * short-lived access token instead.
 *
 * The check runs on the **canonical parsed path** (see `request-path.ts`), never on the raw string:
 * the WHATWG URL parser normalizes percent-encoded dot segments, so a raw-string check accepted
 * `/v1/me/%2e%2e/hub/installs` while the client actually requested `/v1/hub/installs`.
 *
 * `plugin-api.ts` re-exports `assertLatticePluginPath` and calls it before any network work; the
 * client also canonicalizes every request path again (defense in depth, single choke point).
 */

/**
 * Path families a plugin may reach through the proxy.
 *
 * Prefix matching is boundary-aware: `/v1/messages` allows `/v1/messages/{id}` but not
 * `/v1/messages-admin`. Keep this list to the IM/user-facing API.
 */
export const ALLOWED_LATTICE_PLUGIN_PREFIXES: readonly string[] = [
  '/v1/conversations',
  '/v1/messages',
  '/v1/topics',
  '/v1/uploads',
  '/v1/chunks',
  '/v1/media/turn-credentials',
  '/v1/users',
  '/v1/me',
  '/v1/devices'
]

function isAllowedPluginPath(pathname: string): boolean {
  return ALLOWED_LATTICE_PLUGIN_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  )
}

/**
 * Throws a readable error for a path outside the plugin allowlist.
 *
 * Returns the canonical request path (including an inline query string when the caller passed one),
 * so the caller can forward exactly the path whose allowlist decision was made.
 */
export function assertLatticePluginPath(pathname: string): string {
  const canonical = canonicalizeLatticeRequestPath(pathname)
  if (!isAllowedPluginPath(canonical.pathname)) {
    throw new Error(
      `A plugin cannot access the Lattice path '${canonical.pathname}': only IM/user-facing endpoints are exposed (${ALLOWED_LATTICE_PLUGIN_PREFIXES.join(', ')}); ` +
        `/v1/admin/** and /v1/hub/** are host capabilities, and /v1/ws requires the plugin to establish its own connection`
    )
  }
  return canonical.query === null ? canonical.pathname : `${canonical.pathname}?${canonical.query}`
}
