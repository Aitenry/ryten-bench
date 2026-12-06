import { ElectronAPI } from '@electron-toolkit/preload'
import type { LlmProviderInput, LlmProviderConfig } from '../main/database/mapper/provider'
import type { LockScreenSnapshot, LockUnlockResult, SystemSettings } from '../main/types/settings'
import type { PluginListEntry } from '../shared/plugin/types'
import type { PluginInboxMessage } from '../shared/plugin/inbox'
import type { AppUpdateState } from '../shared/update/types'
import type { ActivitySnapshot } from '../shared/activity'
import type { PetCommand, PetHitRegion, PetStateSnapshot } from '../shared/pet'
import type {
  PetBubblePayload,
  PetIntent,
  PetInteractionPreferences,
  PetOpenTarget,
  PetRuntimeState,
  PetSignal
} from '../shared/pet-interactions'
import type { PetModelLoadResult, PetModelsSnapshot } from '../shared/pet'
import type {
  BackupBytesDto,
  BackupCreateRequest,
  BackupCreateResultDto,
  BackupDeleteResultDto,
  BackupIdRequest,
  BackupListEntryDto,
  BackupMaintenanceStateDto,
  BackupPinRequest,
  BackupPinResultDto,
  BackupRestoreResultDto,
  BackupStoreUsageDto,
  DataPlatformResult,
  EnrollPrfRequest,
  ForgetEntityRequest,
  ForgetEntityResultDto,
  InitializeVaultRequest,
  InitializeVaultResultDto,
  ListSyncEntitiesRequest,
  ProfileVaultStatusDto,
  RestoreVaultFromAccountRequest,
  RestoreVaultFromAccountResultDto,
  SetSyncScopeRequest,
  SyncEntitySummaryDto,
  SyncScope,
  SyncStatusDto,
  UnlockVaultRequest,
  VaultEscrowStatusDto,
  VaultStatusDto
} from '../shared/data-platform/api'
import type {
  HubDetail,
  HubListResult,
  LatticeAutoInstallSettingResult,
  LatticeImportLocalDirResult,
  LatticeInstallResult,
  LatticeInstallSummary,
  LatticeListQuery,
  LatticeLoginInput,
  LatticeLoginResult,
  LatticeMeResult,
  LatticeRepublishInput,
  LatticeRepublishResult,
  LatticeSetBaseUrlResult,
  LatticeSetPluginRootResult,
  LatticeStatus,
  LatticeSyncDetails,
  LatticeSyncInput,
  LatticeSyncResult,
  LatticeUploadProgress,
  LatticeUploadResult
} from '../main/lattice/types'

/**
 * Result of installing a plugin locally (archive / folder).
 *
 * `canceled` and `error` are separate: clicking cancel in a system chooser is not a failure and
 * the panel should not show red text (`ok: true, canceled: true`).
 */
interface LocalPluginInstallResult {
  ok: boolean
  canceled?: boolean
  id?: string
  name?: string
  version?: string
  /** true = an existing installation with the same id was overwritten (the panel shows "upgraded") */
  upgraded?: boolean
  error?: string
}

/**
 * core capabilities exposed by preload to the renderer (`window.api`).
 *
 * - `api.system`: channel bridge for system features (AI assistant / notes), plain `harness:*` / `notes:*`;
 * - `api.plugin`: generic bridge for third-party plugins (`plugin:<namespace>:*` + channel
 *   allowlist), with types provided by the plugin's own `shared/types.ts`.
 */
