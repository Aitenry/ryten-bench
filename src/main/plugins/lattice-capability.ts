/**
 * Plugin-facing Lattice capability contract.
 *
 * Split out of `src/main/lattice/plugin-api.ts` so the plugin host does not import the Lattice
 * implementation statically: the connected build injects a binder at startup
 * (`setPluginLatticeCapability`), while a pristine build leaves it `null` and every call fails with
 * a readable error instead of pulling the cloud modules into the bundle.
 *
 * The binder owns everything edition-specific — the permission names, the `ctx.lattice.*` API
 * labels and the implementation — so `plugins/context.ts` contains no Lattice detail at all.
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

/** The `ctx.lattice` object handed to a plugin instance (see the connected implementation for docs). */
export interface PluginLatticeApi {
  session(): LatticeSessionView
  getAccessToken(): Promise<string | null>
  onSessionChanged(listener: (view: LatticeSessionView) => void): () => void
  request<T>(pathname: string, options?: LatticePluginRequestOptions): Promise<T>
}

/** Host hooks the capability binder needs; implemented by the plugin context. */
export interface PluginLatticeBindingHost {
  /** Rejects the call with a readable error when the plugin did not declare `permission`. */
  assertPermission(permission: string, api: string): void
  /** Registers a reversible effect (the subscription is dropped on disable/uninstall). */
  registerEffect(undo: () => void): void
}

/**
 * Connected-edition implementation handed to the plugin context at startup:
 * `bind()` builds one plugin's `ctx.lattice` with the connected permission gate applied.
 */
export interface PluginLatticeCapability {
  bind(host: PluginLatticeBindingHost): PluginLatticeApi
}

let capability: PluginLatticeCapability | null = null

/**
 * Installs the capability for this process (called once by the connected seam before plugins are
 * loaded). `null` unbinds it; a pristine build never calls this.
 */
export function setPluginLatticeCapability(next: PluginLatticeCapability | null): void {
  capability = next
}

/** The injected capability, or `null` in a pristine build / before startup. */
export function getPluginLatticeCapability(): PluginLatticeCapability | null {
  return capability
}
