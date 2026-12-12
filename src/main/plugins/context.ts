import { ipcMain } from 'electron'
import logger from 'electron-log'
import { addContribution, listContributions, removeContributions } from './contributions'
import { withPluginScope } from './plugin-guard'
import { onAppEvent as onHostAppEvent } from './app-events'
import { pluginNetFetch } from './plugin-net'
import { notifyPlugin } from '../notifications/notify-events'
import type { PluginManifest } from '../../shared/plugin/types'
import type { PluginNotificationInput } from '../../shared/notifications'
import { sanitizeNotificationTarget } from '../../shared/notifications'
import type { PluginInboxPushInput } from '../../shared/plugin/inbox'
import { pushInboxMessage } from '../notifications/inbox'
import { getPluginLatticeCapability, type PluginLatticeApi } from './lattice-capability'
import { unavailableLatticeApi } from './lattice-unavailable'
import { createPluginClipboard } from './clipboard-service'
import type { PluginClipboardApi } from '../../shared/plugin/clipboard'

/**
 * Main-process plugin context (a lightweight counterpart of the renderer `plugin-host/context.ts`).
 *
 * Contract:
 * - `install(ctx)` is reversible assembly: registered IPC channels and effects registered through
 *   `ctx.effect` are rolled back at once by the host when the plugin is disabled/uninstalled (effects
 *   in LIFO order);
 * - IPC channels must stay inside the plugin's own namespace `plugin:<namespace>:`; the host
 *   validates authoritatively to prevent plugins from taking each other's channels over (the same
 *   rules as the preload channel whitelist);
 * - main → renderer event channels (send only, no handler) are declared with `registerEvent`: the
 *   preload plugin channel whitelist only includes "channels this plugin declared", and event
 *   channels that were not declared are rejected by `window.api.plugin.on(...)` (subscribing from
 *   built-in plugins is gated by the same whitelist);
 * - plugin business code may import core modules (orm / settings / workspace, etc.) as usual, but
 *   **must not** register channels in core's IPC group table — ownership and lifecycle are expressed
 *   by this contract;
 * - multi-value contributions mounted with `contribute(key, value)` (e.g. AI tools) are part of the
 *   reversible assembly too: they are removed with `dispose()` on disable/uninstall, and consumers
 *   (the harness tool registry) see the change on their next pull.
 */

/** Channel namespace: the plugin id without the leading `plugin.` segment (plugin.demo → demo) */
export function channelNamespace(id: string): string {
  return id.startsWith('plugin.') ? id.slice('plugin.'.length) : id
}

/**
 * Namespace ownership table: the built-in `music` and the external `plugin.music` both map to
 * `plugin:music:`, which must be blocked (otherwise they take each other's channels over).
 * Ownership is declared at construction and released on dispose.
 */
const namespaceOwners = new Map<string, string>()

/**
 * Host wiring for "request a cloud sync" (`lattice/index.ts` injects `scheduleLatticePush`).
 *
 * Injected instead of importing `lattice/sync` directly: sync → plugins/host → this file, and static
 * imports would form a cycle (under the CJS bundle the side evaluated first gets half-initialized
 * exports). When not wired (unit tests, plugin hub not enabled) it is silently ignored and plugin
 * writes are unaffected.
 */
let syncRequester: ((pluginId: string) => void) | null = null

/** Wired by `lattice/index.ts` at startup (pass null to unbind) */
export function setPluginSyncRequester(fn: ((pluginId: string) => void) | null): void {
  syncRequester = fn
}

function claimNamespace(id: string, namespace: string): void {
  const owner = namespaceOwners.get(namespace)
  if (owner && owner !== id) {
    throw new Error(
      `Channel namespace 'plugin:${namespace}:' is already claimed by plugin '${owner}'`
    )
  }
  namespaceOwners.set(namespace, id)
}

function releaseNamespace(id: string, namespace: string): void {
  if (namespaceOwners.get(namespace) === id) namespaceOwners.delete(namespace)
}

