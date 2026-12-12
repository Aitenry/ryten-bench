import logger from 'electron-log'

/**
 * Sanctioned outbound HTTP for plugins (`ctx.net.fetch`, requires the `network` permission).
 *
 * Why an abstraction when the main process already has global `fetch`: the plugin main module runs
 * inside the host process, so one plugin's unbounded request can stall every other plugin and the
 * UI. This wrapper adds the guardrails the host can actually enforce — an allowlist of methods, an
 * abort timeout, and a hard response cap — while keeping the call shape familiar.
 *
 * Boundary (not overstated): the host process is not sandboxed, so a plugin can still call global
 * `fetch` directly. Declaring `network` and using this API is the convention the workshop verifies;
 * treating plugin code as untrusted is out of scope for this layer.
 */

/** Request shape a plugin may pass */
export interface PluginNetFetchInit {
  method?: string
  headers?: Record<string, string>
  /** Text body only (JSON/string); binary payloads belong to the Lattice upload API */
  body?: string
  /** Abort after this long; defaults to 20s, capped at 120s */
  timeoutMs?: number
}

/** Response handed back to the plugin */
export interface PluginNetResponse {
  ok: boolean
  status: number
  headers: Record<string, string>
  body: string
  /** True when the body exceeded the cap and was cut (the plugin should not treat it as complete) */
  truncated: boolean
}

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_TIMEOUT_MS = 120_000
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])

export async function pluginNetFetch(
  url: string,
  init: PluginNetFetchInit = {}
): Promise<PluginNetResponse> {
  const raw = typeof url === 'string' ? url.trim() : ''
  let target: URL
  try {
    target = new URL(raw)
  } catch {
    throw new Error(`ctx.net.fetch got an invalid URL: '${raw}'`)
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error(`ctx.net.fetch only supports http/https (got ${target.protocol})`)
  }

  const method = (init.method ?? 'GET').toUpperCase()
  if (!ALLOWED_METHODS.has(method)) {
    throw new Error(
      `ctx.net.fetch does not support method '${method}' (allowed: ${[...ALLOWED_METHODS].join('/')})`
    )
  }
  const timeoutMs = Math.min(
    MAX_TIMEOUT_MS,
    Math.max(1_000, typeof init.timeoutMs === 'number' ? init.timeoutMs : DEFAULT_TIMEOUT_MS)
  )

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetch(target, {
      method,
      headers: init.headers,
      body: init.body,
      redirect: 'follow',
      signal: controller.signal
    })
    const bytes = new Uint8Array(await response.arrayBuffer())
    const truncated = bytes.byteLength > MAX_RESPONSE_BYTES
    const body = new TextDecoder().decode(truncated ? bytes.slice(0, MAX_RESPONSE_BYTES) : bytes)
    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      headers[key] = value
    })
    return { ok: response.ok, status: response.status, headers, body, truncated }
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`ctx.net.fetch timed out (${timeoutMs}ms): ${target.toString()}`)
    }
    logger.warn('[Plugins] ctx.net.fetch failed:', err)
    throw err instanceof Error ? err : new Error(String(err))
  } finally {
    clearTimeout(timer)
  }
}
