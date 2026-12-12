/**
 * Account-client (Lattice) IPC channel names shared by the main process and the preload bridge.
 *
 * The names live in `shared` because both processes must agree on them; the DTOs stay in
 * `src/main/lattice/types.ts` (type-only imports, erased at build time). Moving the channel table
 * out of the main-process module lets the preload seam import it without a runtime dependency on
 * the account client.
 */
export const LATTICE_IPC = {
  status: 'lattice:status',
  login: 'lattice:login',
  logout: 'lattice:logout',
  me: 'lattice:me',
  setBaseUrl: 'lattice:set-base-url',
  hubList: 'lattice:hub-list',
  hubDetail: 'lattice:hub-detail',
  hubPickUpload: 'lattice:hub-pick-upload',
  /** Publish a locally installed plugin directly (install package + source, no directory picker) */
  hubPublishInstalled: 'lattice:hub-publish-installed',
  hubUpload: 'lattice:hub-upload',
  hubPickUploadZip: 'lattice:hub-pick-upload-zip',
  /** Pick two directories — "install package directory + source directory" — then publish */
  hubPickUploadWithSource: 'lattice:hub-pick-upload-with-source',
  hubInstall: 'lattice:hub-install',
  hubInstalls: 'lattice:hub-installs',
  /** Republish a new version (install package + source uploaded as one package) */
  republish: 'lattice:republish',
  /** Show a directory picker and batch-publish local plugin source directories to the platform */
  importLocalDir: 'lattice:import-local-dir',
  setPluginRoot: 'lattice:set-plugin-root',
  /** Install-record sync (version/enabled/auto-restore); plugin data syncs through the data platform */
  sync: 'lattice:sync',
  /** Sync details: auto-restore/orphaned record details of the most recent sync */
  syncDetails: 'lattice:sync-details',
  /** Auto-restore missing plugins switch (persisted setting; on by default) */
  setAutoInstallMissing: 'lattice:set-auto-install-missing',
  stateChanged: 'lattice:state-changed',
  uploadProgress: 'lattice:upload-progress',
  syncState: 'lattice:sync-state'
} as const
