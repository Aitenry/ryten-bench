import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { LlmProviderInput, LlmProviderConfig } from '../shared/provider/types'
import type { LockScreenSnapshot, SystemSettings } from '../main/types/settings'
import type { PluginListEntry } from '../shared/plugin/types'
import {
  IPC_PLUGIN_CHANNELS_SYNC,
  IPC_PLUGIN_CHANNELS_UPDATED,
  IPC_PLUGIN_HOST_UI_EXPORTS,
  IPC_PLUGIN_STATE_CHANGED,
  IPC_PLUGINS_INSTALL_LOCAL,
  IPC_PLUGINS_LIST,
  IPC_PLUGINS_LIST_SYNC,
  IPC_PLUGINS_LOADED_FROM,
  IPC_PLUGINS_PICK_LOCAL,
  IPC_PLUGINS_SET_ENABLED,
  IPC_PLUGINS_UNINSTALL,
  PLUGIN_CHANNEL_RE
} from '../shared/plugin/protocol'
import { createBackupPreloadApi } from '@backup-preload'
import { ACTIVITY_CHANNELS, type ActivitySnapshot } from '../shared/activity'
import { normalizeThemeMode, resolveThemeMode, type EffectiveTheme } from '../shared/theme'
import { createCloudPreloadApi } from '@cloud-preload'
import { APP_UPDATE_CHANNELS, type AppUpdateState } from '../shared/update/types'
import type { PluginInboxMessage } from '../shared/plugin/inbox'
import { PLUGIN_INBOX_IPC } from '../shared/plugin/inbox'
import type { PetCommand, PetHitRegion, PetStateSnapshot } from '../shared/pet'
import { PET_IPC } from '../shared/pet'
import type {
  PetInteractionPreferences,
  PetRuntimeState,
  PetSignal
} from '../shared/pet-interactions'
import type {
  PetModelLoadResult,
  PetModelsSnapshot
} from '../shared/pet'
import {
  DATA_PLATFORM_IPC,
  type DataPlatformResult,
  type EnrollPrfRequest,
  type ForgetEntityRequest,
  type ForgetEntityResultDto,
  type InitializeVaultRequest,
  type InitializeVaultResultDto,
  type ListSyncEntitiesRequest,
  type ProfileVaultStatusDto,
  type RestoreVaultFromAccountRequest,
  type RestoreVaultFromAccountResultDto,
  type SetSyncScopeRequest,
  type SyncEntitySummaryDto,
  type SyncScope,
  type SyncStatusDto,
  type UnlockVaultRequest,
  type VaultEscrowStatusDto,
  type VaultStatusDto
} from '../shared/data-platform/api'
import {
  APP_CHANNELS,
  DIALOG_CHANNELS,
  LOCK_SCREEN_CHANNELS,
  MERMAID_CHANNELS,
  PROVIDER_CHANNELS,
  SETTINGS_CHANNELS,
  STARTUP_CHANNELS,
  WEATHER_CHANNELS,
  WINDOW_CHANNELS
} from '../shared/ipc/channels'

/**
 * Allowed prefixes for system-level feature channels.
 *
 * These channels belong to features compiled into the app, not loadable code, so they do not
 * need the "enabled channel allowlist"; the prefix is still checked on the preload side so that
 * third-party plugins (which only have `window.api.plugin`) cannot reach them.
 */
const SYSTEM_CHANNEL_RE = /^(harness|notes):[a-z0-9-]+$/

/**
 * Initial theme handoff from the main process.
 *
 * `createMainWindow()` resolves the saved theme (see `shared/theme.ts`) **before** the window is
 * created and passes it through `webPreferences.additionalArguments`. Preload runs before any page
 * script, so the very first render (the startup splash included) already has the right palette.
 *
 * Reading it here instead of the first `getAll()` round-trip matters twice over: that call is
 * async and also waits for database initialization, which is exactly why the splash used to
 * appear in the daytime/light theme and then switch to dark.
 */
function readRendererArg(name: string): string | undefined {
  const prefix = `--${name}=`
  const arg = process.argv.find((value) => value.startsWith(prefix))
  return arg ? arg.slice(prefix.length) : undefined
}

const initialThemeMode = normalizeThemeMode(readRendererArg('ryten-theme-mode'))
const argTheme = readRendererArg('ryten-theme')
const initialTheme: EffectiveTheme =
  argTheme === 'light' || argTheme === 'dark' ? argTheme : resolveThemeMode(initialThemeMode)

/**
 * Apply the theme class before the document paints. Without this the first HTML frame used the
 * light default (`.dark` was added from a React effect) even when the saved theme was dark.
 */
