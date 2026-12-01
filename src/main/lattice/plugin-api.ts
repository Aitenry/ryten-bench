import logger from 'electron-log'
import { ensureLatticeAccessToken, latticeRequest, type LatticeRequestOptions } from './client'
import { getLatticeSessionSnapshot, hasLatticeSession } from './session'
import { getLatticeBaseUrl, getLatticeDeviceFingerprint } from './settings'

/**
 * **Plugin-facing Lattice capability surface** (P0-1 / P0-2 in the IM plugin plan).
 *
 * Why it exists: a plugin page can render an IM client, but it must not require the user to log in
 * twice, and it must not handle/refresh tokens itself. The host therefore exposes
 * - a **read-only session view** (who is logged in, base URL, device fingerprint),
 * - an **access-token getter** that refreshes single-flight when needed (never the refresh token),
 * - a **proxy for the Lattice IM REST API** that reuses the host's authenticated transport.
 *
 * Security boundary: the proxy only allows the IM/user-facing path families. `/v1/admin/**` and
 * `/v1/hub/**` stay host-only (a plugin must not be able to moderate users or publish under the
 * host's identity), and `/v1/ws` is intentionally absent — the WebSocket handshake needs a
 * long-lived connection owned by the plugin; it receives a short-lived access token instead.
 *
 * Permission gates (`plugin.json.permissions`) are enforced in `plugins/context.ts`:
 * `lattice-session` for the view/token, `lattice-request` for the proxy.
 */

/** Read-only snapshot of the host session handed to plugins */
export interface LatticeSessionView {
  configured: boolean
  baseUrl: string
  loggedIn: boolean
  user?: { id: string; username: string; displayName?: string | null; avatar?: string | null }
  role?: string
  /** Device fingerprint used by the WS `hello` frame (stable per install) */
  deviceFingerprint: string
}

/** Options a plugin may pass through the proxy (a deliberately reduced subset) */
export interface LatticePluginRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  query?: Record<string, string | number | boolean | undefined>
  timeoutMs?: number
}

/**
 * Path families a plugin may reach through the proxy.
 *
 * Prefix matching is boundary-aware: `/v1/messages` allows `/v1/messages/{id}` but not
 * `/v1/messages-admin`. Keep this list to the IM/user-facing API.
 */
const ALLOWED_PREFIXES: readonly string[] = [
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

/** Throws a readable error for a path outside the plugin allowlist */
export function assertLatticePluginPath(pathname: string): void {
  const path = typeof pathname === 'string' ? pathname.trim() : ''
  const allowed =
    path.startsWith('/v1/') &&
    !path.includes('://') &&
    !path.includes('..') &&
    ALLOWED_PREFIXES.some(
      (prefix) =>
        path === prefix ||
        path.startsWith(`${prefix}/`) ||
        path.startsWith(`${prefix}?`)
    )
  if (!allowed) {
    throw new Error(
      `插件不能访问 Lattice 路径 '${path || '(empty)'}'：只开放 IM/用户面接口（${ALLOWED_PREFIXES.join('、')}）；` +
        `/v1/admin/** 与 /v1/hub/** 属于宿主能力，/v1/ws 需要插件自己建立连接`
    )
  }
}

/** Current session view (never throws; a missing session is a view with `loggedIn: false`) */
export function getLatticePluginSessionView(): LatticeSessionView {
  const snapshot = getLatticeSessionSnapshot()
  const baseUrl = getLatticeBaseUrl()
  const view: LatticeSessionView = {
    configured: baseUrl !== '',
    baseUrl,
    loggedIn: snapshot.loggedIn,
    deviceFingerprint: getLatticeDeviceFingerprint()
  }
  if (snapshot.user) {
    view.user = {
      id: snapshot.user.id,
      username: snapshot.user.username,
      displayName: snapshot.user.display_name ?? null,
      avatar: snapshot.user.avatar ?? null
    }
  }
  if (snapshot.role) view.role = snapshot.role
  return view
}

/**
 * Access token for a plugin-owned connection (e.g. the `/v1/ws` handshake).
 *
 * Refreshes when stale (single-flight in the client). Returns `null` when logged out or when the
 * refresh is rejected — the caller should treat that as "log in again", never as a transport error.
 */
export async function getLatticePluginAccessToken(): Promise<string | null> {
  if (!hasLatticeSession()) return null
  try {
    return await ensureLatticeAccessToken()
  } catch (err) {
    logger.warn('[Lattice] Plugin access-token request failed:', err)
    return null
  }
}

/**
 * Proxy one REST call through the host's authenticated transport (Authorization + 401 refresh/retry
 * are handled by `latticeRequest`). The allowlist is checked before any network work.
 */
export async function latticePluginRequest<T>(
  pathname: string,
  options: LatticePluginRequestOptions = {}
): Promise<T> {
  assertLatticePluginPath(pathname)
  if (!hasLatticeSession()) {
    throw new Error('尚未登录插件中心：请先在账号区登录，再使用 ctx.lattice.request')
  }
  const requestOptions: LatticeRequestOptions = {
    method: options.method,
    body: options.body,
    query: options.query,
    timeoutMs: options.timeoutMs
  }
  return await latticeRequest<T>(pathname, requestOptions)
}

// ---------- Session change notifications ----------

type SessionListener = (view: LatticeSessionView) => void
const sessionListeners = new Set<SessionListener>()

/** Subscribe to login/logout/identity changes; returns an unsubscribe function */
export function onLatticePluginSessionChanged(listener: SessionListener): () => void {
  sessionListeners.add(listener)
  return () => {
    sessionListeners.delete(listener)
  }
}

/** Fan out the current view after the host broadcast a status change (called by `lattice/index.ts`) */
export function emitLatticePluginSessionChanged(): void {
  if (sessionListeners.size === 0) return
  const view = getLatticePluginSessionView()
  for (const listener of [...sessionListeners]) {
    try {
      listener(view)
    } catch (err) {
      logger.warn('[Lattice] Plugin session listener failed:', err)
    }
  }
}
