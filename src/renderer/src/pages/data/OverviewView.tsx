/**
 * Overview section of Settings -> System data: vault state, backup storage and maintenance, sync
 * counts.
 *
 * The vault state is read first; the backup catalog, the exact store usage and the maintenance
 * status are only requested once the vault is unlocked, because the backup channels answer
 * `vault-locked` while locked. That expected lock state is rendered as an actionable hint instead
 * of a failed request. The storage figure is the store's own on-disk accounting, not the sum of the
 * manifest totals (shared chunks would be counted once per backup).
 */
import React, { useCallback, useEffect } from 'react'
import { Alert, Button, Skeleton, Tag, Tooltip, theme } from 'antd'
import {
  RiArchiveStackLine,
  RiLoopRightLine,
  RiRefreshLine,
  RiShieldKeyholeLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type { DataSectionId } from '@renderer/navigation/dataNav'
import type {
  BackupListEntryDto,
  BackupMaintenanceStateDto,
  BackupStoreUsageDto,
  BackupValidEntryDto,
  DataPlatformResult
} from '@shared/data-platform/api'
import {
  SettingBlock,
  SettingRow,
  SettingsPageHeader,
  SettingsSection
} from '@renderer/components/system/settings/SettingsUI'
import { DataFailureAlert } from './DataFailureAlert'
import EmbeddedDataHeader from './EmbeddedDataHeader'
import { formatByteSize, formatCount, formatDateTime, formatEpochTime } from './format'
import { useDataResource } from './useDataResource'
import { slotKindKey, vaultStateKey } from './vaultLabels'

/** Backup catalog plus exact store usage; fetched together so the section shows one failure. */
interface OverviewBackupData {
  readonly entries: readonly BackupListEntryDto[]
  readonly usage: BackupStoreUsageDto | null
}

/** One counter tile of the sync section. */
const StatTile: React.FC<{ label: string; value: string; alert?: boolean }> = ({
  label,
  value,
  alert = false
}) => {
  const { token } = theme.useToken()
  return (
    <div
      style={{
        padding: '10px 12px',
        borderRadius: 10,
        background: token.colorFillQuaternary,
        border: `1px solid ${alert ? token.colorWarningBorder : token.colorBorderSecondary}`
      }}
    >
      <div style={{ fontSize: 11, color: token.colorTextTertiary, lineHeight: '16px' }}>{label}</div>
      <div
        style={{
          marginTop: 2,
          fontSize: 19,
          fontWeight: 600,
          letterSpacing: '-0.01em',
          color: alert && value !== '0' ? token.colorWarningText : token.colorText
        }}
      >
        {value}
      </div>
    </div>
  )
}

const OverviewView: React.FC<{
  /** Rendered inside the System data panel: the panel owns the page header and tabs. */
  embedded?: boolean
  /** Panel-owned leading control of the toolbar row (the section switcher). */
  toolbar?: React.ReactNode
  /** Switch the panel to another section (vault unlock action, backup catalog shortcut). */
  onOpenSection: (section: DataSectionId) => void
}> = ({ embedded = false, toolbar, onOpenSection }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()

  const vault = useDataResource(useCallback(() => window.api.dataPlatform.getVaultStatus(), []))
  const sync = useDataResource(useCallback(() => window.api.dataPlatform.getSyncStatus(), []))

  /**
   * Backup catalog + exact store usage loader. While the vault is locked the channels are not
   * called: the locked state is modelled as the failure the channels would return, so the page
   * renders the same translated message plus an unlock action without a pointless IPC round-trip.
   */
  const loadBackups = useCallback(async (): Promise<DataPlatformResult<OverviewBackupData>> => {
    const status = vault.data
    if (!status) return { ok: true, data: { entries: [], usage: null } }
    if (status.state !== 'unlocked') {
      return {
        ok: false,
        code: 'vault-locked',
        message: 'The vault is locked; unlock it before reading the backup catalog'
      }
    }
    const entries = await window.api.dataPlatform.listBackups()
    if (!entries.ok) return entries
    // Exact on-disk accounting: every chunk file once plus every manifest file. Summing the
    // manifest totals instead would count chunks shared between backups more than once.
    const usage = await window.api.dataPlatform.getBackupStoreUsage()
    if (!usage.ok) return usage
    return { ok: true, data: { entries: entries.data, usage: usage.data } }
  }, [vault.data])
  const backups = useDataResource(loadBackups)

  /**
   * Maintenance status. Not vault-gated (it is runtime metadata), so it can be read while locked;
   * the job reports "not started" then. Re-read on mount and through the page refresh button.
   */
  const maintenance = useDataResource(
    useCallback(() => window.api.dataPlatform.getBackupMaintenanceState(), [])
  )

  const maintenanceIsRunning = maintenance.data?.running === true
  const maintenanceReload = maintenance.reload
  // Poll while a cycle is in flight (for example the one the unlock started) so the run/last-run
  // rows become current when it finishes; there is no push channel for the maintenance state.
  useEffect(() => {
    if (!maintenanceIsRunning) return undefined
    const timer = setInterval(() => maintenanceReload(), 2_000)
    return (): void => clearInterval(timer)
  }, [maintenanceIsRunning, maintenanceReload])

  const reloadAll = useCallback((): void => {
    vault.reload()
    sync.reload()
    backups.reload()
    maintenance.reload()
  }, [backups, maintenance, sync, vault])

  const vaultStatus = vault.data
  const syncStatus = sync.data
  const backupData = backups.data
  const backupEntries = backupData?.entries ?? []
  const usage = backupData?.usage ?? null
  const latest = backupEntries.find((entry): entry is BackupValidEntryDto => entry.valid)
  const maintenanceState: BackupMaintenanceStateDto | null = maintenance.data
  const lastMaintenanceResult = maintenanceState?.lastResult ?? null
  const maintenanceStatusKey = maintenanceState?.running
    ? 'data.overview.maintenanceRunning'
    : maintenanceState?.started
      ? 'data.overview.maintenanceScheduled'
      : 'data.overview.maintenanceStopped'
  const maintenanceStatusColor = maintenanceState?.running
    ? 'blue'
    : maintenanceState?.started
      ? 'green'
      : undefined
  const locked = vaultStatus !== null && vaultStatus.state !== 'unlocked'

  /**
   * Icon-only refresh: the toolbar already carries page actions, and a labelled button on every
   * section made the row crowded. The tooltip keeps it discoverable.
   */
  const refreshButton = (
    <Tooltip title={t('data.common.refresh')}>
      <Button
        icon={<RiRefreshLine size={14} />}
        aria-label={t('data.common.refresh')}
        onClick={reloadAll}
        loading={vault.loading || sync.loading || backups.loading || maintenance.loading}
      />
    </Tooltip>
  )

  return (
    <>
      {embedded ? (
        // The panel owns the page header; the switcher and the page actions share one row.
        <EmbeddedDataHeader toolbar={toolbar}>{refreshButton}</EmbeddedDataHeader>
      ) : (
        <SettingsPageHeader
          title={t('data.sections.overview.label')}
          description={t('data.sections.overview.description')}
          extra={refreshButton}
        />
      )}

      {vault.loading && !vault.data ? (
        <Skeleton active paragraph={{ rows: 6 }} />
      ) : (
        <>
          <DataFailureAlert failure={vault.failure} onRetry={vault.reload} />
          <DataFailureAlert failure={sync.failure} onRetry={sync.reload} />

          {/* ── Vault ─────────────────────────────────────────────────────────── */}
          <SettingsSection
            title={t('data.overview.vaultTitle')}
            icon={<RiShieldKeyholeLine size={15} />}
            extra={
              locked ? (
                <Button size="small" type="primary" onClick={() => onOpenSection('vault')}>
                  {vaultStatus?.state === 'uninitialized'
                    ? t('data.overview.vaultActionUninitialized')
                    : t('data.overview.vaultActionLocked')}
                </Button>
              ) : undefined
            }
          >
            <SettingRow
              title={t('data.overview.vaultState')}
              control={
                <Tag
                  color={
                    vaultStatus?.state === 'unlocked'
                      ? 'green'
                      : vaultStatus?.state === 'locked'
                        ? 'orange'
                        : undefined
                  }
                  style={{ marginInlineEnd: 0 }}
                >
                  {vaultStatus ? t(vaultStateKey(vaultStatus.state) as never) : '—'}
                </Tag>
              }
            />
            <SettingRow
              title={t('data.overview.vaultVersion')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {vaultStatus?.version ?? '—'}
                </span>
              }
            />
            <SettingRow
              title={t('data.overview.vaultSlots')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {!vaultStatus || vaultStatus.slotKinds.length === 0
                    ? t('data.overview.vaultSlotsNone')
                    : vaultStatus.slotKinds
                        .map((kind) => {
                          const key = slotKindKey(kind)
                          return key ? t(key as never) : kind
                        })
                        .join(' · ')}
                </span>
              }
            />
          </SettingsSection>

          {/* ── Backups / storage usage ───────────────────────────────────────── */}
          <SettingsSection
            title={t('data.overview.backupsTitle')}
            icon={<RiArchiveStackLine size={15} />}
            extra={
              !locked ? (
                <Button size="small" onClick={() => onOpenSection('backups')}>
                  {t('data.sections.backups.label')}
                </Button>
              ) : undefined
            }
          >
            <SettingRow
              title={t('data.overview.backupCount')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatCount(usage?.backupCount)}
                </span>
              }
            />
            <SettingRow
              title={t('data.overview.invalidBackupCount')}
              control={
                <span
                  style={{
                    fontSize: 12.5,
                    color:
                      (usage?.invalidCount ?? 0) > 0
                        ? token.colorWarningText
                        : token.colorTextSecondary
                  }}
                >
                  {formatCount(usage?.invalidCount)}
                </span>
              }
            />
            <SettingRow
              title={t('data.overview.lastBackup')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {latest
                    ? formatDateTime(latest.manifest.createdAt)
                    : t('data.overview.lastBackupNone')}
                </span>
              }
            />
            <SettingRow
              title={t('data.overview.storedBytes')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatByteSize(usage?.totalBytes)}
                </span>
              }
            />
            <SettingRow
              title={t('data.overview.chunkStorage')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {usage
                    ? t('data.overview.chunkStorageValue', {
                        size: formatByteSize(usage.chunkBytes),
                        count: formatCount(usage.chunkCount)
                      })
                    : '—'}
                </span>
              }
            />
            <SettingRow
              title={t('data.overview.manifestStorage')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatByteSize(usage?.manifestBytes)}
                </span>
              }
            />
            {locked && <SettingBlock>{t('data.overview.backupLockedHint')}</SettingBlock>}
            {!locked && usage && <SettingBlock>{t('data.overview.usageHint')}</SettingBlock>}
          </SettingsSection>
          <DataFailureAlert
            failure={backups.failure}
            onRetry={backups.failure?.code === 'vault-locked' ? undefined : backups.reload}
          />

          {/* ── Backup maintenance ────────────────────────────────────────────── */}
          <SettingsSection
            title={t('data.overview.maintenanceTitle')}
            icon={<RiLoopRightLine size={15} />}
          >
            <SettingRow
              title={t('data.overview.maintenanceStatus')}
              control={
                <Tag color={maintenanceStatusColor} style={{ marginInlineEnd: 0 }}>
                  {t(maintenanceStatusKey as never)}
                </Tag>
              }
            />
            <SettingRow
              title={t('data.overview.maintenanceLastRun')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {maintenanceState?.lastRunAt === null ||
                  maintenanceState?.lastRunAt === undefined
                    ? t('data.overview.maintenanceNever')
                    : formatEpochTime(maintenanceState.lastRunAt)}
                </span>
              }
            />
            <SettingRow
              title={t('data.overview.maintenanceNextRun')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {maintenanceState?.nextRunAt === null ||
                  maintenanceState?.nextRunAt === undefined
                    ? t('data.overview.maintenanceNotScheduled')
                    : formatEpochTime(maintenanceState.nextRunAt)}
                </span>
              }
            />
            {lastMaintenanceResult && (
              <SettingRow
                title={t('data.overview.maintenanceLastResult')}
                control={
                  <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                    {t('data.overview.maintenanceResultValue', {
                      verified: formatCount(lastMaintenanceResult.verified),
                      deleted: formatCount(lastMaintenanceResult.deleted),
                      size: formatByteSize(lastMaintenanceResult.freedBytes)
                    })}
                  </span>
                }
              />
            )}
            {maintenanceState?.lastError && (
              <div style={{ padding: '0 18px 14px' }}>
                <Alert
                  type="warning"
                  showIcon
                  title={t('data.overview.maintenanceLastError')}
                  description={maintenanceState.lastError}
                />
              </div>
            )}
            <SettingBlock>
              {locked
                ? t('data.overview.maintenanceLockedHint')
                : t('data.overview.maintenanceHint')}
            </SettingBlock>
          </SettingsSection>
          <DataFailureAlert
            failure={maintenance.failure}
            onRetry={maintenance.failure ? maintenance.reload : undefined}
          />

          {/* ── Sync ──────────────────────────────────────────────────────────── */}
          <SettingsSection
            title={t('data.overview.syncTitle')}
            icon={<RiRefreshLine size={15} />}
          >
            <SettingRow
              title={t('data.overview.syncCursor')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatCount(syncStatus?.cursor)}
                </span>
              }
            />
            <SettingRow
              title={t('data.overview.syncDeviceSeq')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatCount(syncStatus?.deviceSeq)}
                </span>
              }
            />
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                gap: 10,
                padding: '4px 18px 14px'
              }}
            >
              <StatTile label={t('data.overview.pending')} value={formatCount(syncStatus?.pending)} />
              <StatTile
                label={t('data.overview.inflight')}
                value={formatCount(syncStatus?.inflight)}
              />
              <StatTile label={t('data.overview.acked')} value={formatCount(syncStatus?.acked)} />
              <StatTile
                label={t('data.overview.stalled')}
                value={formatCount(syncStatus?.stalled)}
                alert
              />
            </div>
            {(syncStatus?.stalled ?? 0) > 0 && (
              <div style={{ padding: '0 18px 14px' }}>
                <Alert
                  type="warning"
                  showIcon
                  title={t('data.overview.syncStalledHint', {
                    count: String(syncStatus?.stalled ?? 0)
                  })}
                />
              </div>
            )}
            <SettingBlock>{t('data.overview.syncHint')}</SettingBlock>
          </SettingsSection>
        </>
      )}
    </>
  )
}

export default OverviewView