function applyInitialThemeClass(): void {
  const root = document.documentElement
  if (!root) return
  root.classList.toggle('dark', initialTheme === 'dark')
}
applyInitialThemeClass()
if (document.readyState === 'loading') {
  // The <html> element may not exist yet at preload evaluation time; keep the fallback cheap and
  // idempotent (React's ThemeProvider re-applies the same class from its own state).
  document.addEventListener('DOMContentLoaded', applyInitialThemeClass, { once: true })
}

/**
 * Cache of the enabled-plugin channel allowlist (authoritative registry in the main process,
 * refreshed by the plugin-channels-updated push).
 * Only a fast gate on the preload side: the real authoritative check is in the main process
 * (the channel belongs to the plugin and the plugin is enabled).
 */
const enabledPluginChannels = new Set<string>()
const applyPluginChannels = (list: unknown): void => {
  enabledPluginChannels.clear()
  if (Array.isArray(list)) {
    for (const channel of list) {
      if (typeof channel === 'string') enabledPluginChannels.add(channel)
    }
  }
}

ipcRenderer.on(IPC_PLUGIN_CHANNELS_UPDATED, (_event, list: unknown) => {
  applyPluginChannels(list)
})

// Startup race fix: the push (including the did-finish-load re-push) arrives later than the
// renderer's first frame, so the plugin Provider hits "allowlist not here yet" when subscribing
// to event channels in useEffect. preload runs before page scripts, so fetch the authoritative
// list synchronously here and make the very first window.api.plugin.on(...) see the right result.
try {
  applyPluginChannels(ipcRenderer.sendSync(IPC_PLUGIN_CHANNELS_SYNC))
} catch {
  // Main process entry not registered yet (abnormal startup path): fall back to push-only mode
}

/**
 * Lock-screen snapshot read synchronously before any page script.
 *
 * The first renderer frame decides which launch surface comes first: with the app lock screen
 * enabled the passphrase page must be the only thing on screen, and the startup loading page is
 * mounted only after the unlock (see `renderer/src/Root.tsx`). The async `lock-screen-state` invoke
 * resolves after that first paint, so the loading page used to flash in front of the passphrase
 * page; reading the authoritative snapshot here (same startup-race pattern as the channel sync
 * above) makes the first frame already correct.
 */
