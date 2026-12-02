/**
 * Overview section (`/data/overview`): vault state, last backup and storage usage, sync counts.
 *
 * The vault state is read first; the backup catalog is only requested once the vault is unlocked,
 * because every backup channel answers `vault-locked` while locked. That expected lock state is
 * rendered as an actionable hint instead of a failed request.
 */
import React, { useCallback } from 'react'
import { Alert, Button, Skeleton, Tag, theme } from 'antd'
import { useNavigate } from 'react-router-dom'
import {
  RiArchiveStackLine,
  RiRefreshLine,
  RiShieldKeyholeLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type {
  BackupListEntryDto,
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
import { formatByteSize, formatCount, formatDateTime } from './format'
import { useDataResource } from './useDataResource'
import { slotKindKey, vaultStateKey } from './vaultLabels'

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

const OverviewView: React.FC = () => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const navigate = useNavigate()

  const vault = useDataResource(useCallback(() => window.api.dataPlatform.getVaultStatus(), []))
  const sync = useDataResource(useCallback(() => window.api.dataPlatform.getSyncStatus(), []))

  /**
   * Backup catalog loader. While the vault is locked the channels are not called: the locked state
   * is modelled as the failure the channels would return, so the page renders the same translated
   * message plus an unlock action without a pointless IPC round-trip.
   */
  const loadBackups = useCallback(async (): Promise<DataPlatformResult<BackupListEntryDto[]>> => {
    const status = vault.data
    if (!status) return { ok: true, data: [] }
    if (status.state !== 'unlocked') {
      return {
        ok: false,
        code: 'vault-locked',
        message: 'The vault is locked; unlock it before reading the backup catalog'
      }
    }
    return window.api.dataPlatform.listBackups()
  }, [vault.data])
  const backups = useDataResource(loadBackups)

  const reloadAll = useCallback((): void => {
    vault.reload()
    sync.reload()
    backups.reload()
  }, [backups, sync, vault])

  const vaultStatus = vault.data
  const syncStatus = sync.data
  const backupEntries = backups.data ?? []
  const validBackups = backupEntries.filter(
    (entry): entry is BackupValidEntryDto => entry.valid
  )
  const latest = validBackups[0]
  const totalStored = validBackups.reduce(
    (sum, entry) => sum + entry.manifest.totalStoredBytes,
    0
  )
  const totalUncompressed = validBackups.reduce(
    (sum, entry) => sum + entry.manifest.totalUncompressedBytes,
    0
  )
  const locked = vaultStatus !== null && vaultStatus.state !== 'unlocked'

  const refreshButton = (
    <Button
      icon={<RiRefreshLine size={14} />}
      onClick={reloadAll}
      loading={vault.loading || sync.loading || backups.loading}
    >
      {t('data.common.refresh')}
    </Button>
  )

  return (
    <>
      <SettingsPageHeader
        title={t('data.sections.overview.label')}
        description={t('data.sections.overview.description')}
        extra={refreshButton}
      />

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
                <Button size="small" type="primary" onClick={() => navigate('/data/vault')}>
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
                <Button size="small" onClick={() => navigate('/data/backups')}>
                  {t('data.sections.backups.label')}
                </Button>
              ) : undefined
            }
          >
            <SettingRow
              title={t('data.overview.backupCount')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatCount(validBackups.length)}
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
                  {formatByteSize(totalStored)}
                </span>
              }
            />
            <SettingRow
              title={t('data.overview.uncompressedBytes')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatByteSize(totalUncompressed)}
                </span>
              }
            />
            {locked && <SettingBlock>{t('data.overview.backupLockedHint')}</SettingBlock>}
            {!locked && validBackups.length > 0 && (
              <SettingBlock>{t('data.overview.storedHint')}</SettingBlock>
            )}
          </SettingsSection>
          <DataFailureAlert
            failure={backups.failure}
            onRetry={backups.failure?.code === 'vault-locked' ? undefined : backups.reload}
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