/** IPC handler table: channel name → handler (arguments come in from the renderer through the generic bridge) */
export type IpcHandlerMap = Record<string, (...args: never[]) => unknown>

export interface MainPluginContext {
  /** Plugin id (manifest.id) */
  readonly id: string
  /** This plugin's channel namespace (the `<namespace>` in `plugin:<namespace>:`) */
  readonly namespace: string

  /** Registers IPC handlers; returns an undo action that removes only the channels registered by this call */
  registerIpc(handlers: IpcHandlerMap): () => void

  /**
   * Declares this plugin's "main → renderer" event channels (no ipcMain handler, only a sender).
   *
   * These channels enter `activePluginChannels()` together with the channels registered by
   * `registerIpc` and are pushed to the preload whitelist cache by `pushPluginChannels()`; without
   * the declaration the renderer cannot subscribe (preload only warns on subscribe, and nobody in
   * the main process ever sends on that channel) — and the channel must also stay inside
   * `plugin:<namespace>:`.
   */
  registerEvent(...channels: string[]): void

  /** Registers a reversible effect (e.g. a background service/timer); rolled back in LIFO order on disable */
  effect(register: () => void | (() => void)): void

  /**
   * Mounts a **multi-value contribution** (the same key may be contributed by several plugins; one
   * plugin may also contribute several entries).
   *
   * Semantics (pairing with `contributions`):
   * - **pull**: contributions are not dispatched or notified; consumers call `contributions(key)`
   *   whenever they need the current full set;
   * - **order-independent**: it can be read no matter whose install ran first; within the same key,
   *   entries are ordered by load order;
   * - **removed with the plugin**: the host tracks contributions by pluginId and removes them in
   *   `dispose()` on disable/uninstall, so the next pull no longer sees them (e.g. the plugin's tools
   *   no longer appear in the AI tool set assembled by harness).
   *
   * A contribution with an empty key is meaningless and throws directly (a failure during assembly
   * affects plugin loading — expose it early and fix it early).
   */
  contribute<T>(key: string, value: T): void

  /** Reads all contributions for a contribution point (for the host / registry owner, e.g. harness reading 'harness.tool') */
  contributions<T>(key: string): T[]

  /**
   * Asks the host to schedule a cloud sync (this plugin's data has been persisted).
   *
   * The host merges requests into one push with a **5-second debounce**; silently ignored when not
   * signed in to the plugin hub / not wired. Typical usage: call once after writing business tables,
   * not inside every loop iteration (the debounce only absorbs duplicate requests within a short
   * window).
   */
  requestSync(): void

  /**
   * Subscribe to a **host lifecycle event** (`app.window-focus` / `app.window-blur` /
   * `app.power-resume` / `app.power-suspend` / `app.workspace-changed` / `app.plugin-data-purged`).
   *
   * Returns an unsubscribe function; the subscription is also dropped automatically when the
   * plugin is disabled or uninstalled. Handlers run inside the plugin's guard scope, so a throw is
   * contained to the plugin (it cannot break the host or other plugins).
   */
  onAppEvent(name: string, handler: (payload: unknown) => void): () => void

  /**
   * Abstract **system-level capability** exposed to plugins: notifications and the in-app message
   * center. Both require `permissions: ["notifications"]`.
   *
   * Two different things on purpose:
   * - `show(...)` raises a transient **OS notification** (the operating system shows it once and
   *   stores nothing). Same policy as host notifications (master + per-kind switches, "only when
   *   the user is not looking at the window"), so a plugin cannot bypass the user's preferences.
   *   Plugins cannot impersonate host events: the kind is always `plugin` and the title is
   *   prefixed with the plugin's display name.
   * - `push(...)` adds a **persisted row** to the shell's message center ("Messages" panel) with unread
   *   state; it survives a restart and is the right call when the user should find it later.
   *   Clicking a row follows `target`.
   *
   * `target` decides where a click lands: omit it for "no navigation", pass
   * `{ kind: 'harness-topic', topicId }` to open an assistant session, or
   * `{ kind: 'plugin-route', pluginId: <own id>, path: '/<route>' }` to open the plugin's own page
   * (a plugin may only target its own id).
   */
  readonly notifications: {
    /** OS toast: transient, nothing stored */
    show(input: PluginNotificationInput): Promise<void>
    /** In-app message: persisted, unread state, appears in the shell message center */
    push(input: PluginInboxPushInput): Promise<string>
  }