let initialLockScreenState: LockScreenSnapshot | null = null
try {
  const raw: unknown = ipcRenderer.sendSync(LOCK_SCREEN_CHANNELS.stateSync)
  if (raw && typeof raw === 'object') initialLockScreenState = raw as LockScreenSnapshot
} catch {
  // Main process entry not registered yet (abnormal startup path): the renderer bridge fetches the
  // snapshot as soon as it mounts and starts from "not known yet" until then.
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

// Custom APIs for renderer
// System features (AI assistant / notes) go through `api.system` (plain harness:* / notes:*
// channels); third-party plugins go through the generic bridge `api.plugin.invoke/on` (channels
// plugin:<namespace>:*, allowlist pushed by the main process). Only core shell capabilities live here.
const baseApi = {
  file: {
    selectImageFile: (allowImages?: boolean) =>
      ipcRenderer.invoke(DIALOG_CHANNELS.selectImageFile, allowImages),
    selectTextFile: () =>
      ipcRenderer.invoke(DIALOG_CHANNELS.selectTextFile) as Promise<{
        fileName: string
        filePath: string
      } | null>,
    // Get the real disk path of a clipboard/drag File; returns an empty string when there is no on-disk file (e.g. an image copied from a web page)
    getPathForFile: (file: File) => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    }
  },
  lock: {
    /**
     * Snapshot captured in preload before any page script (never a later state): lets the very
     * first render choose between the lock screen and the startup loading page.
     */
    getInitialState: () => initialLockScreenState,
    /** Lock-screen snapshot held by the main process (no secret material at all) */
    getState: () => ipcRenderer.invoke(LOCK_SCREEN_CHANNELS.state),
    /** Lock manually (Esc); the main process does not lock when disabled or no vault exists */
    lock: () => ipcRenderer.invoke(LOCK_SCREEN_CHANNELS.lock),
    /**
     * Release the lock screen after a successful vault unlock with a vault factor (fingerprint /
     * passphrase / recovery code). The main process still decides: it only clears the screen when
     * the vault is unlocked now.
     */
    unlockWithVault: () => ipcRenderer.invoke(LOCK_SCREEN_CHANNELS.unlockVault),
    /** Toggle / auto-lock duration (persistence also happens in the main process) */
    configure: (patch: { enabled?: boolean; autoLockMinutes?: number }) =>
      ipcRenderer.invoke(LOCK_SCREEN_CHANNELS.configure, patch),
    /** Lock-state push (auto lock / manual lock / unlock; returns an unsubscribe function) */
    onChanged: (callback: (state: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: unknown): void => {
        callback(state)
      }
      ipcRenderer.on(LOCK_SCREEN_CHANNELS.changed, listener)
      return () => {
        ipcRenderer.removeListener(LOCK_SCREEN_CHANNELS.changed, listener)
      }
    }
  },
  providers: {
    getAll: () => ipcRenderer.invoke(PROVIDER_CHANNELS.getAll) as Promise<LlmProviderConfig[]>,
    getById: (id: number) =>
      ipcRenderer.invoke(PROVIDER_CHANNELS.getById, id) as Promise<LlmProviderConfig | null>,
    getDefault: () =>
      ipcRenderer.invoke(PROVIDER_CHANNELS.getDefault) as Promise<LlmProviderConfig | null>,
    getEnabled: () => ipcRenderer.invoke(PROVIDER_CHANNELS.getEnabled) as Promise<LlmProviderConfig[]>,
    create: (input: LlmProviderInput) =>
      ipcRenderer.invoke(PROVIDER_CHANNELS.create, input) as Promise<number>,
    createBatch: (inputs: LlmProviderInput[]) =>
      ipcRenderer.invoke(PROVIDER_CHANNELS.createBatch, inputs) as Promise<{
        created: number
        skipped: number
      }>,
    update: (id: number, updates: Partial<LlmProviderInput>) =>
      ipcRenderer.invoke(PROVIDER_CHANNELS.update, id, updates) as Promise<boolean>,
    delete: (id: number) => ipcRenderer.invoke(PROVIDER_CHANNELS.delete, id) as Promise<boolean>,
    deleteBatch: (ids: number[]) =>
      ipcRenderer.invoke(PROVIDER_CHANNELS.deleteBatch, ids) as Promise<number>,
    setDefault: (id: number) => ipcRenderer.invoke(PROVIDER_CHANNELS.setDefault, id) as Promise<boolean>,
    lookupProfile: (modelId: string) =>
      ipcRenderer.invoke(PROVIDER_CHANNELS.lookupProfile, modelId) as Promise<Record<
        string,
        unknown
      > | null>,
    fetchModels: (
      providerType: string,
      baseUrl?: string,
      apiKey?: string
    ): Promise<{ id: string; metadata: Record<string, unknown> | null }[]> =>
      ipcRenderer.invoke(PROVIDER_CHANNELS.fetchModels, providerType, baseUrl, apiKey),
    onChanged: (callback: () => void) => {
      const handler = (): void => callback()
      ipcRenderer.on(PROVIDER_CHANNELS.changed, handler)
      return () => {
        ipcRenderer.off(PROVIDER_CHANNELS.changed, handler)
      }
    }
  },
  systemSettings: {
    /**
     * Theme resolved by the main process before the window was created.
     *
     * Synchronous by design: ThemeProvider seeds `themeMode` / `effectiveTheme` from it so the
     * first render (startup splash) already follows the saved setting instead of the
     * "auto at this hour" default that is later replaced by the async `getAll()` result.
     */
    initialTheme: {
      mode: initialThemeMode,
      effective: initialTheme
    },
    getAll: () => ipcRenderer.invoke(SETTINGS_CHANNELS.getAll) as Promise<SystemSettings>,
    update: (updates: Partial<SystemSettings>) =>
      ipcRenderer.invoke(SETTINGS_CHANNELS.update, updates) as Promise<boolean>
  },
  /**
   * App update bridge. The renderer only reads a snapshot and asks for actions; the source
   * (GitHub Releases now, Lattice later) and installer hand-off live entirely in the main process.
   */
  appUpdate: {
    getState: () => ipcRenderer.invoke(APP_UPDATE_CHANNELS.getState) as Promise<AppUpdateState>,
    check: () => ipcRenderer.invoke(APP_UPDATE_CHANNELS.check) as Promise<AppUpdateState>,
    download: () => ipcRenderer.invoke(APP_UPDATE_CHANNELS.download) as Promise<boolean>,
    restart: () => ipcRenderer.invoke(APP_UPDATE_CHANNELS.restart) as Promise<boolean>,
    onState: (callback: (state: AppUpdateState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: AppUpdateState): void => {
        callback(state)
      }
      ipcRenderer.on(APP_UPDATE_CHANNELS.stateChanged, handler)
      return () => {
        ipcRenderer.off(APP_UPDATE_CHANNELS.stateChanged, handler)
      }
    }
  },
  /**
   * Data platform: vault lifecycle, encrypted local backups and the sync status / scope switches.
   *
   * Edition-independent — a pristine build exposes the same local surface (no cloud controls). All
   * results use the union from `shared/data-platform/api.ts`; a locked vault is reported as
   * `{ ok: false, code: 'vault-locked' }`, never as a thrown IPC error.
   */
  dataPlatform: {
    /** Current vault state; works before the vault has been initialized. */
    getVaultStatus: () =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.vaultStatus) as Promise<
        DataPlatformResult<VaultStatusDto>
      >,
    /** Create the vault from a new passphrase; resolves with the one-time recovery code. */
    initializeVault: (request: InitializeVaultRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.vaultInitialize, request) as Promise<
        DataPlatformResult<InitializeVaultResultDto>
      >,
    /** Unlock with a passphrase, recovery code or WebAuthn PRF output. */
    unlockVault: (request: UnlockVaultRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.vaultUnlock, request) as Promise<
        DataPlatformResult<VaultStatusDto>
      >,
    /** Drop the in-memory master key. */
    lockVault: () =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.vaultLock) as Promise<
        DataPlatformResult<VaultStatusDto>
      >,
    /**
     * Account-side key escrow state: whether a connected transport is available and whether the
     * account already holds an escrow record, so the panel can offer "restore from account".
     */
    getVaultEscrowStatus: () =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.vaultEscrowStatus) as Promise<
        DataPlatformResult<VaultEscrowStatusDto>
      >,
    /**
     * Restore the local vault from the account's escrow record: the account password opens it and
     * the new passphrase protects the adopted master key. Resolves with the one-time recovery code.
     */
    restoreVaultFromAccount: (request: RestoreVaultFromAccountRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.vaultRestoreFromAccount, request) as Promise<
        DataPlatformResult<RestoreVaultFromAccountResultDto>
      >,
    /** At-rest state of the local profile (plaintext / sealed / in progress / error). */
    getProfileVaultStatus: () =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.vaultProfileStatus) as Promise<
        DataPlatformResult<ProfileVaultStatusDto>
      >,
    /**
     * Enroll a WebAuthn PRF unlock factor on an unlocked vault. The renderer performs the platform
     * assertion and passes the 32-byte PRF output once; the main process never persists or logs it.
     */
    enrollPrf: (request: EnrollPrfRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.vaultEnrollPrf, request) as Promise<
        DataPlatformResult<VaultStatusDto>
      >,
    /**
     * Backups exist only in the connected edition: that build ships the store, the
     * `data-platform:backup:*` handlers and the maintenance job. The edition-selected
     * `@backup-preload` seam contributes the invoke wrappers in the connected build and nothing in a
     * pristine one, so those method names never enter its preload bundle.
     */
    ...createBackupPreloadApi(),
    /** Sync snapshot: cursor, outbox counts and stalled changes. */
    getSyncStatus: () =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.syncStatus) as Promise<
        DataPlatformResult<SyncStatusDto>
      >,
    /** Resolved per-dataset sync switches (missing persisted values fall back to the defaults). */
    getScope: () =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.syncScopeGet) as Promise<DataPlatformResult<SyncScope>>,
    /** Persist a complete scope record; a partial record is rejected. */
    setScope: (request: SetSyncScopeRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.syncScopeSet, request) as Promise<
        DataPlatformResult<SyncScope>
      >,
    /** List the mapped entities of one dataset for the "Synced items" picker. */
    listSyncedEntities: (request: ListSyncEntitiesRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.entityList, request) as Promise<
        DataPlatformResult<SyncEntitySummaryDto[]>
      >,
    /**
     * Remove one item from sync: local delete + queued tombstone + account purge. Resolves with
     * `pending: true` when the account purge has to wait (offline, locked vault, older server).
     */
    forgetEntity: (request: ForgetEntityRequest) =>
      ipcRenderer.invoke(DATA_PLATFORM_IPC.entityForget, request) as Promise<
        DataPlatformResult<ForgetEntityResultDto>
      >
  },
  window: {
    minimize: () => ipcRenderer.send(WINDOW_CHANNELS.minimize),
    maximize: () => ipcRenderer.send(WINDOW_CHANNELS.maximize),
    close: () => ipcRenderer.send(WINDOW_CHANNELS.close),
    isMaximized: () => ipcRenderer.invoke(WINDOW_CHANNELS.isMaximized) as Promise<boolean>,
    onMaximized: (callback: (maximized: boolean) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, maximized: boolean): void => {
        callback(maximized)
      }
      ipcRenderer.on(WINDOW_CHANNELS.maximized, handler)
      return () => {
        ipcRenderer.off(WINDOW_CHANNELS.maximized, handler)
      }
    },
    /**
     * Theme sync for the custom title bar and the system window controls overlay
     * (Window Controls Overlay). Only affects the colors of the system-drawn buttons and the
     * title bar background, not button behavior.
     */
    setTitleBarOverlay: (options: { color?: string; symbolColor?: string; height?: number }) => {
      ipcRenderer.send(WINDOW_CHANNELS.titlebarOverlay, options)
    },
    /** Make the system window border/title bar follow the app theme (no dark DWM border left on top of a light-themed app) */
    setNativeTheme: (mode: 'light' | 'dark' | 'system') => {
      ipcRenderer.send(WINDOW_CHANNELS.nativeTheme, mode)
    },
    /** Set the window title (native title bar: content - RytenBench) */
    setTitle: (title: string) => ipcRenderer.send(WINDOW_CHANNELS.setTitle, title),
    /** Reload the current window (title bar "App → Reload") */
    reload: () => ipcRenderer.send(WINDOW_CHANNELS.reload),
    /** Quit the app (title bar "App → Quit"; normal quit cleanup, not hide-to-tray) */
    quit: () => ipcRenderer.send(APP_CHANNELS.quit),
    /** Edit commands (title bar "Edit" menu): delegated to the main process to invoke native webContents edit actions */
    edit: (command: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll') => {
      ipcRenderer.send(WINDOW_CHANNELS.editCommand, command)
    }
  },
  /**
   * Desktop pet window bridge.
   *
   * Only the pet renderer uses this in practice, but the main window may toggle the pet too. The
   * main process validates that drag/click-through messages originate from the pet window.
   */
  pet: {
    show: () => ipcRenderer.send(PET_IPC.show),
    hide: () => ipcRenderer.send(PET_IPC.hide),
    toggle: () => ipcRenderer.send(PET_IPC.toggle),
    isVisible: () => ipcRenderer.invoke(PET_IPC.isVisible) as Promise<boolean>,
    getState: () => ipcRenderer.invoke(PET_IPC.getState) as Promise<PetStateSnapshot>,
    startDrag: () => ipcRenderer.send(PET_IPC.dragStart),
    endDrag: () => ipcRenderer.send(PET_IPC.dragEnd),
    setIgnoreMouse: (ignore: boolean) => ipcRenderer.send(PET_IPC.setIgnoreMouse, ignore),
    /**
     * Publish the measured clickable area (window-local CSS px) so the main process can toggle
     * click-through from the real cursor position; null means "not measured, use the window".
     */
    setHitRegion: (region: PetHitRegion | null) =>
      ipcRenderer.send(PET_IPC.setHitRegion, region),
    moveToCorner: () => ipcRenderer.invoke(PET_IPC.moveToCorner) as Promise<void>,
    setScale: (scale: number) => ipcRenderer.invoke(PET_IPC.setScale, scale) as Promise<number>,
    setInteractions: (patch: Partial<PetInteractionPreferences>) =>
      ipcRenderer.invoke(PET_IPC.setInteractions, patch) as Promise<PetInteractionPreferences>,
    resetPosition: () => ipcRenderer.invoke(PET_IPC.resetPosition) as Promise<void>,
    listModels: () => ipcRenderer.invoke(PET_IPC.modelsList) as Promise<PetModelsSnapshot>,
    importModel: () =>
      ipcRenderer.invoke(PET_IPC.modelImport) as Promise<PetModelsSnapshot | null>,
    selectModel: (id: string | null) =>
      ipcRenderer.invoke(PET_IPC.modelSelect, id) as Promise<PetModelsSnapshot>,
    deleteModel: (id: string) =>
      ipcRenderer.invoke(PET_IPC.modelDelete, id) as Promise<PetModelsSnapshot>,
    loadModel: () =>
      ipcRenderer.invoke(PET_IPC.modelLoad) as Promise<PetModelLoadResult | null>,
    onScale: (callback: (scale: number) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, scale: number): void => callback(scale)
      ipcRenderer.on(PET_IPC.scaleChanged, handler)
      return () => ipcRenderer.off(PET_IPC.scaleChanged, handler)
    },
    onSignal: (callback: (signal: PetSignal) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, signal: PetSignal): void =>
        callback(signal)
      ipcRenderer.on(PET_IPC.signal, handler)
      return () => ipcRenderer.off(PET_IPC.signal, handler)
    },
    reportState: (state: PetRuntimeState) => ipcRenderer.send(PET_IPC.state, state),
    openMenu: () => ipcRenderer.send(PET_IPC.openMenu),
    openMainWindow: () => ipcRenderer.send(PET_IPC.openMainWindow),
    setAlwaysOnTop: (value: boolean) => ipcRenderer.send(PET_IPC.setAlwaysOnTop, value),
    onCommand: (callback: (command: PetCommand) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, command: PetCommand): void =>
        callback(command)
      ipcRenderer.on(PET_IPC.command, handler)
      return () => {
        ipcRenderer.off(PET_IPC.command, handler)
      }
    }
  },
  /** Current platform (the renderer uses it to decide whether to draw the custom title bar and whether to leave room for the macOS traffic lights) */
  platform: process.platform as NodeJS.Platform,
  /** Shell activity feed: running background work pushed by the main process. */
  activity: {
    getSnapshot: () => ipcRenderer.invoke(ACTIVITY_CHANNELS.snapshot) as Promise<ActivitySnapshot>,
    acknowledgeFailures: () => ipcRenderer.invoke(ACTIVITY_CHANNELS.acknowledge) as Promise<void>,
    onChanged: (listener: (snapshot: ActivitySnapshot) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: ActivitySnapshot): void =>
        listener(snapshot)
      ipcRenderer.on(ACTIVITY_CHANNELS.changed, handler)
      return () => {
        ipcRenderer.off(ACTIVITY_CHANNELS.changed, handler)
      }
    }
  },
  mermaid: {
    preview: (svg: string) => ipcRenderer.invoke(MERMAID_CHANNELS.preview, svg) as Promise<void>
  },
  weather: {
    getCurrent: (force?: boolean) =>
      ipcRenderer.invoke(WEATHER_CHANNELS.get, force) as Promise<WeatherData>,
    onUpdate: (callback: (data: WeatherData) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: WeatherData): void => callback(data)
      ipcRenderer.on(WEATHER_CHANNELS.update, handler)
      return () => {
        ipcRenderer.off(WEATHER_CHANNELS.update, handler)
      }
    }
  },
  /** Channel bridge for system-level features (AI assistant / notes): plain `harness:*` / `notes:*`, not through the plugin host */
  system: {
    /** Invoke a system feature channel; a mismatched prefix is rejected outright (third-party plugins cannot get this bridge) */
    invoke: (channel: string, ...args: unknown[]) => {
      if (typeof channel !== 'string' || !SYSTEM_CHANNEL_RE.test(channel)) {
        throw new Error(`Invalid system channel name: ${String(channel)}`)
      }
      return ipcRenderer.invoke(channel, ...args) as Promise<unknown>
    },
    /** Subscribe to a system feature event channel (returns an unsubscribe function) */
    on: (channel: string, callback: (data: unknown) => void) => {
      if (typeof channel !== 'string' || !SYSTEM_CHANNEL_RE.test(channel)) {
        throw new Error(`Invalid system channel name: ${String(channel)}`)
      }
      const handler = (_event: Electron.IpcRendererEvent, data: unknown): void => callback(data)
      ipcRenderer.on(channel, handler)
      return () => {
        ipcRenderer.off(channel, handler)
      }
    }
  },
  plugin: {
    list: () => ipcRenderer.invoke(IPC_PLUGINS_LIST) as Promise<PluginListEntry[]>,
    /**
     * Fetch the plugin list once **synchronously** (including enable state).
     *
     * The renderer host must decide synchronously during construction which built-in plugins to
     * load (the first frame needs routes/menus, and it must not load a user-disabled plugin first
     * and unload it afterwards — that would make the disabled plugin's Provider subscribe to
     * channels that do not exist). Only sync IPC can get the main process's authoritative enable
     * state at that moment; on failure fall back to an empty array so callers use defaults.
     */
    listSync: (): PluginListEntry[] => {
      try {
        const list = ipcRenderer.sendSync(IPC_PLUGINS_LIST_SYNC)
        return Array.isArray(list) ? (list as PluginListEntry[]) : []
      } catch {
        return []
      }
    },
    /**
     * Read-only diagnostics: host lifecycle hooks contributed by each plugin in the main process
     * (count + labels) and the number of workspace event subscriptions. Used to verify that
     * "after disabling a plugin the hooks no longer run" (see main/ipc/misc.ts).
     */
    lifecycleHooks: () =>
      ipcRenderer.invoke(APP_CHANNELS.lifecycleHooks) as Promise<{
        preload: string[]
        beforeQuit: string[]
        memoryDump: string[]
        workspaceListeners: number
      }>,
    /**
     * Read-only diagnostics: **where** each plugin's main module comes from.
     *
     * During the transitional coexistence period the same plugin may come from an on-disk package
     * (`userData/plugins/<id>/main.cjs`) or from the static registry (fallback when the packaging
     * script has not run in dev), and `plugins-list` cannot tell the source apart. Tooling uses
     * this to assert "the music handler is really served by the on-disk package".
     */
    loadedFrom: () =>
      ipcRenderer.invoke(IPC_PLUGINS_LOADED_FROM) as Promise<
        Record<string, { installed: boolean; source: 'package' | 'absent'; file?: string }>
      >,
    /**
     * Read-only diagnostics: row counts of several tables (used by tooling to verify "after
     * uninstalling and purging data, the plugin tables have 0 rows").
     * Table names are passed by the caller and validated against an identifier allowlist; core
     * contains no plugin table-name constants.
     */
    tableCounts: (tables: string[]) =>
      ipcRenderer.invoke(APP_CHANNELS.tableCounts, tables) as Promise<Record<string, number>>,
    setEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke(IPC_PLUGINS_SET_ENABLED, id, enabled) as Promise<PluginListEntry[]>,
    /**
     * Install a plugin from a **local path**: a `.zip` archive, a plugin package directory, or
     * the `plugin.json` inside that directory.
     *
     * Same validation and installation semantics as installing from the plugin hub: it is
     * enabled and loaded automatically after install. On failure it does not throw, returning
     * `{ ok: false, error }` (path does not exist, no plugin.json in the package, ...).
     */
    installLocal: (source: string) =>
      ipcRenderer.invoke(IPC_PLUGINS_INSTALL_LOCAL, source) as Promise<{
        ok: boolean
        canceled?: boolean
        id?: string
        name?: string
        version?: string
        upgraded?: boolean
        error?: string
      }>,
    /**
     * Show a system chooser to pick a local source and install it (the panel's **only** local
     * install entry). Returns `{ ok: true, canceled: true }` when the user cancels (cancel is
     * not an error).
     */
    installLocalFromDialog: () =>
      ipcRenderer.invoke(IPC_PLUGINS_PICK_LOCAL) as Promise<{
        ok: boolean
        canceled?: boolean
        id?: string
        name?: string
        version?: string
        upgraded?: boolean
        error?: string
      }>,
    /**
     * Uninstall a plugin (= remove the plugin code).
     *
     * `purgeData` only decides **whether data is purged too**: true = call the plugin's
     * `plugin.purge` to delete its table records and app-managed files; false = delete only the
     * plugin directory and leave the data in the database (still usable after reinstalling).
     */
    uninstall: (id: string, purgeData: boolean) =>
      ipcRenderer.invoke(IPC_PLUGINS_UNINSTALL, id, purgeData) as Promise<PluginListEntry[]>,
    /**
     * Report the host UI table's "key → export name" (once, very early during renderer startup).
     * The main process's `plugin://host/ui.js?m=<key>` bridge generates ESM named exports from
     * this list.
     */
    reportHostUi: (names: Record<string, string[]>) => {
      ipcRenderer.send(IPC_PLUGIN_HOST_UI_EXPORTS, names)
    },
    onStateChanged: (callback: () => void) => {
      const handler = (): void => callback()
      ipcRenderer.on(IPC_PLUGIN_STATE_CHANGED, handler)
      return () => {
        ipcRenderer.off(IPC_PLUGIN_STATE_CHANGED, handler)
      }
    },
    /** External plugin channel call: strict prefix format validation; unregistered channels throw in the main process */
    invoke: (channel: string, ...args: unknown[]) => {
      if (typeof channel !== 'string' || !PLUGIN_CHANNEL_RE.test(channel)) {
        throw new Error(`Invalid plugin channel name: ${String(channel)}`)
      }
      return ipcRenderer.invoke(channel, ...args) as Promise<unknown>
    },
    /**
     * Subscribe to a plugin event channel.
     *
     * Only the channel name format is strictly validated; **the allowlist is advisory and no
     * longer throws**. Reason (an incident observed on 2026-09-26): the allowlist is a cache of
     * channels loaded in the main process and can naturally lag behind the renderer (the window
     * after a plugin is disabled, a failed plugin module load in the main process, HMR reload
     * ordering in dev, ...). This used to throw directly, the exception escaped the plugin
     * Provider's useEffect → the ErrorBoundary took over → the whole UI turned into "RUNTIME
     * ERROR". The current semantics: subscribe as usual (the main process remains authoritative —
     * no one posts to that channel if the plugin is not loaded) and merely log a warning when the
     * channel is not in the allowlist at that moment.
     */
    on: (channel: string, callback: (data: unknown) => void) => {
      if (typeof channel !== 'string' || !PLUGIN_CHANNEL_RE.test(channel)) {
        throw new Error(`Invalid plugin channel name: ${String(channel)}`)
      }
      if (!enabledPluginChannels.has(channel)) {
        console.warn(
          `[plugin] Subscribed channel is not enabled (the main process is authoritative; no events until the plugin loads): ${channel}`
        )
      }
      const handler = (_event: Electron.IpcRendererEvent, data: unknown): void => callback(data)
      ipcRenderer.on(channel, handler)
      return () => {
        ipcRenderer.off(channel, handler)
      }
    }
  },
  /**
   * Plugin **message center** (in-app inbox): the shell reads the rows plugins pushed with
   * `ctx.notifications.push(...)`, marks them read and clears them. Plugins never use this
   * bridge — they call `ctx` in the main process (permission- and ownership-checked there).
   */
  pluginInbox: {
    list: () => ipcRenderer.invoke(PLUGIN_INBOX_IPC.list) as Promise<PluginInboxMessage[]>,
    markRead: (ids?: string[]) =>
      ipcRenderer.invoke(PLUGIN_INBOX_IPC.markRead, ids) as Promise<PluginInboxMessage[]>,
    clear: (pluginId?: string) =>
      ipcRenderer.invoke(PLUGIN_INBOX_IPC.clear, pluginId) as Promise<PluginInboxMessage[]>,
    onChanged: (callback: (messages: PluginInboxMessage[]) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, messages: PluginInboxMessage[]): void =>
        callback(messages)
      ipcRenderer.on(PLUGIN_INBOX_IPC.changed, handler)
      return () => {
        ipcRenderer.off(PLUGIN_INBOX_IPC.changed, handler)
      }
    }
  }
}

