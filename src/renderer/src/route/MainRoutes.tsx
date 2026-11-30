import React, { Suspense, lazy, useEffect, useState } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import RouteSkeleton from './RouteSkeleton'
import { usePluginRoutes } from '@renderer/plugin-host/PluginHostContext'
import { PluginBoundary } from '@renderer/plugin-host/PluginBoundary'
import PluginRepository from '@renderer/pages/PluginRepository'
import PluginDetail from '@renderer/pages/PluginDetail'
import Login from '@renderer/pages/Login'
import type { RegisteredRoute } from '@renderer/plugin-host/types'

// Route-level code splitting: the AI assistant (which pulls in heavy deps such as the code
// editor and diff view) and notes load on demand, so the first screen only loads the modules
// the current page needs, noticeably shortening the main window's ready-to-show time.
// System routes are static (they do not change as plugins are enabled or disabled); third-party
// plugin routes are still driven by the plugin registry.

/** System pages (module-level lazy: never create lazy during render or Suspense retries forever) */
const HarnessView = lazy(() => import('@renderer/pages/Harness'))
const NotesView = lazy(() => import('@renderer/pages/Notes'))
const MoreView = lazy(() => import('@renderer/pages/More'))
const SchedulesView = lazy(() => import('@renderer/pages/Schedules'))

/**
 * One plugin route's view host.
 *
 * **Why it manages its own loading instead of `<Suspense><lazy/></Suspense>`** (user report
 * 2026-11-30: every plugin reinstall flashed the page): a reinstall gives the route a new `load`
 * function, `lazyViewFor(load)` yields a new lazy component, and React unmounts the page and shows
 * the skeleton until the chunk resolves — even though the old component was perfectly usable.
 * This host loads the new module itself and keeps rendering the **previous component** until it is
 * ready, then swaps in place: the route no longer drops to a skeleton (or to the `*` redirect) on
 * reload, and the page's scroll/selection state survives until the actual new content replaces it.
 *
 * The element type of `PluginRouteView` (and its `key={path}`) never changes, so React never
 * remounts the host itself.
 */
const PluginRouteView: React.FC<{ route: RegisteredRoute }> = ({ route }) => {
  const loader = route.load
  const [loaded, setLoaded] = useState<{
    loader: NonNullable<RegisteredRoute['load']>
    Component: React.ComponentType
  } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    if (!loader) {
      setLoaded(null)
      setLoadError(null)
      return
    }
    let cancelled = false
    setLoadError(null)
    void loader()
      .then((mod) => {
        if (cancelled) return
        const Component = mod?.default
        if (typeof Component !== 'function' && typeof Component !== 'object') {
          throw new Error(`路由 ${route.path} 的懒加载模块没有导出组件（load() 应返回 { default: Component }）`)
        }
        // Same loader = same build: keep the currently displayed component (no remount).
        setLoaded((prev) =>
          prev?.loader === loader ? prev : { loader, Component: Component as React.ComponentType }
        )
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const message = err instanceof Error ? err.message : String(err)
        console.error(`[plugins] Failed to load route ${route.path}:`, err)
        // Keep showing the previous component when there is one: a failed hot reload must not blank
        // the page the user is on.
        setLoaded((prev) => {
          if (!prev) setLoadError(message)
          return prev
        })
      })
    return () => {
      cancelled = true
    }
  }, [loader, route.path])

  if (route.Component) {
    const Eager = route.Component
    return (
      <PluginBoundary pluginId={route.pluginId} surface="route">
        <Eager />
      </PluginBoundary>
    )
  }
  if (loaded) {
    const View = loaded.Component
    return (
      <PluginBoundary pluginId={route.pluginId} surface="route">
        <View />
      </PluginBoundary>
    )
  }
  if (loadError) {
    return (
      <div className="p-6 text-sm" style={{ color: 'var(--colorTextSecondary)' }}>
        插件页面加载失败：{loadError}
      </div>
    )
  }
  // First mount (nothing to preserve yet): the manifest skeleton, same as before.
  return <RouteSkeleton variant={route.skeleton ?? 'generic'} />
}

const MainRoutes: React.FC = () => {
  const routes = usePluginRoutes()

  return (
    <Routes>
      {/* System pages: chat (default) / notes. Compiled with the app, unaffected by plugin enable/disable */}
      <Route path="/" element={<Navigate to="/harness" replace />} />
      <Route
        path="/harness"
        element={
          <Suspense fallback={<RouteSkeleton variant="generic" />}>
            <HarnessView />
          </Suspense>
        }
      />
      <Route
        path="/notes"
        element={
          <Suspense fallback={<RouteSkeleton variant="generic" />}>
            <NotesView />
          </Suspense>
        }
      />
      {/* Schedules standalone page (below "Plugin Repository" in the sidebar) */}
      <Route
        path="/schedules"
        element={
          <Suspense fallback={<RouteSkeleton variant="generic" />}>
            <SchedulesView />
          </Suspense>
        }
      />
      {/* Login page: full-window standalone layout (the shell renders /login separately in AppShell without the sidebar) */}
      <Route path="/login" element={<Login />} />
      {/* System-level plugin repository */}
      <Route path="/plugins" element={<PluginRepository />} />
      <Route path="/plugins/:pluginId" element={<PluginDetail />} />
      {/* More (settings page): the sidebar entry is below the plugin repository; /more/:tab lands directly on one page */}
      <Route
        path="/more"
        element={
          <Suspense fallback={<RouteSkeleton variant="generic" />}>
            <MoreView />
          </Suspense>
        }
      />
      <Route
        path="/more/:tab"
        element={
          <Suspense fallback={<RouteSkeleton variant="generic" />}>
            <MoreView />
          </Suspense>
        }
      />
      {/* Third-party plugin routes (still registered by the plugin host; no longer part of the left system navigation) */}
      {routes.map((r) => (
        <Route key={r.path} path={r.path} element={<PluginRouteView route={r} />} />
      ))}
      <Route path="*" element={<Navigate to="/harness" replace />} />
    </Routes>
  )
}

export default MainRoutes
