import type { PluginRenderContext } from './context'
import Page from './Page'

/**
 * Renderer entry: the host calls install(ctx) when it loads this plugin.
 *
 * Every registration is a **reversible assembly**: the host removes all of them when the
 * plugin is disabled (route unmounts, strings removed), so no manual unregistering is needed.
 *
 * The page is opened from the plugin repository or the plugin quick switcher (Ctrl/Cmd+K):
 * plugins have no sidebar entry of their own.
 */
const plugin = {
  install(ctx: PluginRenderContext): void {
    ctx.use('route').register({
      path: '/${vars.id}',
      load: () => import('./Page')
    })
  }
}

export default plugin
