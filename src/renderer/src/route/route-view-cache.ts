import type { ComponentType } from 'react'
import type { LazyLoader } from '@renderer/plugin-host/types'

/**
 * Loaded-component cache for plugin routes, keyed by the route's **loader identity**.
 *
 * Why not `React.lazy` (`lazyViewCache.ts`): a warm reload registers a new loader, which yields a
 * new lazy type → the route host remounts and suspends on the new chunk (skeleton frame). This
 * cache lets the route view resolve a component synchronously when the chunk was already
 * preloaded, so a reload (or a plugin-provider remount) swaps content without a skeleton.
 *
 * Two consumers:
 * - `PluginHost.swapExternal` preloads every route of the plugin inside the same batch as the
 *   registration commit (the UI is frozen then, so the fetch costs no visible frame);
 * - `PluginRouteView` renders `cachedRouteComponent(loader)` immediately on mount and calls
 *   `preloadRouteComponent` in an effect otherwise.
 *
 * One promise per loader: a provider remount must not fetch the same module twice.
 */
const components = new WeakMap<LazyLoader, ComponentType>()
const inflight = new WeakMap<LazyLoader, Promise<ComponentType>>()

/** Already-loaded component for this exact loader (undefined when the chunk has not been loaded) */
export function cachedRouteComponent(loader: LazyLoader): ComponentType | undefined {
  return components.get(loader)
}

/**
 * Load (once) the route component for a loader and cache it.
 *
 * Rejects like the loader does; callers that preload should swallow/aggregate failures so one
 * broken route does not abort a plugin reload (the route view then shows its own error).
 */
export function preloadRouteComponent(loader: LazyLoader): Promise<ComponentType> {
  const cached = components.get(loader)
  if (cached) return Promise.resolve(cached)
  const pending = inflight.get(loader)
  if (pending) return pending
  const task = loader().then((mod) => {
    const Component = mod?.default
    if (typeof Component !== 'function' && typeof Component !== 'object') {
      throw new Error(
        'route lazy-load module does not export a component (load() must return { default: Component })'
      )
    }
    components.set(loader, Component)
    inflight.delete(loader)
    return Component
  })
  inflight.set(loader, task)
  // A rejected preload must not leave a poisoned entry behind: the next mount retries.
  task.catch(() => inflight.delete(loader))
  return task
}
