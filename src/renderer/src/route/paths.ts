/**
 * Renderer route paths.
 *
 * The router table, the sidebar navigation, the account dock and in-app links used to spell the
 * same paths independently. A route rename therefore produced a dead navigation entry that only
 * failed at click time. Keep the top-level paths here; parameterized helpers cover the two nested
 * shapes (`/plugins/:pluginId`, `/more/:tab`).
 */
export const ROUTES = {
  root: '/',
  harness: '/harness',
  notes: '/notes',
  schedules: '/schedules',
  plugins: '/plugins',
  more: '/more',
  login: '/login'
} as const

/** `/plugins/<id>`; `encodeURIComponent` keeps ids with reserved characters addressable. */
export function pluginDetailPath(pluginId: string): string {
  return `${ROUTES.plugins}/${encodeURIComponent(pluginId)}`
}

/** `/more/<tab>` (settings pages). */
export function moreTabPath(tab: string): string {
  return `${ROUTES.more}/${encodeURIComponent(tab)}`
}