interface Api {
  /** Shell activity feed: snapshots of running work, pushed by the main process. */
  activity: {
    getSnapshot(): Promise<ActivitySnapshot>
    acknowledgeFailures(): Promise<void>
    onChanged(listener: (snapshot: ActivitySnapshot) => void): () => void
  }
  file: {
    selectImageFile: (
      allowImages?: boolean
    ) => Promise<{ dataUrl: string; fileName: string; isImage: boolean } | null>
    selectTextFile: () => Promise<{ fileName: string; filePath: string } | null>
    /** Get the real disk path of a clipboard/drag File; returns an empty string when there is no on-disk source (e.g. an image copied from a web page) */
    getPathForFile: (file: File) => string
  }
  lock: {
    /**
     * Snapshot read synchronously in preload, before any page script: the very first render uses it
     * to decide whether the lock screen (passphrase page) or the startup loading page comes first.
     */
    getInitialState: () => LockScreenSnapshot | null
    /** Lock-screen snapshot held by the main process (no secret material at all) */
    getState: () => Promise<LockScreenSnapshot>
    /** Lock manually (Esc) */
    lock: () => Promise<LockScreenSnapshot>
    /**
     * Release the lock screen after a successful vault unlock with a vault factor (merged gate).
     * Only clears the screen when the vault is unlocked now.
     */
    unlockWithVault: () => Promise<LockUnlockResult>
    /** Toggle / auto-lock duration */
    configure: (patch: {
      enabled?: boolean
      autoLockMinutes?: number
    }) => Promise<LockScreenSnapshot>
    /** Lock-state push (returns an unsubscribe function) */
    onChanged: (callback: (state: LockScreenSnapshot) => void) => () => void
  }
  providers: {
    getAll: () => Promise<LlmProviderConfig[]>
    getById: (id: number) => Promise<LlmProviderConfig | null>
    getDefault: () => Promise<LlmProviderConfig | null>
    getEnabled: () => Promise<LlmProviderConfig[]>
    create: (input: LlmProviderInput) => Promise<number>
    createBatch: (inputs: LlmProviderInput[]) => Promise<{
      created: number
      skipped: number
    }>
    update: (id: number, updates: Partial<LlmProviderInput>) => Promise<boolean>
    delete: (id: number) => Promise<boolean>
    deleteBatch: (ids: number[]) => Promise<number>
    setDefault: (id: number) => Promise<boolean>
    lookupProfile: (modelId: string) => Promise<Record<string, unknown> | null>
    fetchModels: (
      providerType: string,
      baseUrl?: string,
      apiKey?: string
    ) => Promise<{ id: string; metadata: Record<string, unknown> | null }[]>
    /** Provider config change push (after enable/disable/changing the default) */
    onChanged: (callback: () => void) => () => void
  }
  systemSettings: {
    /**
     * Theme resolved in the main process before window creation (synchronous seed for the first
     * paint; `getAll()` below is async and only used to reconcile the rest of the settings).
     */
    initialTheme: {
      mode: 'light' | 'dark' | 'auto'
      effective: 'light' | 'dark'
    }
    getAll: () => Promise<SystemSettings>
    update: (updates: Partial<SystemSettings>) => Promise<boolean>
  }
  /** App update snapshot / actions (source and installer stay in the main process) */
  appUpdate: {
    getState: () => Promise<AppUpdateState>
    check: () => Promise<AppUpdateState>
    download: () => Promise<boolean>
    restart: () => Promise<boolean>
    onState: (callback: (state: AppUpdateState) => void) => () => void
  }
  /**
   * Data platform: vault lifecycle, encrypted local backups and the sync status / scope switches.
   *
   * Exposed in both editions (a pristine build has the same local surface, without cloud controls).
   * Every call resolves to the `DataPlatformResult` union: a locked vault is
   * `{ ok: false, code: 'vault-locked' }`, never a thrown IPC error.
   */
  dataPlatform: {
    /** Current vault state (`uninitialized` / `locked` / `unlocked`); safe before initialization. */
    getVaultStatus: () => Promise<DataPlatformResult<VaultStatusDto>>
    /** Create the vault from a new passphrase; resolves with the one-time recovery code. */
    initializeVault: (
      request: InitializeVaultRequest
    ) => Promise<DataPlatformResult<InitializeVaultResultDto>>
    /** Unlock with a passphrase, recovery code or WebAuthn PRF output. */
    unlockVault: (request: UnlockVaultRequest) => Promise<DataPlatformResult<VaultStatusDto>>
    /** Drop the in-memory master key. */
    lockVault: () => Promise<DataPlatformResult<VaultStatusDto>>
    /**
     * Account-side key escrow state: a connected transport plus whether the account already holds
     * an escrow record (the panel offers "restore from account" only when it is restorable).
     */
    getVaultEscrowStatus: () => Promise<DataPlatformResult<VaultEscrowStatusDto>>
    /**
     * Restore the local vault from the account's escrow record: the account password opens it and
     * the new passphrase protects the adopted master key. Resolves with the one-time recovery code.
     */
    restoreVaultFromAccount: (
      request: RestoreVaultFromAccountRequest
    ) => Promise<DataPlatformResult<RestoreVaultFromAccountResultDto>>
    /** At-rest state of the local profile (plaintext / sealed / in progress / error). */
    getProfileVaultStatus: () => Promise<DataPlatformResult<ProfileVaultStatusDto>>
    /**
     * Enroll a WebAuthn PRF unlock factor on the unlocked vault. The PRF output is used once in the
     * main process to wrap the master key and is never persisted or logged.
     */
    enrollPrf: (request: EnrollPrfRequest) => Promise<DataPlatformResult<VaultStatusDto>>
    /** Backup catalog, newest first (`valid` entries carry a manifest summary; invalid ones an error). */
    listBackups: () => Promise<DataPlatformResult<BackupListEntryDto[]>>
    /**
     * Create a backup of the selected datasets. The renderer passes ids only; entity payloads are
     * exported by the main process (no-op until the exporter wiring lands).
     */
    createBackup: (
      request?: BackupCreateRequest
    ) => Promise<DataPlatformResult<BackupCreateResultDto>>
    /** Verify and restore a backup; applying the restored data stays in the main process. */
    restoreBackup: (request: BackupIdRequest) => Promise<DataPlatformResult<BackupRestoreResultDto>>
    /** Delete a backup; a pinned backup is refused (`backup-pinned`) until it is unpinned. */
    deleteBackup: (request: BackupIdRequest) => Promise<DataPlatformResult<BackupDeleteResultDto>>
    /** Pin / unpin a backup so the retention policy keeps it. */
    pinBackup: (request: BackupPinRequest) => Promise<DataPlatformResult<BackupPinResultDto>>
    /**
     * Exact on-disk usage of the whole backup store: every unique chunk file plus every manifest
     * file. Chunks shared between backups are counted once (unlike summing manifest totals).
     */
    getBackupStoreUsage: () => Promise<DataPlatformResult<BackupStoreUsageDto>>
    /** Bytes a delete followed by garbage collection would actually free for one backup. */
    getBackupBytes: (request: BackupIdRequest) => Promise<DataPlatformResult<BackupBytesDto>>
    /** Background maintenance status: last/next run, counters and the failed state. */
    getBackupMaintenanceState: () => Promise<DataPlatformResult<BackupMaintenanceStateDto>>
    /** Run one maintenance cycle now; resolves with the post-run state. */
    runBackupMaintenance: () => Promise<DataPlatformResult<BackupMaintenanceStateDto>>
    /** Sync snapshot: cursor, outbox counts and stalled changes. */
    getSyncStatus: () => Promise<DataPlatformResult<SyncStatusDto>>
    /** Resolved per-dataset sync switches (missing persisted values fall back to the defaults). */
    getScope: () => Promise<DataPlatformResult<SyncScope>>
    /** Persist a complete scope record; a partial record is rejected. */
    setScope: (request: SetSyncScopeRequest) => Promise<DataPlatformResult<SyncScope>>
    /** List the mapped entities of one dataset for the "Synced items" picker. */
    listSyncedEntities: (
      request: ListSyncEntitiesRequest
    ) => Promise<DataPlatformResult<SyncEntitySummaryDto[]>>
    /**
     * Remove one item from sync: local delete + queued tombstone + account purge. Resolves with
     * `pending: true` when the account purge has to wait (offline, locked vault, older server).
     */
    forgetEntity: (
      request: ForgetEntityRequest
    ) => Promise<DataPlatformResult<ForgetEntityResultDto>>
  }
  window: {
    minimize: () => void
    maximize: () => void
    close: () => void
    isMaximized: () => Promise<boolean>
    onMaximized: (callback: (maximized: boolean) => void) => () => void
    /**
     * Theme sync for the custom title bar and the system window controls overlay
     * (Window Controls Overlay). Only affects the colors of the system-drawn buttons and the
     * title bar background, not button behavior.
     */
    setTitleBarOverlay: (options: { color?: string; symbolColor?: string; height?: number }) => void
    /** Make the system window border/title bar follow the app theme */
    setNativeTheme: (mode: 'light' | 'dark' | 'system') => void
    /** Set the window title (native title bar: content - RytenBench) */
    setTitle: (title: string) => void
    /** Reload the current window (title bar "App → Reload") */
    reload: () => void
    /** Quit the app (normal quit cleanup, not hide-to-tray) */
    quit: () => void
    /** Edit commands (title bar "Edit" menu): delegated to the main process to invoke native webContents edit actions */
    edit: (command: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll') => void
  }
  /** Desktop pet window: visibility, drag, click-through and native pet-menu commands. */
  pet: {
    show: () => void
    hide: () => void
    toggle: () => void
    isVisible: () => Promise<boolean>
    getState: () => Promise<PetStateSnapshot>
    /** Begin/end the main-process drag loop (the renderer calls these once the pointer moves enough). */
    startDrag: () => void
    endDrag: () => void
    /** Click-through for the transparent area around the robot (`setIgnoreMouseEvents`). */
    setIgnoreMouse: (ignore: boolean) => void
    /** Publish the measured clickable area so the main process can toggle click-through. */
    setHitRegion: (region: PetHitRegion | null) => void
    /** Slide the pet window to the bottom-right corner before the idle sleep animation. */
    moveToCorner: () => Promise<void>
    /** Persisted model/window scale (0.3–1.0); resolves with the clamped value. */
    setScale: (scale: number) => Promise<number>
    /** Merge interaction preferences (sources/mode/wake/quiet hours/bubble duration). */
    setInteractions: (patch: Partial<PetInteractionPreferences>) => Promise<PetInteractionPreferences>
    /** Restore the default bottom-right position. */
    resetPosition: () => Promise<void>
    /** Read the active package descriptor plus its Three.js ES module source. */
    loadModel: () => Promise<PetModelLoadResult | null>
    listModels: () => Promise<PetModelsSnapshot>
    /** Opens a native `.zip` model-package picker; resolves null on cancel. */
    importModel: () => Promise<PetModelsSnapshot | null>
    selectModel: (id: string | null) => Promise<PetModelsSnapshot>
    deleteModel: (id: string) => Promise<PetModelsSnapshot>
    /** Subscribe to scale changes made from the settings window. */
    onScale: (callback: (scale: number) => void) => () => void
    /** Host interaction signals (assistant/notifications/schedules/plugins/system). */
    onSignal: (callback: (signal: PetSignal) => void) => () => void
    /** Allow-listed action sent back to the main-process interaction hub. */
    sendIntent: (intent: PetIntent) => void
    /** Report sleep state so the hub can apply the no-auto-wake policy. */
    reportState: (state: PetRuntimeState) => void
    /** Bubble window payload. */
    onBubble: (callback: (payload: PetBubblePayload) => void) => () => void
    /** Pet-requested navigation target (schedule page / pet settings). */
    onOpenTarget: (callback: (target: PetOpenTarget) => void) => () => void
    /** Open the native context menu at the current cursor position. */
    openMenu: () => void
    openMainWindow: () => void
    setAlwaysOnTop: (value: boolean) => void
    /** Commands from the native pet menu (expression/action/showcase). Returns an unsubscribe function. */
    onCommand: (callback: (command: PetCommand) => void) => () => void
  }
  /** Current platform (win32 / darwin / linux), same value as the main process's `process.platform` */
  platform: NodeJS.Platform
  weather: {
    getCurrent: (force?: boolean) => Promise<WeatherData>
    onUpdate: (callback: (data: WeatherData) => void) => () => void
  }
  /**
   * Channel bridge for system-level features (AI assistant / notes).
   *
   * Channel names are plain `harness:*` / `notes:*`: they are features compiled into the app,
   * not plugins, so they bypass the plugin host's enable state and channel allowlist; preload
   * only validates the prefix once.
   */
  system: {
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
    on: (channel: string, callback: (data: unknown) => void) => () => void
  }
  plugin: {
    /** Installed plugins and their enable state (scan result of `userData/plugins/<id>/`) */
    list: () => Promise<PluginListEntry[]>
    /**
     * **Synchronously** fetch the plugin list once (including enable state).
     * The renderer host needs the authoritative list synchronously during construction, and
     * only sync IPC can provide it at that moment.
     */
    listSync: () => PluginListEntry[]
    /** Enable/disable a plugin (persist and broadcast; the renderer loads/unloads immediately) */
    setEnabled: (id: string, enabled: boolean) => Promise<PluginListEntry[]>
    /** Install a plugin from a local path: a `.zip` archive, a plugin package directory, or the `plugin.json` inside it */
    installLocal: (source: string) => Promise<LocalPluginInstallResult>
    /** Show a system chooser to pick a local source and install it (the panel's only local install entry; cancel returns canceled) */
    installLocalFromDialog: () => Promise<LocalPluginInstallResult>
    /**
     * Uninstall a plugin and return the latest list.
     * Uninstalling always removes the plugin code; `purgeData` decides whether to also clear
     * data (false = data stays in the database).
     */
    uninstall: (id: string, purgeData: boolean) => Promise<PluginListEntry[]>
    /** Plugin enable-state change push (including install/uninstall) */
    onStateChanged: (callback: () => void) => () => void
    /** Plugin channel call (`plugin:<id>:` prefix; authoritatively validated by the main process) */
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
    /** Subscribe to plugin event channels (gated by a cached allowlist) */
    on: (channel: string, callback: (data: unknown) => void) => () => void
    /**
     * Read-only diagnostics: host lifecycle hooks contributed by each plugin (labels) + the
     * number of workspace event subscriptions.
     * Used to verify that "after disabling a plugin, app.preload / app.before-quit /
     * app.renderer-memory-dump and the workspace subscriptions no longer exist".
     */
    lifecycleHooks: () => Promise<{
      preload: string[]
      beforeQuit: string[]
      memoryDump: string[]
      workspaceListeners: number
    }>
    /**
     * Read-only diagnostics: the **load source** of each plugin's main module.
     * `package` = provided by the on-disk package's `main.cjs`; `absent` = installed but currently disabled (not loaded).
     */
    loadedFrom: () => Promise<
      Record<string, { installed: boolean; source: 'package' | 'absent'; file?: string }>
    >
    /** Read-only diagnostics: row counts of several tables (table names validated against an identifier allowlist) */
    tableCounts: (tables: string[]) => Promise<Record<string, number>>
    /** Report the host UI table's "key → export name" (used to generate the `plugin://host/ui.js` bridge) */
    reportHostUi: (names: Record<string, string[]>) => void
  }
  /**
   * Plugin **message center** (in-app inbox).
   *
   * Shell-only bridge: rows are created by plugins through `ctx.notifications.push(...)` in the
   * main process (permission- and ownership-checked there), never through this bridge. The renderer
   * reads the list, marks rows read and clears them.
   */
  pluginInbox: {
    /** All rows, oldest first */
    list: () => Promise<PluginInboxMessage[]>
    /** Mark the given ids read (omit = mark everything read); returns the updated list */
    markRead: (ids?: string[]) => Promise<PluginInboxMessage[]>
    /** Remove one plugin's rows (omit = clear all); returns the updated list */
    clear: (pluginId?: string) => Promise<PluginInboxMessage[]>
    /** Subscribe to inbox changes; returns an unsubscribe function */
    onChanged: (callback: (messages: PluginInboxMessage[]) => void) => () => void
  }
  /**
   * Lattice plugin hub (core channels, bypassing the plugin allowlist).
   *
   * Contract: §3; the IPC constants live in `src/main/lattice/types.ts` under `LATTICE_IPC`
   * (shared by main and preload).
   */
  lattice: {
    /** Current state (base URL / login state / user / role / latest sync summary) */
    status: () => Promise<LatticeStatus>
    /** Log in; on failure does not throw, returns `{ok:false,error}` (platform message) */
    login: (input: LatticeLoginInput) => Promise<LatticeLoginResult>
    /** Log out (best-effort server refresh revocation first, local state cleared unconditionally) */
    logout: () => Promise<{ ok: boolean }>
    /** Current user and role (`/v1/me`) */
    me: () => Promise<LatticeMeResult>
    /** Set the base URL (the RB_LATTICE_URL env var takes precedence; changing it clears the old login state) */
    setBaseUrl: (url: string) => Promise<LatticeSetBaseUrlResult>
    /** Plugin catalog (search / category / sort / pagination) */
    list: (query?: LatticeListQuery) => Promise<HubListResult>
    /** Plugin details (readme / version list / my install record) */
    detail: (pluginId: string) => Promise<HubDetail | null>
    /** Publish a locally installed plugin directly (install package + source, no chooser dialog) */
    publishInstalled: (pluginId: string) => Promise<LatticeUploadResult>
    /** Show a directory chooser and publish; user cancel → `{ok:true,canceled:true}` */
    pickAndUpload: () => Promise<LatticeUploadResult>
    /** Pick a .zip install package to publish */
    pickAndUploadZip: () => Promise<LatticeUploadResult>
    /** Pick "install package directory + source directory" to publish: the package and the source are two different zips */
    pickAndUploadWithSource: () => Promise<LatticeUploadResult>
    /** Publish by explicit path: `source` is the install package directory/zip; `sourcePath` is optional and uploads the source separately when given */
    uploadSource: (source: string, sourcePath?: string) => Promise<LatticeUploadResult>
    /** Download and install (or upgrade); on failure returns `{ok:false,error}` without throwing */
    install: (pluginId: string, version?: string) => Promise<LatticeInstallResult>
    /** View of locally installed plugins (local only, no network) */
    listInstalls: () => Promise<{ items: LatticeInstallSummary[] }>
    /** "Publish a new version": upload the whole source directory zip as both package and source */
    republish: (input: LatticeRepublishInput) => Promise<LatticeRepublishResult>
    /**
     * "Import from local": show a directory chooser and publish every plugin under the chosen
     * directory that has a `plugin.json` (both package and source are whole-directory zips);
     * returns a success/skip summary.
     */
    importLocalDir: (dir?: string) => Promise<LatticeImportLocalDirResult>
    /**
     * Explicitly set the "plugin storage path" and apply it immediately (called after importing
     * a local directory in the plugin hub). Only accepts a non-empty path; clearing the path
     * goes through the settings page.
     */
    setPluginRoot: (dir: string) => Promise<LatticeSetPluginRootResult>
    /**
     * Manual sync (push / pull / both; a bare string is also accepted).
     *
     * Extended input: `{direction, installMissing?}` — `installMissing` controls whether this
     * pull also installs plugins that "have an install record on the platform but no local
     * package"; when omitted it follows the setting (enabled by default).
     * The returned `autoInstall` carries success/failure details, `orphaned` lists install
     * records already deleted on the platform.
     */
    sync: (input?: LatticeSyncInput) => Promise<LatticeSyncResult>
    /** Sync details: auto-install success/failure details of the latest sync + orphaned records (failure reasons can be inspected) */
    syncDetails: () => Promise<LatticeSyncDetails>
    /** "Auto-install missing plugins" toggle (persisted setting; on by default) */
    setAutoInstallMissing: (enabled: boolean) => Promise<LatticeAutoInstallSettingResult>
    /** State change push (returns an unsubscribe function) */
    onStateChanged: (callback: (status: LatticeStatus) => void) => () => void
    /** Upload progress push (zip / meta / upload) */
    onUploadProgress: (callback: (progress: LatticeUploadProgress) => void) => () => void
    /** Sync result push (sent for both manual and background debounced syncs) */
    onSyncState: (callback: (result: LatticeSyncResult) => void) => () => void
  }
  mermaid: {
    /** Full-screen window preview of SVG (draggable/zoomable canvas) */
    preview: (svg: string) => Promise<void>
  }
}

interface WeatherData {
  location: string
  current: {
    temp: string
    weatherCode: number
    weatherDesc: string
    windSpeed: string
    humidity: number
    apparentTemp: string
  }
  daily: {
    label: string
    weatherDesc: string
    tempMax: string
    tempMin: string
    precipProb: number
  }[]
}

declare global {
  /**
   * Startup page bridge (`window.loading`): initialization progress snapshots and subscriptions.
   *
   * The type is declared only here (the renderer used to keep an early copy under
   * `resource/types/window.d.ts`, and the two had already drifted).
   */
  interface LoadingBridge {
    /** App version (can be shown on the startup page) */
    getAppVersion: () => Promise<string>
    /** Initialization progress snapshot (taken once when the startup page mounts, to handle initialization already started/finished) */
    getInitState: () => Promise<{
      complete: boolean
      error: string | null
      /** The profile is sealed and the vault must be unlocked before the database may be opened. */
      vaultUnlockRequired: boolean
      currentTask: string
      progress: number
      taskIndex: number
      totalTasks: number
    }>
    /** Initialization progress (returns an unsubscribe function) */
    onInitProgress: (
      callback: (data: {
        currentTask: string
        progress: number
        taskIndex: number
        totalTasks: number
      }) => void
    ) => () => void
    /** Initialization complete (returns an unsubscribe function) */
    onInitComplete: (callback: () => void) => () => void
    /** Initialization failed (returns an unsubscribe function) */
    onInitError: (callback: (errorMessage: string) => void) => () => void
    /**
     * The startup flow is parked at the vault gate: the local profile is sealed and the splash page
     * must ask the user to unlock the vault. Returns an unsubscribe function.
     */
    onVaultUnlockRequired: (callback: () => void) => () => void
  }

  interface Window {
    electron: ElectronAPI
    api: Api
    loading: LoadingBridge
  }
}
