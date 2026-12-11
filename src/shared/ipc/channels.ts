/**
 * Shell IPC channel names shared by the main process and the preload bridge.
 *
 * Why this file exists: the two sides of an `ipcMain` / `ipcRenderer` pair are wired
 * independently, and nothing type-checks a channel string. A rename on one side compiles and then
 * fails at runtime as a button that silently does nothing. Declaring each name once here makes a
 * rename a compile error on both sides.
 *
 * Scope: core shell capabilities only (window chrome, startup splash, lock screen, model
 * providers, system settings, native dialogs, weather, Mermaid preview). Feature namespaces keep
 * their own contracts: `harness:*` / `notes:*` are built from their namespace helper, plugins use
 * `src/shared/plugin/protocol.ts`, the data platform uses `DATA_PLATFORM_IPC`, and the account
 * client uses `LATTICE_IPC`. Do not add feature channels here.
 *
 * Naming convention: flat kebab-case (`provider-get-all`) for existing shell channels; do not
 * rename values while moving them into this table, because the channel name is part of the wire
 * contract used by older renderer bundles during an in-place update.
 */

/** App lifecycle / diagnostics. */
export const APP_CHANNELS = {
  /** Development heartbeat; the main process logs `pong`. */
  ping: 'ping',
  version: 'app-version',
  quit: 'app-quit',
  /** Registered plugin lifecycle hook labels, read by the acceptance harness. */
  lifecycleHooks: 'app-lifecycle-hooks',
  /** Read-only row counts for named tables (diagnostics only). */
  tableCounts: 'app-table-counts'
} as const

/** Startup splash: snapshot request plus the progress/error push events. */
export const STARTUP_CHANNELS = {
  state: 'init-state',
  progress: 'init-progress',
  complete: 'init-complete',
  error: 'init-error',
  vaultUnlockRequired: 'init-vault-unlock-required'
} as const

/** Window chrome. Commands are one-way; `maximized` is a main → renderer push. */
export const WINDOW_CHANNELS = {
  minimize: 'window-minimize',
  maximize: 'window-maximize',
  maximized: 'window-maximized',
  close: 'window-close',
  reload: 'window-reload',
  isMaximized: 'window-is-maximized',
  setTitle: 'window-set-title',
  titlebarOverlay: 'window-titlebar-overlay',
  nativeTheme: 'window-native-theme',
  editCommand: 'window-edit-command'
} as const

/** Lock screen / vault gate. */
export const LOCK_SCREEN_CHANNELS = {
  state: 'lock-screen-state',
  /** Synchronous first-frame snapshot read by preload before any page script runs. */
  stateSync: 'lock-screen-state-sync',
  changed: 'lock-screen-changed',
  lock: 'lock-screen-lock',
  unlockVault: 'lock-screen-unlock-vault',
  configure: 'lock-screen-configure'
} as const

/** Model provider configuration plus the list-changed push. */
export const PROVIDER_CHANNELS = {
  getAll: 'provider-get-all',
  getById: 'provider-get-by-id',
  getDefault: 'provider-get-default',
  getEnabled: 'provider-get-enabled',
  create: 'provider-create',
  createBatch: 'provider-create-batch',
  update: 'provider-update',
  delete: 'provider-delete',
  deleteBatch: 'provider-delete-batch',
  setDefault: 'provider-set-default',
  lookupProfile: 'provider-lookup-profile',
  fetchModels: 'provider-fetch-models',
  changed: 'providers-changed'
} as const

/** Persisted system settings. */
export const SETTINGS_CHANNELS = {
  getAll: 'system-settings-get-all',
  update: 'system-settings-update'
} as const

/** Native file pickers. */
export const DIALOG_CHANNELS = {
  selectImageFile: 'select-image-file',
  selectTextFile: 'select-text-file'
} as const

/** Weather widget. */
export const WEATHER_CHANNELS = {
  get: 'weather-get',
  update: 'weather-update'
} as const

/** Mermaid preview window. */
export const MERMAID_CHANNELS = {
  preview: 'mermaid-preview'
} as const