  /**
   * Abstract **system-level capability**: read/write the OS clipboard from the main process.
   *
   * Use this instead of `electron.clipboard` (Electron 44 replaced its synchronous API with an
   * async MIME API, so the old image methods simply do not exist) and instead of renderer
   * `navigator.clipboard` (page permissions / focus gate it). Text supports an optional HTML
   * flavour; images are normalized to PNG by the host.
   *
   * Permissions (`plugin.json.permissions`): `clipboard-read` for readText/readImage/hasImage,
   * `clipboard-write` for writeText/writeImage/clear. Missing permission = readable error.
   */
  readonly clipboard: PluginClipboardApi
}

export class MainPluginContextImpl implements MainPluginContext {
  readonly namespace: string
  /** Notification capability (see the interface docs): permission-gated abstract host service */
  readonly notifications: {
    show(input: PluginNotificationInput): Promise<void>
    push(input: PluginInboxPushInput): Promise<string>
  }

  /**
   * Sanctioned outbound HTTP for plugins that call their own backend.
   *
   * Requires permissions: ["network"]. Prefer this over global `fetch` in plugin code: the host
   * enforces an abort timeout and an 8 MiB response cap so one plugin cannot wedge the shared main
   * process. Returns a plain `{ ok, status, headers, body, truncated }` object instead of a
   * `Response` (the body is already read, and the cap is reported explicitly).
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
   * Lattice plugin capability.
   *
   * Build-time injected by the main-process cloud seam at startup; a pristine build binds a tiny
   * unavailable stub instead, so calls fail with a readable error and no cloud module is pulled
   * into the bundle. The full permission model and API documentation live in the connected
   * implementation (`src/main/lattice/plugin-api.ts`).
   */
  readonly lattice: PluginLatticeApi

  /** Clipboard capability (see the interface docs): permission-gated abstract host service */
  readonly clipboard: PluginClipboardApi

  private readonly effects: Array<() => void> = []
  private readonly ownedChannels = new Set<string>()
  /** Event channels with only a sender (no ipcMain handler; they only take part in the preload whitelist) */
  private readonly eventChannels = new Set<string>()
  private disposed = false

  constructor(
    readonly id: string,
    private readonly manifest?: PluginManifest
  ) {
    this.namespace = channelNamespace(id)
    claimNamespace(id, this.namespace)
    this.notifications = {
      show: (input) => this.showNotification(input),
      push: async (input) => {
        this.assertPermission('notifications', 'ctx.notifications.push()')
        const target = sanitizeNotificationTarget(input?.target)
        if (target?.kind === 'plugin-route' && target.pluginId !== this.id) {
          throw new Error(
            `ctx.notifications.push target.pluginId must be this plugin '${this.id}' (a plugin may only target its own page with its own messages)`
          )
        }
        return pushInboxMessage(this.id, this.manifest?.name ?? this.id, {
          title: input?.title,
          description: input?.description,
          type: input?.type,
          target
        }).id
      }
    }
    this.net = {
      fetch: async (url, init) => {
        this.assertPermission('network', 'ctx.net.fetch()')
        return await pluginNetFetch(url, init)
      }
    }
    // Lattice is an edition-specific capability: the connected build injects a binder at startup
    // and a pristine build binds a tiny unavailable stub (no cloud module is pulled into this file).
    const latticeCapability = getPluginLatticeCapability()
    this.lattice = latticeCapability
      ? latticeCapability.bind({
          assertPermission: (permission, api) => this.assertPermission(permission, api),
          registerEffect: (undo) => this.effects.push(undo)
        })
      : unavailableLatticeApi(id)
    this.clipboard = createPluginClipboard(id, this.manifest?.permissions)
  }

