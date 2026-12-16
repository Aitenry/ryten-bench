import type { zhCNData } from '../zh-CN/data'

/**
 * System data settings copy (English).
 *
 * Typed as `typeof zhCNData`: missing or extra keys and placeholder drift against the Chinese
 * source are compile errors (see also the i18n contract tests).
 */
export const enUSData: typeof zhCNData = {
  sections: {
    overview: {
      label: 'Overview',
      description: 'Vault, backup and sync status at a glance.'
    },
    backups: {
      label: 'Backups',
      description: 'Encrypted local snapshots: inspect their contents and size, or restore them.'
    },
    sync: {
      label: 'Sync',
      description: 'Each dataset has its own switch; a dataset that is turned off is not synced.'
    },
    vault: {
      label: 'Vault',
      description:
        'Review the state and manage local encryption, fingerprint and the lock screen gate.'
    }
  },
  common: {
    refresh: 'Refresh',
    retry: 'Retry',
    cancel: 'Cancel',
    delete: 'Delete',
    errorCode: 'Error code',
    copyFailed: 'Copy failed; select the text and copy it manually'
  },
  datasets: {
    notesDocuments: 'Note documents',
    notesImages: 'Note images',
    notesLibraries: 'Libraries and folders',
    notesLibraryEntries: 'Library placements',
    notesTodos: 'Todo items',
    notesTodoDependencies: 'Todo dependencies',
    assistantTopics: 'Conversation topics',
    assistantMessages: 'Conversation messages',
    assistantUsage: 'Usage records',
    assistantSchedules: 'Scheduled tasks',
    assistantScheduleRuns: 'Schedule run records',
    settingsApp: 'App settings',
    pluginsState: 'Plugin state'
  },
  merge: {
    lwwHlc: 'Latest write wins (HLC)',
    appendOnly: 'Append only',
    setUnion: 'Set union',
    serverAuthoritative: 'Server authoritative'
  },
  errors: {
    invalidArgument: 'The request arguments are invalid.',
    vaultLocked: 'The vault is locked; unlock it in Settings → System data → Vault first.',
    vaultUninitialized: 'This device has no data key yet; initialize a vault or sign in.',
    keyMismatch:
      'This device\u2019s data key differs from the key stored on the account. Sync is paused so the data cannot become undecryptable on your other devices.',
    vaultAlreadyInitialized: 'The vault already exists; it cannot be initialized twice.',
    invalidFactor: 'The passphrase or recovery code is not correct. Try again.',
    vaultMissingSlot: 'The vault has no such unlock method; choose another one.',
    vaultInvalid: 'The vault file is invalid or has an unsupported version.',
    backupNotFound: 'That backup could not be found.',
    backupInvalid: 'The backup manifest or its chunks are damaged and cannot be read.',
    backupPinned: 'This backup is pinned; unpin it before deleting it.',
    unsafePath: 'The operation was rejected because the path is unsafe.',
    ioError: 'A file operation failed; check disk space and permissions and try again.',
    internal: 'An internal data platform error occurred. Try again later.',
    unsupportedDataset:
      'This build does not support that dataset, so the operation cannot complete.',
    entityNotFound: 'The entity to remove could not be found; it may already have been deleted.',
    notFound: 'The account has no vault key escrow record, so there is nothing to restore.',
    unsupported:
      'This build has no account connection, so restoring from the account is unavailable.',
    unauthorized: 'The account session expired; sign in again and retry.',
    network: 'The account server could not be reached; check your connection and try again.'
  },
  overview: {
    vaultTitle: 'Vault',
    vaultState: 'State',
    vaultVersion: 'Format version',
    vaultSlots: 'Enrolled unlock methods',
    vaultSlotsNone: 'None',
    vaultActionLocked: 'Unlock',
    vaultActionUninitialized: 'Initialize',
    backupsTitle: 'Backups',
    backupCount: 'Backup count',
    invalidBackupCount: 'Unreadable backups',
    lastBackup: 'Latest backup',
    lastBackupNone: 'No backups yet',
    storedBytes: 'Backup storage',
    chunkStorage: 'Chunk storage',
    chunkStorageValue: '{{size}} ({{count}} chunks)',
    manifestStorage: 'Manifest storage',
    usageHint:
      'Measured from the files on disk: every shared chunk is counted once, plus each backup manifest.',
    backupLockedHint: 'The backup catalog cannot be read while the vault is locked.',
    maintenanceTitle: 'Backup maintenance',
    maintenanceStatus: 'Status',
    maintenanceRunning: 'Running',
    maintenanceScheduled: 'Scheduled',
    maintenanceStopped: 'Not running',
    maintenanceLastRun: 'Last maintenance',
    maintenanceNextRun: 'Next maintenance',
    maintenanceNever: 'Not yet',
    maintenanceNotScheduled: 'Not scheduled',
    maintenanceLastResult: 'Last result',
    maintenanceResultValue: 'Verified {{verified}} · deleted {{deleted}} · freed {{size}}',
    maintenanceLastError: 'Last maintenance error',
    maintenanceHint:
      'Starts automatically when the vault unlocks: it verifies the newest backups, applies the retention policy and reclaims unreferenced chunks, then runs once a day.',
    maintenanceLockedHint: 'Maintenance stops while the vault is locked and resumes after unlock.',
    syncTitle: 'Sync',
    syncCursor: 'Sync cursor',
    syncDeviceSeq: 'Device sequence',
    pending: 'Pending',
    inflight: 'In flight',
    acked: 'Acknowledged',
    stalled: 'Stalled',
    syncStalledHint:
      '{{count}} changes reached the retry cap and are no longer sent automatically.',
    syncHint: 'These counters stay at 0 until the sync engine is wired.'
  },
  backups: {
    refresh: 'Refresh',
    create: 'Create backup',
    creating: 'Creating a backup, please wait…',
    created: 'Backup created: {{time}}',
    loadFailed: 'Failed to read the backup catalog.',
    lockedHint: 'The backup catalog cannot be read while the vault is locked.',
    lockedAction: 'Unlock',
    empty: 'No backups yet',
    emptyHint: 'Create the first backup to save a snapshot of the current data on this machine.',
    entryDatasets: '{{count}} datasets',
    entryEntities: '{{count}} entities',
    entryStored: 'Stored {{size}}',
    entryUncompressed: 'Uncompressed {{size}}',
    pinned: 'Pinned',
    registeredToAccount: 'Registered to account',
    localOnly: 'This device only',
    registeredSummary: '{{count}} backups registered to the account',
    pin: 'Pin',
    unpin: 'Unpin',
    pinConfirmTitle: 'Pin this backup?',
    pinConfirmBody:
      'A pinned backup is never removed by automatic retention; you can unpin it at any time.',
    unpinConfirmTitle: 'Unpin this backup?',
    unpinConfirmBody: 'Once unpinned, a later automatic cleanup may delete it.',
    pinSucceeded: 'Backup pinned',
    unpinSucceeded: 'Backup unpinned',
    deleteConfirmTitle: 'Delete this backup?',
    deleteConfirmBody:
      'The backup and its manifest are deleted permanently and cannot be recovered; restored data is unaffected.',
    deleteSucceeded: 'Backup deleted',
    view: 'View contents',
    runMaintenance: 'Run maintenance now',
    maintenanceRunning: 'Running maintenance…',
    maintenanceRunningHint:
      'Verifying the newest backups, applying the retention policy and reclaiming unreferenced chunks. Please wait…',
    maintenanceCompleted:
      'Maintenance complete: verified {{verified}}, deleted {{deleted}}, freed {{size}}',
    maintenanceFailed: 'Maintenance run failed',
    invalidTitle: 'Unreadable backup',
    invalidBody: 'The directory "{{id}}" exists, but its encrypted manifest cannot be read.'
  },
  backupDetail: {
    back: 'Back to backups',
    detailTitle: 'Backup details',
    detailDescription:
      'Datasets and storage used by this backup; restoring writes it back locally.',
    notFound: 'Backup not found',
    notFoundHint: 'It may have been deleted; go back to the list to see the available backups.',
    createdAt: 'Created at',
    cursor: 'Sync cursor',
    pinned: 'Pinned',
    notPinned: 'Not pinned',
    pin: 'Pin',
    unpin: 'Unpin',
    totals: 'Totals',
    totalEntities: 'Total entities',
    totalStored: 'Storage used',
    totalUncompressed: 'Uncompressed data',
    reclaimableBytes: 'Reclaimable storage',
    reclaimableHint:
      'Bytes a delete followed by cleanup would actually free; chunks shared with another backup are not counted.',
    datasetBreakdown: 'Dataset breakdown',
    columnDataset: 'Dataset',
    columnEntities: 'Entities',
    columnChunks: 'Chunks',
    columnStored: 'Stored',
    columnUncompressed: 'Uncompressed',
    unknownDataset: 'Unknown dataset ({{id}})',
    restore: 'Restore',
    restoring: 'Restoring…',
    restoreHint:
      'Restore is upsert-only for now: it never deletes local data and never overwrites anything the backup does not contain.',
    restoreConfirmTitle: 'Restore this backup?',
    restoreConfirmBody:
      'The verified contents are written back to this machine. Restore is upsert-only for now: existing local data that is absent from the backup is not deleted. Do not close the app while restoring.',
    restoreConfirmOk: 'Start restore',
    restored: 'Restore complete: {{entities}} entities, {{size}} uncompressed data',
    pinSucceeded: 'Backup pinned',
    unpinSucceeded: 'Backup unpinned',
    deleteConfirmTitle: 'Delete this backup?',
    deleteConfirmBody:
      'The backup and its manifest are deleted permanently and cannot be recovered; restored data is unaffected.',
    deleteSucceeded: 'Backup deleted',
    invalidTitle: 'Unreadable backup',
    invalidBody:
      'The encrypted manifest of this backup cannot be read, so it cannot be inspected or restored.'
  },
  sync: {
    refresh: 'Refresh',
    loadFailed: 'Failed to read the sync status.',
    statusTitle: 'Sync status',
    statusDescription: 'A snapshot of the local change queue and the acknowledged cursor.',
    cursor: 'Cursor',
    deviceSeq: 'Device sequence',
    dataApiTitle: 'Data API',
    dataApiSupported: 'Supported (v{{version}})',
    dataApiUnsupported: 'Not supported',
    /* Sync loop paused for a temporary reason: localized explanation per known cause (GUI-C-01) */
    dataApiPaused: 'Paused',
    dataApiPausedSignedOut: 'Sync is paused: sign in and it resumes automatically.',
    dataApiPausedDatabaseReplacing:
      'Sync is paused: the local database is being replaced; it resumes automatically.',
    dataApiPausedAccountChanged:
      'Sync is paused: the account changed and is reconnecting; it resumes automatically.',
    dataApiPausedAccountSwitching:
      'Sync is paused: the account data space is switching; it resumes automatically.',
    dataApiPausedKeyConflict:
      "Sync is paused: this device's data key does not match the account key. Resolve the conflict under Vault to resume.",
    dataApiPausedUnknown: 'Sync is paused for now; it retries automatically.',
    schedulerLastRun: 'Last sync',
    schedulerNextRun: 'Next sync',
    schedulerNever: 'Not yet',
    outboxMaintenance: 'Outbox maintenance',
    outboxMaintenanceSummary: '{{time}} · {{compacted}} compacted · {{pruned}} pruned',
    pausedVaultLocked: 'Sync is paused: unlock the vault to resume.',
    pausedVaultUninitialized:
      'Sync is paused: this device has no data key yet. Sign in and restore the account key under Vault, or initialize a vault.',
    lastSyncError: 'Last sync error',
    pending: 'Pending',
    inflight: 'In flight',
    acked: 'Acknowledged',
    stalled: 'Stalled',
    stalledHint: '{{count}} changes reached the retry cap and are no longer sent automatically.',
    tooLargeHint:
      '{{count}} changes are too large to sync: their payload cannot fit the account server limit even after wire compression.',
    syncHint: 'These counters stay at 0 until the sync engine is wired.',
    datasetStatusTitle: 'Per-dataset counts',
    datasetStatusEmpty: 'No pending or acknowledged changes yet.',
    columnDataset: 'Dataset',
    scopeTitle: 'Sync scope',
    scopeDescription:
      'Each dataset has its own switch. Turning a dataset off stops both upload and download for it; local data stays on this machine.',
    scopeOffHint: '{{count}} datasets are turned off and will not be synced.',
    scopeAllOn: 'Every dataset is being synced.',
    save: 'Save scope',
    saving: 'Saving…',
    saved: 'Sync scope saved',
    unsaved: 'Unsaved changes',
    revert: 'Discard changes',
    toggleAria: 'Toggle syncing for "{{name}}"',
    datasetDescription: '{{id}} · {{merge}}',
    entitiesTitle: 'Synced items',
    entitiesDescription:
      'Remove individual items: the deletion applies to this machine and the account and cannot be undone.',
    entitiesEmpty: 'No items to remove.',
    entitiesCount: '{{count}} items',
    entitiesRemove: 'Remove',
    entitiesRemoveAria: 'Remove "{{name}}" from sync',
    entityUntitled: '(untitled)',
    entityUpdatedAt: 'Updated {{time}}',
    removeConfirmTitle: 'Remove this item from sync?',
    removeConfirmBody:
      '"{{title}}" will be deleted on this machine, queued for deletion and purged from the account; other devices delete it on their next sync. This cannot be undone.',
    removeConfirmOk: 'Remove',
    entityRemoved: 'Removed from sync',
    entityRemovedPending:
      'Deleted on this machine; the account purge continues once online and unlocked.'
  },
  vault: {
    refresh: 'Refresh',
    eyebrow: 'Local data encryption',
    heroUninitialized:
      'There is no data key yet. Backups and sync provision one automatically, or set a passphrase lock now.',
    heroDeviceProtected:
      'The data key is protected by the OS keystore: backups and sync work without a passphrase. Upgrade to a passphrase lock only if you want the lock screen.',
    heroLocked:
      'The vault is locked: unlock it with a fingerprint, passphrase or recovery code from the lock screen or the panel below.',
    heroUnlocked:
      'The vault is unlocked: local data is decrypted, and fingerprint and recovery settings live here.',
    heroUnavailable: 'The vault state could not be read. Refresh and try again.',
    lockNow: 'Lock now',
    setPassphrase: 'Set passphrase',
    upgradeToPassphrase: 'Upgrade to passphrase lock',
    deviceProtectedTitle: 'OS keystore protection',
    deviceProtectedDescription:
      'The data key is held in the operating system keystore (Windows DPAPI / macOS Keychain / Linux libsecret) and unlocks at startup. A passphrase lock is optional; enabling the lock screen removes the keystore copy on this device.',
    keyConflictTitle: 'Data key differs from the account',
    keyConflictDescription:
      'The data key stored on this device differs from the key escrowed on the account, so data synced by your other devices cannot be decrypted here. Sync is paused to prevent corruption. Confirm on a device that holds the complete data before resolving it; this version never overwrites either key automatically.',
    locking: 'Locking…',
    lockNowUnavailable: 'The lock screen is off: enable it in the lock screen settings below.',
    mergedGateTitle: 'One unlock surface',
    mergedGateDescription:
      'Unlocking is no longer duplicated here: the lock screen (the startup splash at launch) presents every available vault factor (fingerprint, passphrase or recovery code) and opens local data on success.',
    gateTitle: 'Unlock the vault',
    gateDescription:
      'Unlock with a fingerprint, passphrase or recovery code below; this page then shows the management options.',
    state: 'State',
    stateUninitialized: 'Not initialized',
    stateLocked: 'Locked',
    stateUnlocked: 'Unlocked',
    version: 'Format version',
    slots: 'Enrolled unlock methods',
    slotsNone: 'None',
    slotPassphrase: 'Passphrase',
    slotRecoveryCode: 'Recovery code',
    slotWebauthnPrf: 'Fingerprint (PRF)',
    initializeTitle: 'Initialize the vault',
    initializeDescription:
      'The vault encrypts local data and backups with a passphrase. The passphrase never leaves this machine; a one-time recovery code is generated at setup, so store it offline.',
    passphrase: 'Passphrase',
    passphrasePlaceholder: 'At least {{count}} characters',
    passphraseConfirm: 'Confirm passphrase',
    passphraseConfirmPlaceholder: 'Enter the passphrase again',
    passphraseMismatch: 'The two passphrases do not match.',
    passphraseTooShort: 'The passphrase must be at least {{count}} characters.',
    initialize: 'Create vault',
    initializing: 'Creating…',
    initialized: 'Vault created',
    recoveryTitle: 'Save the recovery code now',
    recoveryDescription:
      'The recovery code is shown only once. If you forget the passphrase, it is the only way to recover your data; store it offline.',
    recoveryCopy: 'Copy recovery code',
    recoveryCopied: 'Recovery code copied',
    recoveryDone: 'I saved it',
    factorPassphrase: 'Passphrase',
    factorRecovery: 'Recovery code',
    passphraseHint: 'Enter the passphrase chosen at setup.',
    recoveryPlaceholder: 'Enter the recovery code saved at setup',
    unlock: 'Unlock',
    unlocking: 'Unlocking…',
    unlocked: 'Vault unlocked',
    prfTitle: 'Fingerprint unlock',
    prfDescription: 'Unlock the vault with the platform biometric (Windows Hello / Touch ID).',
    prfRegister: 'Register fingerprint',
    prfRegistering: 'Registering…',
    prfRegisterTitle: 'Register fingerprint unlock',
    prfRegisterDescription:
      'Confirm with your fingerprint in the system prompt. The unlock key stays on this machine and is never uploaded.',
    prfEnrolled: 'Fingerprint unlock enrolled',
    prfEnrolledSuccess: 'Fingerprint unlock enrolled',
    prfCredentialHint: 'Credential: {{credentialId}}',
    prfUnlock: 'Unlock with fingerprint',
    prfUnlocking: 'Verifying…',
    prfFallbackHint:
      'Unlock after the system biometric check; the passphrase still works if it fails.',
    prfCancelled: 'The fingerprint prompt was cancelled. Please try again.',
    prfUnsupported:
      'This device or security key does not support the WebAuthn PRF extension required for fingerprint unlock.',
    prfInsecureContext: 'WebAuthn requires a secure context (HTTPS or localhost).',
    prfAlreadyRegistered: 'This device already has a fingerprint credential for this account.',
    prfUnavailable: 'WebAuthn is not available in this environment.',
    prfFailed: 'The fingerprint operation failed. Please try again.',
    sealingTitle: 'Local data at rest',
    sealingDescription:
      'When the app locks or quits, the local profile directory is sealed into the vault container and opened again after a successful unlock. Available once the vault is initialized.',
    sealOnLockTitle: 'Seal local data when locked',
    sealOnLockDescription:
      'Encrypt the local profile directory when the app locks or quits, and restore it after unlock. Turning this off keeps the profile plaintext on disk (not recommended).',
    sealOnLockEnabled: 'Enabled: local data is sealed when locked or quitting',
    sealOnLockDisabled: 'Disabled: local data stays plaintext on disk',
    sealOnLockSaveFailed: 'Failed to save the setting. Please try again.',
    profileErrorTitle: 'The last local profile seal/restore failed',
    profileRefresh: 'Refresh state',
    restoreTitle: 'Restore the vault from the account',
    restoreDescription:
      'This computer has no local vault yet. Enter the current account password to restore the vault from the encrypted key record stored on the account, then choose a new passphrase for this machine; the account’s synced data becomes readable after the restore.',
    restoreAccountPassword: 'Account password',
    restoreAccountPasswordPlaceholder: 'Enter the password of the signed-in account',
    restoreNewPassphrase: 'New local passphrase',
    restoreNewPassphrasePlaceholder: 'At least {{count}} characters',
    restoreNewPassphraseConfirm: 'Confirm new passphrase',
    restoreNewPassphraseConfirmPlaceholder: 'Enter the new local passphrase again',
    restoreAction: 'Restore vault from account',
    restoring: 'Restoring…',
    restored: 'Vault restored from the account',
    // Lock screen settings live with the vault: the screen is the vault gate.
    lockSettings: {
      sectionTitle: 'Lock screen',
      sectionDescription:
        'Press Esc to lock now; the app also locks on launch, when minimized and after the idle duration below',
      enableTitle: 'Enable lock screen',
      enableDescription:
        'The screen unlocks with the vault (fingerprint, passphrase or recovery code); it cannot be enabled without a vault',
      autoLockTitle: 'Auto-lock',
      autoLockDescription:
        'Locks once the system has been idle for this long; minimizing or hiding to the tray also locks immediately',
      autoLockOff: 'Never',
      autoLockMinutes: '{{minutes}} min',
      vaultUnlockHint:
        'The lock screen unlocks with the vault: fingerprint, passphrase or recovery code.',
      requiresVault:
        'The lock screen is managed by the vault: create the vault first, then enable the lock screen here.'
    }
  }
}