/**
 * Final bridge object: the core capabilities above plus whatever the edition seam contributes
 * (connected: the `window.api.lattice` block; pristine: nothing, so the member does not exist).
 */
const api = { ...baseApi, ...createCloudPreloadApi() }

// Expose the specific APIs to the renderer process
const loadingAPI = {
  /** App version (can be shown on the startup page) */
  getAppVersion: () => ipcRenderer.invoke(APP_CHANNELS.version) as Promise<string>,

  /** Initialization progress snapshot: fetched once when the startup page mounts (initialization may already be in progress or done) */
  getInitState: () =>
    ipcRenderer.invoke(STARTUP_CHANNELS.state) as Promise<{
      complete: boolean
      error: string | null
      vaultUnlockRequired: boolean
      currentTask: string
      progress: number
      taskIndex: number
      totalTasks: number
    }>,

  /** Initialization progress (returns an unsubscribe function) */
  onInitProgress: (
    callback: (data: {
      currentTask: string
      progress: number
      taskIndex: number
      totalTasks: number
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => {
      callback(data)
    }
    ipcRenderer.on(STARTUP_CHANNELS.progress, handler)
    return () => ipcRenderer.off(STARTUP_CHANNELS.progress, handler)
  },

  /** Initialization complete (returns an unsubscribe function) */
  onInitComplete: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on(STARTUP_CHANNELS.complete, handler)
    return () => ipcRenderer.off(STARTUP_CHANNELS.complete, handler)
  },

  /** Initialization failed (returns an unsubscribe function) */
  onInitError: (callback: (errorMessage: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, message: string): void => callback(message)
    ipcRenderer.on(STARTUP_CHANNELS.error, handler)
    return () => ipcRenderer.off(STARTUP_CHANNELS.error, handler)
  },

  /**
   * The startup flow is parked at the vault gate: the local profile is sealed and must be unlocked
   * before the database may be opened. The splash page renders the unlock form when this fires.
   */
  onVaultUnlockRequired: (callback: () => void) => {
    const handler = (): void => callback()
    ipcRenderer.on(STARTUP_CHANNELS.vaultUnlockRequired, handler)
    return () => ipcRenderer.off(STARTUP_CHANNELS.vaultUnlockRequired, handler)
  }
}
// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
    contextBridge.exposeInMainWorld('loading', loadingAPI)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
  // @ts-ignore (define in dts)
  window.loading = loadingAPI
}
