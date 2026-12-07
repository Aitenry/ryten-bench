import type { zhCNSettings } from '../zh-CN/settings'

export const enUSSettings: typeof zhCNSettings = {
  title: 'Settings',
  nav: {
    groupGeneral: 'General',
    groupAssistant: 'Assistant',
    general: 'General settings',
    model: 'Model settings',
    graph: 'Knowledge graph',
    system: 'System info',
    systemData: 'System data',
    agents: 'Agents',
    skills: 'Skills',
    memory: 'Memory',
    mcp: 'MCP',
    schedules: 'Schedules',
    search: 'Web search',
    workshop: 'Workshop'
  },
  systemData: {
    pageDescription:
      'Inspect the vault, create, restore and manage encrypted backups, control the sync scope per dataset, and check local storage usage.'
  },
  plugins: {
    pageTitle: 'Plugin Manager',
    pageDescription: 'Uninstall/install plugins, or temporarily disable a feature',
    listTitle: 'Installed Plugins',
    listDescription:
      'Disabled features are removed from the app immediately and restored on re-enable',
    externalBadge: 'Third-party',
    loadFailed: '(load failed)',
    switchFail: 'Failed to toggle plugin state',
    install: 'Install third-party plugin',
    /** Row-level "⋯" menu */
    moreActions: 'More actions',
    enable: 'Enable',
    disable: 'Disable',
    disabledBadge: 'Disabled',
    uninstall: 'Uninstall',
    installFail: 'Failed to install plugin',
    uninstallFail: 'Failed to uninstall plugin',
    uninstallDone: 'Plugin uninstalled',
    uninstallTitle: 'Uninstall "{{name}}"',
    uninstallBody:
      'The plugin will be removed. You can reinstall it from the plugin repository at any time.',
    purgeCheckbox: 'Also delete this plugin\u2019s data on this device',
    purgeDetailCloud:
      'This cannot be undone. Your cloud backup is kept and syncs back after reinstalling.',
    purgeDetail: 'This cannot be undone.',
    purgeUnavailable: 'This plugin does not expose a data-purge handler (or is currently disabled)',
    purgeUnavailableDetail:
      'Uninstalling only removes its code; local data stays. To delete the data, enable the plugin first, then uninstall and tick the data-purge option.',
    uninstallConfirm: 'Uninstall',
    uninstallKeptData: 'Plugin uninstalled, data kept',
    installFromRepo: 'Install from plugin repository',
    installLocal: 'Install from local…',
    localInstalled: '"{{name}}" installed and enabled',
    localUpgraded: '"{{name}}" upgraded',
    repoTitle: 'Plugin repository',
    repoSource: 'Source: {{repo}}',
    repoRefresh: 'Refresh',
    repoLoading: 'Reading the plugin index…',
    repoEmpty: 'No installable plugins in the repository yet.',
    repoFailed: 'Could not read the plugin index: {{reason}}',
    repoInstall: 'Install',
    repoUpgrade: 'Upgrade',
    repoInstalled: 'Plugin installed',
    repoUpgraded: 'Plugin upgraded',
    repoInstalledBadge: 'installed',
    availableTitle: 'Built-in plugins available to install',
    availableDescription: 'Shipped with the app; can be installed again at any time',
    searchPlaceholder: 'Search plugins, authors or capabilities',
    filterAll: 'All',
    filterInstalled: 'Installed',
    filterDiscover: 'Discover',
    checkUpdates: 'Check updates',
    noDescription: 'No description',
    openDetail: 'View details',
    backToRepo: 'Back to plugin repository',
    pluginActions: 'Plugin actions',
    pluginInfo: 'Plugin information',
    pluginRuntime: 'Runtime status',
    openPage: 'Open plugin page',
    noPage: 'This plugin has no standalone page; use it from settings or the sidebar',
    installedState: 'Installed',
    notInstalledState: 'Not installed',
    source: 'Source',
    entry: 'Entry',
    version: 'Version',
    updateAvailable: 'Update available: v{{version}}',
    open: 'Open',
    pluginNotFound: 'Plugin not found or uninstalled',
    viewPlugins: 'Plugins',
    viewWorkshop: 'Plugin workshop',
    pluginSettings: 'Plugin settings',
    pluginSettingsDescription: 'Configuration owned by this plugin',
    noPluginSettings: 'This plugin does not provide a settings page',
    /** Pristine (no cloud hub) plugin repository: local install / workshop / per-plugin settings only */
    localOnlyBadge: 'Local plugin',
    localPageDescription:
      'This build has no cloud plugin hub: install and manage plugins locally. Plugin data stays on this machine.',
    localInstallHint:
      'Accepts a plugin folder, the plugin.json inside it, or a .zip package. Installed plugins are enabled automatically.',
    noPlugins: 'No plugins installed yet',
    noMatch: 'No matching plugins',
    workshopTitle: 'Plugin workshop'
  },
  general: {
    pageTitle: 'General',
    pageDescription: 'Manage the interface language, theme, desktop pet and notifications',
    language: {
      sectionTitle: 'Interface language',
      sectionDescription: 'Takes effect immediately, no restart required',
      rowTitle: 'Display language',
      rowDescription: 'Simplified Chinese / English'
    },
    theme: {
      sectionTitle: 'Theme',
      sectionDescription: 'In auto mode the light theme runs from 6:00 to 18:00, dark otherwise',
      rowTitle: 'Appearance',
      rowDescription: 'Light / Dark / Switch automatically by time of day',
      light: 'Light',
      dark: 'Dark',
      auto: 'Auto'
    },
    pet: {
      sectionTitle: 'Desktop pet',
      sectionDescription: 'Show or hide the desktop pet, choose its size and how it interacts',
      enableTitle: 'Enable desktop pet',
      enableDescription:
        'Hides the pet immediately when off; enabling it again brings it back from the bottom-right corner',
      scaleTitle: 'Pet size',
      scaleDescription: 'Drag to resize the model and its window; changes apply immediately',
      modelTitle: 'Model package',
      modelActiveTitle: '{{name}} model',
      modelDescription: 'Import a model package to use your own Three.js model',
      modelSelectPlaceholder: 'Select an imported package',
      importModel: 'Import model package',
      deleteModel: 'Delete model package',
      modelImportSuccess: 'Model package imported and selected',
      modelImportCanceled: 'Import canceled',
      modelDeleteConfirm: 'Delete this model package?',
      modelDeleteSuccess: 'Model package deleted',
      modelDeleteFailed: 'Could not delete the model package',
      modelImportFailed: 'Could not import the model package',
      modelPackageOnly: 'Only .zip model packages are supported, up to 64 MB',
      sourcesTitle: 'Interaction sources',
      assistantTitle: 'Assistant state',
      assistantDescription: 'Task start/complete/failure and running state',
      notificationsTitle: 'System notifications',
      notificationsDescription: 'Permission requests, questions, plan approvals and other OS notifications',
      schedulesTitle: 'Scheduled tasks',
      schedulesDescription: 'Notify when a scheduled task completes or fails',
      pluginsTitle: 'Plugin events',
      pluginsDescription: 'Mirror plugin notifications on the pet',
      systemTitle: 'System events',
      systemDescription: 'Power resume/suspend and similar host state',
      musicTitle: 'Music playback',
      musicDescription: 'Player events (when a plugin exposes them)',
      wakeTitle: 'Wake the pet for host alerts',
      wakeDescription: 'Off by default; system alerts never wake a sleeping pet',
      quietTitle: 'Quiet hours',
      quietDescription: 'During quiet hours only critical approval/permission alerts remain',
      quietStart: 'Starts',
      quietEnd: 'Ends',
      resetPosition: 'Reset bottom-right position',
      resetPositionDone: 'The desktop pet returned to the bottom-right corner'
    },
    tray: {
      sectionTitle: 'System tray',
      sectionDescription: 'What happens when the window is closed',
      rowTitle: 'Close to tray',
      rowDescription:
        'When enabled, closing the window keeps the app running in the system tray — restore or quit from the tray icon at any time. When disabled, closing the window exits the app.'
    },
    notifications: {
      sectionTitle: 'System notifications',
      sectionDescription:
        'Raise an OS notification when the window is minimized, another app is focused or you are away — for things that need you: authorization, questions, plan approval, completed tasks',
      enableTitle: 'Enable system notifications',
      enableDescription:
        'When off the app raises no OS notifications at all (plugins cannot either)',
      onlyWhenInactiveTitle: 'Only when I am away',
      onlyWhenInactiveDescription:
        'Do not notify while the window is in the foreground and focused, to avoid duplicate interruptions',
      kinds: {
        permission: 'Authorization requests',
        question: 'Questions waiting for my reply',
        'plan-review': 'Plans waiting for approval',
        'turn-complete': 'Completed tasks',
        'schedule-complete': 'Completed scheduled tasks',
        plugin: 'Plugin notifications'
      }
    }
  }
}
