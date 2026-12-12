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
} from '../../main/lattice/types'

/**
 * Re-exported so the connected implementation imports its DTOs from this one contract module
 * instead of repeating the 21-type list (which had already drifted once).
 */
export type {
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
  republish(input: LatticeRepublishInput): Promise<LatticeRepublishResult>
  importLocalDir(dir?: string): Promise<LatticeImportLocalDirResult>
  setPluginRoot(dir: string): Promise<LatticeSetPluginRootResult>
  sync(input?: LatticeSyncInput): Promise<LatticeSyncResult>
  syncDetails(): Promise<LatticeSyncDetails>
  setAutoInstallMissing(enabled: boolean): Promise<LatticeAutoInstallSettingResult>
  // No conflict/merge surface: plugin data convergence belongs to the data platform dataset.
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
