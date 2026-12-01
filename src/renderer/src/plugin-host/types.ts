import type { ComponentType, ReactNode } from 'react'
import type { PluginManifest } from '@shared/plugin/types'
import type { PluginContext } from './context'

/**
 * Renderer-side plugin host type system.
 *
 * Context keys (HostServiceKey) map mount points such as routes, navigation entries, settings pages
 * and providers to keys in a shared context: plugins declare dependencies by key (inject), and the
 * host consumes them through registries.
 */

/** Lazy loader factory: returns the default-exported page component (built-in plugins use a vite dynamic import chunk) */
export type LazyLoader = () => Promise<{ default: ComponentType }>

export interface RegisteredRoute {
  pluginId: string
  path: string
  /** Skeleton variant (string; unknown values fall back to the generic skeleton) */
  skeleton?: string
  /** Lazily loaded; mutually exclusive with Component */
  load?: LazyLoader
  /** Render immediately (e.g. built-in pages used on the first screen); mutually exclusive with load */
  Component?: ComponentType
}

/**
 * **Declarative pre-registration item**: pure metadata from the main-process list
 * (`PluginListEntry.routes`), with no components or loaders.
 *
 * Difference from a real registration: the real registration is supplied by the plugin's
 * `install(ctx)` (with `Component`/`load`) and is authoritative; the declaration is only a
 * first-frame placeholder and is overridden by the real registration on the same `path`
 * (see `declare()` and `getRoutes` in `host.ts`).
 */
export interface PluginDeclaration {
  /** Routes (without `load`/`Component` → `MainRoutes` renders the `RouteSkeleton` skeleton) */
  routes?: { path: string; skeleton?: string }[]
}

export interface SettingsSectionRegistration {
  pluginId: string
  tabKey: string
  labelKey: string
  icon: ReactNode
  group: string
  order: number
  Component: ComponentType
}

export type ProviderComponent = ComponentType<{ children: ReactNode }>

export interface AppProviderRegistration {
  pluginId: string
  Provider: ProviderComponent
  order: number
}

/** Registry service: register returns a dispose function (reversible effect); the host clears the whole group when a plugin unloads */
export interface RegistryService<T extends { pluginId: string }> {
  register(item: Omit<T, 'pluginId'>): () => void

  getAll(): T[]
}

/** Fixed service keys built into the host (cannot be provided by plugins) */
export interface HostServices {
  route: RegistryService<RegisteredRoute>
  settingsSection: RegistryService<SettingsSectionRegistration>
  appProvider: RegistryService<AppProviderRegistration>
  api: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> }
  i18n: { addResources: (ns: string, resources: Record<string, unknown>) => void }
  events: {
    on: (channel: string, cb: (data?: unknown) => void) => () => void
    emit: (channel: string, data?: unknown) => void
  }
  /** Unread badge for this plugin's navigation entry (host clears it when the plugin unloads) */
  badge: {
    set(count: number): void
  }
  /** Plugin-private persistence (namespace isolated by plugin id) */
  storage: {
    get<T>(key: string): T | null
    set(key: string, value: unknown): void
    remove(key: string): void
  }
}

export type HostServiceKey = keyof HostServices

/** Plugin: manifest + install (the implementation-layer entry point) */
export interface Plugin {
  manifest: PluginManifest

  /** Reversible install: inverse operations of registrations go onto the ctx.effect rollback stack; the returned dispose runs last */
  install(ctx: PluginContext): void | (() => void) | Promise<void | (() => void)>
}
