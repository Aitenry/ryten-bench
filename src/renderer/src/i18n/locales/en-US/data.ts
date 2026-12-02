import type { zhCNData } from '../zh-CN/data'

/**
 * Data Platform area copy (English).
 *
 * Typed as `typeof zhCNData`: missing or extra keys and placeholder drift against the Chinese
 * source are compile errors (see also the i18n contract tests).
 */
export const enUSData: typeof zhCNData = {
  page: {
    title: 'Data',
    description:
      'Local data platform: inspect the vault, create and restore encrypted backups, and control sync per dataset. Backups and sync run on this machine only; cloud features depend on the edition.'
  },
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
      description: 'Manage local data encryption: initialize, unlock and lock the vault.'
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
    notesDocumentLinks: 'Note folder links',
    notesImages: 'Note images',
    notesWikis: 'Knowledge bases',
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
    vaultLocked: 'The vault is locked; unlock it on the Vault page first.',
    vaultUninitialized: 'No vault exists yet; initialize it first.',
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
    entityNotFound: 'The entity to remove could not be found; it may already have been deleted.'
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
    lastBackup: 'Latest backup',
    lastBackupNone: 'No backups yet',
    storedBytes: 'Backup storage',
    uncompressedBytes: 'Uncompressed data',
    storedHint:
      'Summed from the backup manifests; chunks shared between backups are counted more than once.',
    backupLockedHint: 'The backup catalog cannot be read while the vault is locked.',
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
    schedulerLastRun: 'Last sync',
    schedulerNextRun: 'Next sync',
    schedulerNever: 'Not yet',
    pausedVaultLocked: 'Sync is paused: unlock the vault to resume.',
    lastSyncError: 'Last sync error',
    pending: 'Pending',
    inflight: 'In flight',
    acked: 'Acknowledged',
    stalled: 'Stalled',
    stalledHint: '{{count}} changes reached the retry cap and are no longer sent automatically.',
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
    stateTitle: 'Vault status',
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
    lock: 'Lock vault',
    locking: 'Locking…',
    locked: 'Vault locked',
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
    unlockTitle: 'Unlock the vault',
    unlockDescription:
      'Unlock with your passphrase (or recovery code) to read protected data such as backups.',
    factorPassphrase: 'Passphrase',
    factorRecovery: 'Recovery code',
    passphraseLabel: 'Passphrase',
    passphraseHint: 'Enter the passphrase chosen at setup.',
    recoveryLabel: 'Recovery code',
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
    profileTitle: 'Local profile state',
    profileMode: 'Current state',
    profileModePlaintext: 'Plaintext (open)',
    profileModeSealed: 'Sealed',
    profileModeSealing: 'Sealing…',
    profileModeUnsealing: 'Restoring…',
    profileModeError: 'Error',
    profileErrorTitle: 'The last local profile seal/restore failed',
    profileRefresh: 'Refresh state'
  }
}