  /**
   * Permission gate for abstract capabilities.
   *
   * Capabilities such as notifications / clipboard (and the connected edition's cloud capability)
   * are enforced the same way: declare the permission in `plugin.json`; otherwise the call fails
   * with a readable message instead of misbehaving silently.
   */
  private assertPermission(permission: string, api: string): void {
    if (this.disposed) {
      throw new Error(`Plugin '${this.id}' is disabled and can no longer call ${api}`)
    }
    if (!this.manifest?.permissions?.includes(permission)) {
      throw new Error(
        `Plugin '${this.id}' lacks the ${permission} permission: declare "${permission}" in plugin.json permissions before calling ${api}`
      )
    }
  }

  /** Channels currently owned (IPC handlers + event channels; used for logging/whitelist push) */
  get channels(): string[] {
    return [...this.ownedChannels, ...this.eventChannels]
  }

  registerEvent(...channels: string[]): void {
    const prefix = `plugin:${this.namespace}:`
    for (const channel of channels) {
      if (typeof channel !== 'string' || !channel.startsWith(prefix)) {
        throw new Error(`Event channel '${String(channel)}' must start with ${prefix}`)
      }
      this.eventChannels.add(channel)
    }
  }

  registerIpc(handlers: IpcHandlerMap): () => void {
    const prefix = `plugin:${this.namespace}:`
    const registered: string[] = []
    try {
      for (const [channel, handler] of Object.entries(handlers)) {
        if (!channel.startsWith(prefix)) {
          throw new Error(`Channel '${channel}' must start with ${prefix}`)
        }
        if (typeof handler !== 'function') {
          throw new Error(`Channel '${channel}' has no handler function`)
        }
        ipcMain.handle(channel, async (_event, ...args: unknown[]) => {
          // Every call enters the plugin context: 1) so things like a plugin's `process.exit` are
          // attributed and blocked; 2) so exceptions in the handler are logged with the plugin id
          // (otherwise only a context-free "Error invoking remote method" remains).
          return await withPluginScope({ id: this.id, surface: 'ipc', channel }, async () => {
            try {
              return await handler(...(args as never[]))
            } catch (err) {
              logger.error(`[Plugins] ${this.id} failed to handle channel ${channel}:`, err)
              throw err
            }
          })
        })
        this.ownedChannels.add(channel)
        registered.push(channel)
      }
    } catch (err) {
      // Partial failure: remove what was already registered so no half-registered plugin remains
      for (const channel of registered) {
        try {
          ipcMain.removeHandler(channel)
        } catch {
          // Ignore
        }
        this.ownedChannels.delete(channel)
      }
      throw err
    }

    return () => {
      for (const channel of registered) {
        try {
          ipcMain.removeHandler(channel)
        } catch {
          // Ignore
        }
        this.ownedChannels.delete(channel)
      }
    }
  }

  effect(register: () => void | (() => void)): void {
    let undo: void | (() => void)
    try {
      // Registration itself happens inside install's plugin context; rollback happens on disable
      // (when the context is gone), so wrap it too so that "cleanup code on disable" cannot take the
      // app down with process.exit either.
      undo = withPluginScope({ id: this.id, surface: 'effect' }, register)
    } catch (err) {
      logger.warn(`[Plugins] ${this.id} failed to register effect:`, err)
      return
    }
    if (typeof undo === 'function') {
      this.effects.push(() => withPluginScope({ id: this.id, surface: 'effect:undo' }, undo!))
    }
  }

