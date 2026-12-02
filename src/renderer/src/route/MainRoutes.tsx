import React, { Suspense, lazy, useEffect, useState } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import RouteSkeleton from './RouteSkeleton'
import { cachedRouteComponent, preloadRouteComponent } from './route-view-cache'
import { usePluginRoutes } from '@renderer/plugin-host/PluginHostContext'
import { PluginBoundary } from '@renderer/plugin-host/PluginBoundary'
import { CloudPluginDetail, CloudPluginRepository, cloudRoutes, cloudUiSeam } from '@cloud-ui'
import {
  DEFAULT_PLUGIN_SECTION,
  PLUGIN_L1,
  PLUGIN_SECTIONS as ALL_PLUGIN_SECTIONS,
  availablePluginSections,
  pluginDetailPath,
  pluginSectionHasDetail,
  pluginSectionPath
} from '@renderer/navigation/pluginNav'
import PluginLegacyDetailRedirect from './PluginLegacyDetailRedirect'
import type { RegisteredRoute } from '@renderer/plugin-host/types'

/**
 * L2 plugin-hub sections exposed by this edition, resolved once from the seam capability flag:
 * Discover is connected-only, so a pristine build never registers or bundles its view.
 */
const PLUGIN_SECTIONS = availablePluginSections(cloudUiSeam.pluginHubCapabilities)

/** Sections with an L3 plugin detail route (the workshop is itself level 3). */
const PLUGIN_DETAIL_SECTIONS = PLUGIN_SECTIONS.filter((section) =>
  pluginSectionHasDetail(section.id)
)

/**
 * Sections declared by the shared model but not exposed by this edition (Discover in a pristine
 * build): a direct URL redirects to the default section instead of falling through to the legacy
 * plugin detail route.
 */
const PLUGIN_UNAVAILABLE_SECTIONS = ALL_PLUGIN_SECTIONS.filter(
  (section) => !PLUGIN_SECTIONS.some((available) => available.id === section.id)
)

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
const DataView = lazy(() => import('@renderer/pages/data/DataPage'))

/**
 * One plugin route's view host.
 *
 * **Why it no longer uses `<Suspense><lazy/></Suspense>`** (user report 2026-11-30: every plugin
 * reinstall flashed the page): a reinstall registers a new `load` function, so `lazyViewFor(load)`
 * yielded a new lazy type and React unmounted the page + showed the skeleton while the chunk
 * resolved. Now route components are cached by loader identity (`route-view-cache.ts`): the host
 * preloads the new routes inside the swap batch, so the commit already has the component and the
 * page swaps without a skeleton (and a provider-driven remount renders instantly too).
 *
 * The element type of `PluginRouteView` (and its `key={path}`) never changes, so React never
 * remounts the host itself.
 */
const PluginRouteView: React.FC<{ route: RegisteredRoute }> = ({ route }) => {
  const loader = route.load
  /** Cache fills asynchronously after the first attempt: this only triggers a re-render. */
  const [, setCacheTick] = useState(0)
  const [loadError, setLoadError] = useState<string | null>(null)
  const cachedComponent = loader ? cachedRouteComponent(loader) : undefined

  useEffect(() => {
    if (!loader) {
      setLoadError(null)
      return
    }
    if (cachedRouteComponent(loader)) {
      setLoadError(null)
      return
    }
    let cancelled = false
    setLoadError(null)
    void preloadRouteComponent(loader)
      .then(() => {
        if (!cancelled) setCacheTick((n) => n + 1)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setLoadError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [loader, route.path])

  // Eager registrations render directly (built-in pages used on the first screen).
  if (route.Component) {
    const Eager = route.Component
    return (
      <PluginBoundary pluginId={route.pluginId} surface="route">
        <Eager />
      </PluginBoundary>
    )
  }
  if (cachedComponent) {
    const View = cachedComponent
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
  // First mount before the chunk is ready: the manifest skeleton, same as before.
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
      {/* Data platform area: L1 `/data`, L2 `/data/:section`, L3 `/data/backups/:backupId`.
          The section model lives in `navigation/dataNav.ts`. */}
      <Route
        path="/data"
        element={
          <Suspense fallback={<RouteSkeleton variant="generic" />}>
            <DataView />
          </Suspense>
        }
      />
      <Route
        path="/data/:section"
        element={
          <Suspense fallback={<RouteSkeleton variant="generic" />}>
            <DataView />
          </Suspense>
        }
      />
      <Route
        path="/data/:section/:backupId"
        element={
          <Suspense fallback={<RouteSkeleton variant="generic" />}>
            <DataView />
          </Suspense>
        }
      />
      {/* Cloud-edition routes (connected: the standalone `/login` page; pristine: none) */}
      {cloudRoutes.map((route) => (
        <Route key={route.path} path={route.path} element={route.element} />
      ))}
      {/* Plugin hub area: L1 `/plugins`, L2 `/plugins/:section`, L3 `/plugins/:section/:pluginId`.
          The section list and the detail paths come from `navigation/pluginNav.ts`; the Discover
          section only exists when the edition seam exposes the platform catalog. */}
      <Route
        path={PLUGIN_L1.path}
        element={<Navigate to={pluginSectionPath(DEFAULT_PLUGIN_SECTION)} replace />}
      />
      {PLUGIN_SECTIONS.map((section) => (
        <Route
          key={section.id}
          path={pluginSectionPath(section.id)}
          element={<CloudPluginRepository section={section.id} sections={PLUGIN_SECTIONS} />}
        />
      ))}
      {PLUGIN_UNAVAILABLE_SECTIONS.map((section) => (
        <Route
          key={`${section.id}-unavailable`}
          path={pluginSectionPath(section.id)}
          element={<Navigate to={pluginSectionPath(DEFAULT_PLUGIN_SECTION)} replace />}
        />
      ))}
      {PLUGIN_DETAIL_SECTIONS.map((section) => (
        <Route
          key={`${section.id}-detail`}
          path={pluginDetailPath(section.id, ':pluginId')}
          element={<CloudPluginDetail section={section.id} />}
        />
      ))}
      {/* The workshop has no separate detail page: a stray detail segment falls back to the editor. */}
      <Route
        path={`${pluginSectionPath('workshop')}/:pluginId`}
        element={<Navigate to={pluginSectionPath('workshop')} replace />}
      />
      {/* Legacy `/plugins/:pluginId` URLs redirect to the detail below the Installed section. */}
      <Route path={`${PLUGIN_L1.path}/:pluginId`} element={<PluginLegacyDetailRedirect />} />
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
