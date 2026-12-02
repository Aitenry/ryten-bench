import type { zhCNPlugins } from '../zh-CN/plugins'

/**
 * Plugin hub area copy (English).
 *
 * Typed as `typeof zhCNPlugins`: missing or extra keys against the Chinese source are compile
 * errors.
 */
export const enUSPlugins: typeof zhCNPlugins = {
  page: {
    title: 'Plugins',
    description:
      'Plugin hub: manage installed plugins, browse the platform catalog, or turn a conversation into a plugin. Plugin data stays on this machine.'
  },
  sections: {
    installed: {
      label: 'Installed',
      description:
        'Manage the plugins installed on this machine: enable, disable, open settings, or view details.'
    },
    discover: {
      label: 'Discover',
      description:
        'Browse the platform catalog: install or update plugins, publish local plugins, and control sync and conflicts.'
    },
    workshop: {
      label: 'Workshop',
      description:
        'Manage plugin drafts: build, verify, install, export, or open the source folder.'
    }
  }
}