  contribute<T>(key: string, value: T): void {
    if (typeof key !== 'string' || key.trim() === '') {
      throw new Error(`Contribution key must not be empty (plugin '${this.id}')`)
    }
    // Contributing from an already-disposed context would land in the registry and never be reclaimed, so block it
    if (this.disposed) {
      throw new Error(`Plugin '${this.id}' is disabled and can no longer contribute '${key}'`)
    }
    addContribution(this.id, key, value)
  }

  contributions<T>(key: string): T[] {
    return listContributions<T>(key)
  }

  requestSync(): void {
    if (this.disposed) return
    try {
      syncRequester?.(this.id)
    } catch (err) {
      // A failed sync request must never affect the plugin's write result
      logger.warn(`[Plugins] ${this.id} requestSync failed:`, err)
    }
  }

  /**
   * Subscribe to a host app event (see the interface docs).
   *
   * The subscription is a reversible effect: disabling the plugin unsubscribes it, so a stale
   * listener can never keep firing (the usual leak with `app.on(...)` in plugin code).
   */
  onAppEvent(name: string, handler: (payload: unknown) => void): () => void {
    if (this.disposed) {
      throw new Error(`Plugin '${this.id}' is disabled and can no longer subscribe to app events`)
    }
    if (typeof name !== 'string' || name.trim() === '') {
      throw new Error('ctx.onAppEvent requires an event name')
    }
    if (typeof handler !== 'function') {
      throw new Error('ctx.onAppEvent requires a handler function')
    }
    const unsubscribe = onHostAppEvent(name, (payload: unknown) => {
      withPluginScope({ id: this.id, surface: `app-event:${name}` }, () => handler(payload))
    })
    this.effects.push(unsubscribe)
    return unsubscribe
  }

  /** OS notification through the host capability (permission-gated; see `notifications`) */
  private async showNotification(input: PluginNotificationInput): Promise<void> {
    if (this.disposed)
      throw new Error(`Plugin '${this.id}' is disabled and can no longer send notifications`)
    if (!this.manifest?.permissions?.includes('notifications')) {
      throw new Error(
        `Plugin '${this.id}' lacks the notifications permission: declare "notifications" in plugin.json permissions before calling ctx.notifications.show(...)`
      )
    }
    if (!input || typeof input.title !== 'string' || typeof input.body !== 'string') {
      throw new Error('ctx.notifications.show requires { title, body }')
    }
    const title = input.title.trim()
    const body = input.body.trim()
    if (!title || !body) throw new Error('ctx.notifications.show title / body must not be empty')
    const target = sanitizeNotificationTarget(input.target)
    if (target?.kind === 'plugin-route' && target.pluginId !== this.id) {
      throw new Error(
        `ctx.notifications.show target.pluginId must be this plugin '${this.id}' (a plugin may only target its own page with its own notifications)`
      )
    }
    await notifyPlugin(this.id, this.manifest?.name ?? this.id, {
      title,
      body,
      // `target` is the current API; `topicId` stays supported for already-published plugins
      target,
      topicId: typeof input.topicId === 'number' ? input.topicId : undefined,
      dedupeKey: typeof input.dedupeKey === 'string' ? input.dedupeKey : undefined,
      silent: input.silent === true
    })
  }

  /** Rolls back all of this plugin's effects and channels (idempotent) */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    while (this.effects.length > 0) {
      const undo = this.effects.pop()!
      try {
        undo()
      } catch (err) {
        logger.warn(`[Plugins] ${this.id} failed to roll back effect:`, err)
      }
    }
    for (const channel of [...this.ownedChannels]) {
      try {
        ipcMain.removeHandler(channel)
      } catch {
        // Ignore
      }
    }
    this.ownedChannels.clear()
    this.eventChannels.clear()
    // Contributions are removed with the plugin on disable (pull semantics: the next consumption no longer sees this plugin's contributions)
    removeContributions(this.id)
    releaseNamespace(this.id, this.namespace)
  }
}
