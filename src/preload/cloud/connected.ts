/**
 * Connected edition of the preload cloud seam: exposes `window.api.lattice`.
 *
 * The IPC channel names come from `src/main/lattice/types.ts`; a pristine build aliases
 * `@cloud-preload` to `pristine.ts` and never bundles this file, so neither the channel constants
 * nor the DTO imports reach it.
 */
import { ipcRenderer } from 'electron'
import { LATTICE_IPC } from '../../main/lattice/types'
import type {
  HubDetail,
  HubListResult,
  LatticeImportLocalDirResult,
  LatticeInstallResult,
  LatticeInstallSummary,
  LatticeListQuery,
  LatticeLocalSourcePathResult,
  LatticeLoginInput,
  LatticeLoginResult,
  LatticeMeResult,
  LatticeOpenSourceResult,
  LatticeRepublishInput,
  LatticeRepublishResult,
  LatticeSetBaseUrlResult,
  LatticeSetPluginRootResult,
  LatticeSourcePathResult,
  LatticeStatus,
  LatticeSyncConflict,
  LatticeSyncDetails,
  LatticeSyncInput,
  LatticeSyncResult,
  LatticeUploadProgress,
  LatticeUploadResult,
  LatticeAutoInstallSettingResult,
  LatticeDownloadAssetKind,
  LatticeDownloadAssetResult,
  LatticeResolveConflictResult,
  LatticeMergeDataResult
} from '../../main/lattice/types'
import type { CloudPreloadContribution, LatticePreloadApi } from './contract'

/**
 * Lattice plugin hub bridge (core channels: login / catalog / upload / download install / data
 * sync).
 *
 * Unlike the plugin bridge, these channels bypass the plugin allowlist: they are app shell
 * capabilities registered permanently by the connected main process. Event subscriptions all
 * return an unsubscribe function.
 */
