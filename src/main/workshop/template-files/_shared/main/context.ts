/**
 * Context the host provides to the plugin main process (minimal contract).
 */
export interface MainPluginContext {
  /** Plugin id (= directory name = plugin.json.id) */
  readonly id: string
  /** Channel namespace: the namespace in plugin:<namespace>:* (= id without the leading plugin. segment) */
  readonly namespace: string
  /** Register IPC handlers (channels must start with plugin:<namespace>:, otherwise loading throws) */
  registerIpc(handlers: Record<string, (...args: never[]) => unknown>): () => void
  /** Declare sender-only event channels (main process → renderer push; without declaring, the renderer cannot subscribe) */
  registerEvent(...channels: string[]): void
  /** Register reversible effects (timers / listeners); rolled back LIFO when the plugin is deactivated */
  effect(register: () => void | (() => void)): void
  /** Attach a multi-value contribution (e.g. contribute tools to the AI assistant: HARNESS_TOOL_CONTRIBUTION) */
  contribute<T>(key: string, value: T): void
  /** Read all contributions of a contribution point (for the host/registry owner) */
  contributions<T>(key: string): T[]
  /** Request one debounced cloud sync of this plugin's `plugin.sync.snapshot` data */
  requestSync(): void
  /**
   * Subscribe to a host lifecycle event: `app.window-focus` / `app.window-blur` /
   * `app.power-resume` / `app.power-suspend` / `app.workspace-changed` / `app.plugin-data-purged`.
   * Returns an unsubscribe function; the subscription is dropped automatically when the plugin is
   * disabled (no manual cleanup and no stale listener after an upgrade).
   */
  onAppEvent(name: string, handler: (payload: unknown) => void): () => void
  /**
   * Sanctioned outbound HTTP (requires permissions: ["network"]).
   * Unlike global `fetch`, the host applies an abort timeout (default 20s) and an 8 MiB response
   * cap, so one plugin cannot wedge the shared main process.
   */
  readonly net: {
    fetch(
      url: string,
      init?: {
        method?: string
        headers?: Record<string, string>
        body?: string
        timeoutMs?: number
      }
    ): Promise<{
      ok: boolean
      status: number
      headers: Record<string, string>
      body: string
      truncated: boolean
    }>
  }
  /**
   * Read-only view of the host's Lattice login (requires permissions: ["lattice-session"]).
   * Never exposes the refresh token; `getAccessToken()` returns a short-lived JWT that refreshes
   * automatically (useful for the plugin's own `/v1/ws` handshake).
   */
  readonly lattice: {
    session(): {
      configured: boolean
      baseUrl: string
      loggedIn: boolean
      user?: { id: string; username: string; displayName?: string | null; avatar?: string | null }
      role?: string
      deviceFingerprint: string
    }
    getAccessToken(): Promise<string | null>
    onSessionChanged(listener: (view: unknown) => void): () => void
    /**
     * Proxy a Lattice IM REST call through the host's authenticated transport
     * (requires permissions: ["lattice-request"]). Only IM/user-facing paths are allowed:
     * /v1/conversations, /v1/messages, /v1/topics, /v1/uploads, /v1/chunks,
     * /v1/media/turn-credentials, /v1/users, /v1/me, /v1/devices.
     */
    request<T>(
      pathname: string,
      options?: {
        method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
        body?: unknown
        query?: Record<string, string | number | boolean | undefined>
        timeoutMs?: number
      }
    ): Promise<T>
  }
  /**
   * Notification capabilities (require permissions: ["notifications"]).
   *
   * Two different mechanisms:
   * - `show`: transient **OS notification** (nothing stored, the OS shows it once);
   * - `push`: persistent **in-app message** in the shell's "Notifications" panel (unread state, survives a
   *   restart, clickable). Use this when the user should find it later.
   *
   * `target` decides where a click lands: a harness session or the plugin's own page.
   */
  readonly notifications: {
    show(input: {
      title: string
      body: string
      target?:
        | { kind: 'harness-topic'; topicId: number }
        | { kind: 'plugin-route'; pluginId: string; path: string }
      dedupeKey?: string
      silent?: boolean
    }): Promise<void>
    /** In-app message; resolves to the message id */
    push(input: {
      title: string
      description?: string
      /** Plugin-defined category */
      type?: string
      target?:
        | { kind: 'harness-topic'; topicId: number }
        | { kind: 'plugin-route'; pluginId: string; path: string }
    }): Promise<string>
  }
  /**
   * OS clipboard capability (main process; the renderer clipboard is gated by host permissions).
   * Requires permissions: ["clipboard-read"] / ["clipboard-write"].
   */
  readonly clipboard: {
    readText(): Promise<string>
    writeText(text: string, options?: { html?: string }): Promise<void>
    readImage(): Promise<{ mime: string; bytes: Uint8Array } | null>
    writeImage(input: { mime?: string; bytes?: Uint8Array; dataUrl?: string }): Promise<void>
    hasImage(): Promise<boolean>
    clear(): Promise<void>
  }
}
