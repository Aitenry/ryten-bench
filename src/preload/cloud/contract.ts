/**
 * Preload cloud seam contract.
 *
 * `electron.vite.config.ts` aliases `@cloud-preload` to exactly one implementation:
 *
 * - `connected.ts` — exposes `window.api.lattice` (the historical behaviour);
 * - `pristine.ts` — returns `null`, so the bridge object has no `lattice` member at all.
 *
 * Both modules are checked against this interface; the DTO types come from the main-process
 * contract module and are erased at build time, so the pristine preload bundle does not contain it.
 */
import type {
  HubDetail,
  HubListResult,
  LatticeAutoInstallSettingResult,
  LatticeDownloadAssetKind,
  LatticeDownloadAssetResult,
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
  LatticeResolveConflictResult,
  LatticeMergeDataResult,
  LatticeSetBaseUrlResult,
  LatticeSetPluginRootResult,
  LatticeSourcePathResult,
  LatticeStatus,
  LatticeSyncConflict,
  LatticeSyncDetails,
  LatticeSyncInput,
  LatticeSyncResult,
  LatticeUploadProgress,
  LatticeUploadResult
} from '../../main/lattice/types'

/** `window.api.lattice`: plugin-center / account / cloud-sync bridge (connected edition only). */
export interface LatticePreloadApi {
  status(): Promise<LatticeStatus>
  login(input: LatticeLoginInput): Promise<LatticeLoginResult>
  logout(): Promise<{ ok: boolean }>
  me(): Promise<LatticeMeResult>
  setBaseUrl(url: string): Promise<LatticeSetBaseUrlResult>
  list(query?: LatticeListQuery): Promise<HubListResult>
  detail(pluginId: string): Promise<HubDetail | null>
  publishInstalled(pluginId: string): Promise<LatticeUploadResult>
  pickAndUpload(): Promise<LatticeUploadResult>
  pickAndUploadZip(): Promise<LatticeUploadResult>
  pickAndUploadWithSource(): Promise<LatticeUploadResult>
  uploadSource(source: string, sourcePath?: string): Promise<LatticeUploadResult>
  install(pluginId: string, version?: string): Promise<LatticeInstallResult>
  listInstalls(): Promise<{ items: LatticeInstallSummary[] }>
  sourcePath(pluginId: string): Promise<LatticeSourcePathResult>
  localSource(pluginId: string): Promise<LatticeLocalSourcePathResult>
  openSource(pluginId: string): Promise<LatticeOpenSourceResult>
  republish(input: LatticeRepublishInput): Promise<LatticeRepublishResult>
  downloadAsset(
    pluginId: string,
    version: string,
    kind: LatticeDownloadAssetKind
  ): Promise<LatticeDownloadAssetResult>
  importLocalDir(dir?: string): Promise<LatticeImportLocalDirResult>
  setPluginRoot(dir: string): Promise<LatticeSetPluginRootResult>
  sync(input?: LatticeSyncInput): Promise<LatticeSyncResult>
  syncDetails(): Promise<LatticeSyncDetails>
  setAutoInstallMissing(enabled: boolean): Promise<LatticeAutoInstallSettingResult>
  syncConflicts(): Promise<LatticeSyncConflict[]>
  resolveConflict(
    pluginId: string,
    strategy: 'local' | 'cloud' | 'merge'
  ): Promise<LatticeResolveConflictResult>
  mergeData(): Promise<LatticeMergeDataResult>
  onStateChanged(callback: (status: LatticeStatus) => void): () => void
  onUploadProgress(callback: (progress: LatticeUploadProgress) => void): () => void
  onSyncState(callback: (result: LatticeSyncResult) => void): () => void
}

/** Everything the preload cloud seam exposes to the renderer (absent in a pristine build). */
export interface CloudPreloadApi {
  readonly lattice: LatticePreloadApi
}

/**
 * The seam's contribution to `window.api`: connected returns the cloud bridge, pristine returns an
 * empty object (so the bridge member does not exist at all).
 */
export type CloudPreloadContribution = Partial<CloudPreloadApi>
