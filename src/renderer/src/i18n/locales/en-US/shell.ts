import type { zhCNShell } from '../zh-CN/shell'

/* App shell copy: window frame, route skeleton and build-progress notifications. */
export const enUSShell: typeof zhCNShell = {
  menu: {
    // Built-in plugins only; standalone plugins ship their own captions
    // (planner.menu.title / music.menu.title).
    notes: 'Notes',
    harness: 'Assistant'
  },
  nav: {
    library: 'Library',
    pluginRepo: 'Plugin repository',
    schedules: 'Schedules',
    more: 'More'
  },
  quickSwitcher: {
    title: 'Plugin search',
    placeholder: 'Search plugins by name or description…',
    empty: 'No matching plugins (only enabled plugins with a page appear here)',
    hint: '↑↓ select · Enter open · Esc close',
    shortcut: 'Ctrl/Cmd + K',
    menuItem: 'Plugin search'
  },
  titleBar: {
    minimize: 'Minimize',
    maximize: 'Maximize',
    restore: 'Restore',
    close: 'Close',
    app: 'App',
    edit: 'Edit',
    settings: 'Settings…',
    reload: 'Reload',
    quit: 'Quit',
    undo: 'Undo',
    redo: 'Redo',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    selectAll: 'Select all'
  },
  rightBar: {
    messages: 'Notifications',
    settings: 'Settings'
  },
  unlock: {
    title: 'Screen locked',
    privacyNote: 'Unlocking happens locally. Your vault key never leaves this device.',
    // The lock screen is the vault gate: these strings belong to the shared UnlockPanel.
    vaultPrompt: 'Your local data is sealed. Unlock the vault to continue.',
    orUsePassphrase: 'Or use your passphrase',
    forgotPassphrase: 'Forgot the passphrase? Use a recovery code',
    usePassphraseInstead: 'Use the passphrase instead',
    vaultInvalidFactor: 'Incorrect vault passphrase or recovery code. Try again.',
    vaultSealBusy: 'The vault is finishing its lock transition. Try again in a moment.',
    vaultScreenUnavailable:
      'The vault unlocked, but the screen could not be released. Restart the app and try again.'
  },
  errorBoundary: {
    eyebrow: 'RUNTIME ERROR',
    title: 'Something unexpected happened while rendering the interface',
    reload: 'Reload'
  },
  pluginBoundary: {
    title: 'Plugin "{{name}}" failed to render',
    detail:
      'This surface belongs to the plugin. The host isolated the failure, so everything else keeps working.',
    retry: 'Retry',
    disable: 'Disable plugin',
    disableFailed: 'Could not disable: {{error}}',
    unavailable: 'Plugin unavailable'
  },
  /** A plugin route whose renderer chunk failed to load (shown in the route host) */
  pluginPageLoadFailed: 'Failed to load the plugin page: {{reason}}',
  windowTitle: {
    library: 'Library',
    pluginRepo: 'Plugin repository',
    schedules: 'Schedules',
    more: 'More',
    chatMode: 'Chat mode',
    workMode: 'Work mode',
    pluginMode: 'Plugin mode'
  },
  appearance: {
    toLight: 'Switch to light',
    toDark: 'Switch to dark'
  },
  update: {
    action: 'Update',
    retry: 'Retry',
    retryTitle: 'The last update failed. Click to retry: {{error}}',
    contentUpdate: 'Content update',
    contentAvailableTitle: '{{version}} has a content update. Click to download',
    contentReadyTitle: 'The {{version}} content update is ready. Click to restart',
    availableTitle: 'Version {{version}} is available. Click to download',
    availableTitleNoVersion: 'A new version is available. Click to download',
    downloadingTitle: 'Downloading update {{percent}}% ({{version}})',
    readyAction: 'Restart',
    readyTitle: '{{version}} is ready. Click to restart the app',
    restartingAction: 'Restarting',
    restartingTitle: 'Restarting and installing the update…',
    modalTitle: 'Update ready',
    modalBody: 'Restart the app to finish installing. This window will reopen.',
    statusReady: 'Download complete',
    statusInstalling: 'Installing update…',
    later: 'Later',
    restart: 'Restart now',
    restartingModalTitle: 'Restarting…',
    restartingBody:
      'Starting the installer. The app will close shortly; approve the system permission prompt if it appears, and it will reopen automatically when installation finishes.',
    newVersionFallback: 'the new version'
  },
  startup: {
    title: 'RytenBench, I got you',
    preparing: 'Preparing your workspace…',
    failed: 'Startup failed',
    vaultUnlockTitle: 'Unlock your vault',
    vaultUnlockDescription:
      'Local data is encrypted at rest. Enter your vault passphrase or recovery code to continue starting up.'
  },
  notificationList: {
    title: 'Notifications',
    markAllRead: 'Mark all read',
    empty: 'No notifications',
    emptyHint: 'Task progress and plugin messages will show up here',
    completed: 'Completed',
    timeJustNow: 'Just now',
    timeMinutesAgo: '{{count}} min ago',
    timeHoursAgo: '{{count}} h ago',
    fromPlugin: 'From {{name}}'
  },
  activity: {
    dock: {
      multi: '{{count}} active · {{kind}}',
      failed: '{{name}} failed',
      view: 'View'
    },
    panel: {
      title: 'Activity',
      close: 'Close activity panel',
      empty: 'Nothing is running'
    },
    vault: {
      title: 'Local vault',
      uninitialized: 'Not set',
      locked: 'Locked',
      unlocked: 'Unlocked',
      keystore: 'Keychain'
    },
    kind: {
      chat: 'Chat',
      plugin: 'Plugin',
      evolution: 'Evolution',
      workspace: 'Workspace'
    },
    chat: { title: 'Chat in progress' },
    plugin: {
      install: 'Installing plugin',
      update: 'Updating plugin',
      uninstall: 'Uninstalling plugin'
    },
    evolution: { title: 'Self-evolution' },
    workspace: { title: 'Workspace indexing' },
    stat: {
      queue: '{{count}} queued',
      step: 'Step {{current}}/{{total}}'
    }
  },
  routing: {
    loading: 'LOADING'
  },
  build: {
    initializing: 'Initializing',
    initializingMessage: 'Initializing...',
    unknownWiki: 'Knowledge base #{{id}}',
    progressSummary: '{{phase}} {{percent}}% — {{message}}',
    completedSummary: '{{entityCount}} entities, {{relationCount}} relations',
    completedSummary_one: '{{entityCount}} entities, {{relationCount}} relations',
    completedSummary_other: '{{entityCount}} entities, {{relationCount}} relations'
  }
}