const lattice: LatticePreloadApi = {
  status: () => ipcRenderer.invoke(LATTICE_IPC.status) as Promise<LatticeStatus>,
  login: (input: LatticeLoginInput) =>
    ipcRenderer.invoke(LATTICE_IPC.login, input) as Promise<LatticeLoginResult>,
  logout: () => ipcRenderer.invoke(LATTICE_IPC.logout) as Promise<{ ok: boolean }>,
  me: () => ipcRenderer.invoke(LATTICE_IPC.me) as Promise<LatticeMeResult>,
  setBaseUrl: (url: string) =>
    ipcRenderer.invoke(LATTICE_IPC.setBaseUrl, url) as Promise<LatticeSetBaseUrlResult>,
  /** Plugin catalog (pagination/search/category) */
  list: (query?: LatticeListQuery) =>
    ipcRenderer.invoke(LATTICE_IPC.hubList, query ?? {}) as Promise<HubListResult>,
  /** Plugin details (including readme / version list / my install record) */
  detail: (pluginId: string) =>
    ipcRenderer.invoke(LATTICE_IPC.hubDetail, pluginId) as Promise<HubDetail | null>,
  /** Publish a locally installed plugin directly (install package + source, no chooser dialog) */
  publishInstalled: (pluginId: string) =>
    ipcRenderer.invoke(LATTICE_IPC.hubPublishInstalled, pluginId) as Promise<LatticeUploadResult>,
  /** Show a system directory chooser and publish (cancel returns `{ok:true,canceled:true}`) */
  pickAndUpload: () =>
    ipcRenderer.invoke(LATTICE_IPC.hubPickUpload) as Promise<LatticeUploadResult>,
  /** Pick a .zip install package to publish (supplementary to directory upload) */
  pickAndUploadZip: () =>
    ipcRenderer.invoke(LATTICE_IPC.hubPickUploadZip) as Promise<LatticeUploadResult>,
  /** Pick "install package directory + source directory" to publish: the package and the source are two different zips */
  pickAndUploadWithSource: () =>
    ipcRenderer.invoke(LATTICE_IPC.hubPickUploadWithSource) as Promise<LatticeUploadResult>,
  /** Publish by explicit path: `source` is the install package directory/zip; `sourcePath` is optional and uploads the source separately when given */
  uploadSource: (source: string, sourcePath?: string) =>
    ipcRenderer.invoke(LATTICE_IPC.hubUpload, {
      source,
      ...(sourcePath ? { sourcePath } : {})
    }) as Promise<LatticeUploadResult>,
  /** Download and install (or upgrade) a plugin; on failure returns `{ok:false,error}` without throwing */
  install: (pluginId: string, version?: string) =>
    ipcRenderer.invoke(LATTICE_IPC.hubInstall, pluginId, version) as Promise<LatticeInstallResult>,
  /** View of locally installed plugins (local only, no network) */
  listInstalls: () =>
    ipcRenderer.invoke(LATTICE_IPC.hubInstalls) as Promise<{
      items: LatticeInstallSummary[]
    }>,
  /**
   * Current source directory (v2): where source downloaded automatically during install is
   * extracted.
   * `managed='pluginsPath'` = the user-configured plugin storage path (= workshop draft
   * directory, where plugin mode can start a conversation);
   * `managed='userData'` = fallback to the app data directory; `path=null` = this machine has
   * no source for that plugin.
   */
  sourcePath: (pluginId: string) =>
    ipcRenderer.invoke(LATTICE_IPC.sourcePath, pluginId) as Promise<LatticeSourcePathResult>,
  /** Local installed plugin package directory (`userData/plugins/<id>`, used for publishing after local install) */
  localSource: (pluginId: string) =>
    ipcRenderer.invoke(
      LATTICE_IPC.localSourcePath,
      pluginId
    ) as Promise<LatticeLocalSourcePathResult>,
  /**
   * "Modify in conversation": create/reuse a plugin workspace for the source directory and
   * start a plugin session.
   * On success returns `{ok:true,workspaceId,topicId}`; when that is not possible it falls back
   * to the file manager and returns `{ok:true,opened:'folder'}` (it will not pretend a
   * conversation was opened).
   */
  openSource: (pluginId: string) =>
    ipcRenderer.invoke(LATTICE_IPC.openSource, pluginId) as Promise<LatticeOpenSourceResult>,
  /** "Publish a new version": upload the whole source directory zip as both package and source; on failure returns `{ok:false,error}` */
  republish: (input: LatticeRepublishInput) =>
    ipcRenderer.invoke(LATTICE_IPC.republish, input) as Promise<LatticeRepublishResult>,
  /** Download the install package / source package locally (the main process shows a save dialog + sha256 check; user cancel is not a failure) */
  downloadAsset: (pluginId: string, version: string, kind: LatticeDownloadAssetKind) =>
    ipcRenderer.invoke(
      LATTICE_IPC.downloadAsset,
      pluginId,
      version,
      kind
    ) as Promise<LatticeDownloadAssetResult>,
  /**
   * "Import from local": show a directory chooser and publish every plugin under the chosen
   * directory that has a plugin.json (both package and source are whole-directory zips).
   */
  importLocalDir: (dir?: string) =>
    ipcRenderer.invoke(LATTICE_IPC.importLocalDir, dir) as Promise<LatticeImportLocalDirResult>,
  /**
   * Explicitly set the "plugin storage path" and apply it immediately (so that imported local
   * plugin sources show up in "Plugin" mode). Only accepts a non-empty path; use the settings
   * page to clear the path.
   */
  setPluginRoot: (dir: string) =>
    ipcRenderer.invoke(LATTICE_IPC.setPluginRoot, dir) as Promise<LatticeSetPluginRootResult>,
  /** Manual sync: `{direction, installMissing?}` or a bare string (installMissing follows the setting when omitted, on by default) */
  sync: (input?: LatticeSyncInput) =>
    ipcRenderer.invoke(
      LATTICE_IPC.sync,
      input ?? { direction: 'both' }
    ) as Promise<LatticeSyncResult>,
  /** Sync details: auto-install success/failure details of the latest sync and orphaned records (failure reasons can be inspected) */
  syncDetails: () => ipcRenderer.invoke(LATTICE_IPC.syncDetails) as Promise<LatticeSyncDetails>,
  /** "Auto-install missing plugins" toggle (persisted; on by default) */
  setAutoInstallMissing: (enabled: boolean) =>
    ipcRenderer.invoke(
      LATTICE_IPC.setAutoInstallMissing,
      enabled
    ) as Promise<LatticeAutoInstallSettingResult>,
  /** Unresolved plugin data conflicts (including the cloud data snapshot pulled for them) */
  syncConflicts: () =>
    ipcRenderer.invoke(LATTICE_IPC.syncConflicts) as Promise<LatticeSyncConflict[]>,
  /** Resolve a conflict explicitly: local=overwrite cloud with this machine; cloud=overwrite this machine with cloud; merge=merge both sides (when the plugin supports it) */
  resolveConflict: (pluginId: string, strategy: 'local' | 'cloud' | 'merge') =>
    ipcRenderer.invoke(
      LATTICE_IPC.resolveConflict,
      pluginId,
      strategy
    ) as Promise<LatticeResolveConflictResult>,
  /** Merge cloud data: merge the cloud snapshots of installed plugins (those supporting merge) into this machine and push back to the cloud */
  mergeData: () => ipcRenderer.invoke(LATTICE_IPC.mergeData) as Promise<LatticeMergeDataResult>,
  /** Push when login state / base URL / sync summary changes */
  onStateChanged: (callback: (status: LatticeStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: LatticeStatus): void =>
      callback(status)
    ipcRenderer.on(LATTICE_IPC.stateChanged, handler)
    return () => {
      ipcRenderer.off(LATTICE_IPC.stateChanged, handler)
    }
  },
  /** Upload stage progress (zip / meta / upload) */
  onUploadProgress: (callback: (progress: LatticeUploadProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: LatticeUploadProgress): void =>
      callback(progress)
    ipcRenderer.on(LATTICE_IPC.uploadProgress, handler)
    return () => {
      ipcRenderer.off(LATTICE_IPC.uploadProgress, handler)
    }
  },
  /** Sync result push (sent for both manual sync and background debounced sync) */
  onSyncState: (callback: (result: LatticeSyncResult) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, result: LatticeSyncResult): void =>
      callback(result)
    ipcRenderer.on(LATTICE_IPC.syncState, handler)
    return () => {
      ipcRenderer.off(LATTICE_IPC.syncState, handler)
    }
  }
}

/** Builds the connected contribution: the `window.api.lattice` block. */
export function createCloudPreloadApi(): CloudPreloadContribution {
  return { lattice }
}
