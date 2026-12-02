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
    pageDescription: 'Manage the interface language, theme and security options',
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
      enableDescription: 'When off the app raises no OS notifications at all (plugins cannot either)',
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
    },
    lock: {
      sectionTitle: 'Lock screen',
      sectionDescription:
        'Press Esc to lock now; the app also locks on launch, when minimized and after the idle duration below',
      enableTitle: 'Enable lock screen',
      enableDescription:
        'When off, the lock on startup, Esc, auto-lock and lock-on-minimize are all disabled',
      autoLockTitle: 'Auto-lock',
      autoLockDescription:
        'Locks once the system has been idle for this long; minimizing or hiding to the tray also locks immediately',
      autoLockOff: 'Never',
      autoLockMinutes: '{{minutes}} min',
      passwordTitle: 'Lock screen passcode',
      passwordDescription: 'Six digits; only a salted hash is stored and the UI never sees it',
      changePassword: 'Change passcode',
      defaultCodeWarning:
        'Still using the default passcode 123456 — that is as good as no lock. Change it now.'
    },
    passwordModal: {
      title: 'Change lock screen passcode',
      setTitle: 'Set lock screen passcode',
      oldPassword: 'Current passcode',
      newPassword: 'New passcode',
      confirmPassword: 'Confirm new passcode',
      oldPasswordRequired: 'Please enter the current passcode',
      newPasswordRequired: 'Please enter a new passcode',
      confirmPasswordRequired: 'Please enter the new passcode again',
      sixDigits: 'The passcode must be exactly 6 digits',
      mismatch: 'The two passcodes do not match',
      wrongOldPassword: 'The current passcode is incorrect',
      changeFailed: 'Could not change the passcode, try again later',
      changeSuccess: 'Lock screen passcode updated'
    }
  }
}
