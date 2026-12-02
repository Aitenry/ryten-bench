/**
 * Sync section (`/data/sync`, L3): status snapshot + per-dataset sync switches.
 *
 * The counters always come from the local outbox. A connected build additionally reports a live
 * scheduler snapshot (last / next cycle, pause reason, last error) and whether the account server
 * supports the data API; a pristine build reports both runtime halves as `null`, so those rows are
 * simply absent.
 *
 * The switches are edited as one complete draft record (the main process rejects a partial scope),
 * so "Save scope" is the only write. Turning a dataset off stops both push and pull for it; the
 * section copy and the off-count hint state that explicitly.
 */
import React, { useCallback, useEffect, useState } from 'react'
import { Alert, App, Button, Skeleton, Switch, theme } from 'antd'
import { RiRefreshLine, RiSaveLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { DATASETS, type DatasetId } from '@shared/data-platform/datasets'
import type {
  DataPlatformFailure,
  SyncScope,
  SyncStatusDto
} from '@shared/data-platform/api'
import {
  SettingBlock,
  SettingRow,
  SettingsPageHeader,
  SettingsSection
} from '@renderer/components/system/settings/SettingsUI'
import { DataFailureAlert } from './DataFailureAlert'
import { datasetLabelKey, mergePolicyKey } from './datasetLabels'
import { failureFromError } from './errors'
import { formatCount, formatEpochTime } from './format'
import { useDataResource } from './useDataResource'

/** One sync counter tile. */
const SyncCountTile: React.FC<{ label: string; value: string; alert?: boolean }> = ({
  label,
  value,
  alert = false
}) => {
  const { token } = theme.useToken()
  const highlighted = alert && value !== '0'
  return (
    <div
      style={{
        padding: '10px 12px',
        borderRadius: 10,
        background: token.colorFillQuaternary,
        border: `1px solid ${highlighted ? token.colorWarningBorder : token.colorBorderSecondary}`
      }}
    >
      <div style={{ fontSize: 11, color: token.colorTextTertiary, lineHeight: '16px' }}>{label}</div>
      <div
        style={{
          marginTop: 2,
          fontSize: 19,
          fontWeight: 600,
          letterSpacing: '-0.01em',
          color: highlighted ? token.colorWarningText : token.colorText
        }}
      >
        {value}
      </div>
    </div>
  )
}

const CountGrid: React.FC<{ status: SyncStatusDto | null }> = ({ status }) => {
  const { t } = useTranslation()
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
        gap: 10,
        padding: '4px 18px 14px'
      }}
    >
      <SyncCountTile label={t('data.sync.pending')} value={formatCount(status?.pending)} />
      <SyncCountTile label={t('data.sync.inflight')} value={formatCount(status?.inflight)} />
      <SyncCountTile label={t('data.sync.acked')} value={formatCount(status?.acked)} />
      <SyncCountTile label={t('data.sync.stalled')} value={formatCount(status?.stalled)} alert />
    </div>
  )
}

const SyncView: React.FC = () => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { message } = App.useApp()

  const status = useDataResource(useCallback(() => window.api.dataPlatform.getSyncStatus(), []))
  const scopeResource = useDataResource(useCallback(() => window.api.dataPlatform.getScope(), []))

  const [draft, setDraft] = useState<SyncScope | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [actionFailure, setActionFailure] = useState<DataPlatformFailure | null>(null)

  // Re-seed the draft whenever a fresh scope arrives (initial load / refresh / save round-trip).
  useEffect(() => {
    if (scopeResource.data) {
      setDraft(scopeResource.data)
      setDirty(false)
    }
  }, [scopeResource.data])

  const handleToggle = useCallback((dataset: DatasetId, checked: boolean): void => {
    setDraft((previous) => (previous ? { ...previous, [dataset]: checked } : previous))
    setDirty(true)
  }, [])

  const handleRevert = useCallback((): void => {
    if (scopeResource.data) {
      setDraft(scopeResource.data)
      setDirty(false)
    }
  }, [scopeResource.data])

  const handleSave = useCallback(async (): Promise<void> => {
    if (!draft) return
    setSaving(true)
    setActionFailure(null)
    try {
      const result = await window.api.dataPlatform.setScope({ scope: draft })
      if (result.ok) {
        setDraft(result.data)
        setDirty(false)
        message.success(t('data.sync.saved'))
        status.reload()
        scopeResource.reload()
      } else {
        setActionFailure(result)
      }
    } catch (error) {
      setActionFailure(failureFromError(error))
    } finally {
      setSaving(false)
    }
  }, [draft, message, scopeResource, status, t])

  const scope = draft
  const offCount = scope
    ? DATASETS.filter((dataset) => scope[dataset.id] === false).length
    : 0
  const syncStatus = status.data

  return (
    <>
      <SettingsPageHeader
        title={t('data.sections.sync.label')}
        description={t('data.sections.sync.description')}
        extra={
          <>
            <Button
              icon={<RiRefreshLine size={14} />}
              onClick={() => {
                status.reload()
                scopeResource.reload()
              }}
              loading={status.loading || scopeResource.loading}
            >
              {t('data.sync.refresh')}
            </Button>
            <Button
              type="primary"
              icon={<RiSaveLine size={14} />}
              loading={saving}
              disabled={!dirty || !scope}
              onClick={() => void handleSave()}
            >
              {saving ? t('data.sync.saving') : t('data.sync.save')}
            </Button>
          </>
        }
      />

      <DataFailureAlert failure={actionFailure} />
      <DataFailureAlert failure={status.failure} onRetry={status.reload} />
      <DataFailureAlert failure={scopeResource.failure} onRetry={scopeResource.reload} />

      {/* ── Status snapshot ─────────────────────────────────────────────────── */}
      <SettingsSection
        title={t('data.sync.statusTitle')}
        description={t('data.sync.statusDescription')}
      >
        {status.loading && !status.data ? (
          <div style={{ padding: '4px 18px 14px' }}>
            <Skeleton active paragraph={{ rows: 3 }} />
          </div>
        ) : (
          <>
            <SettingRow
              title={t('data.sync.cursor')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatCount(syncStatus?.cursor)}
                </span>
              }
            />
            <SettingRow
              title={t('data.sync.deviceSeq')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatCount(syncStatus?.deviceSeq)}
                </span>
              }
            />
            {/* Live runtime rows: only a connected build reports a scheduler / data API. */}
            {syncStatus?.availability && (
              <SettingRow
                title={t('data.sync.dataApiTitle')}
                description={
                  syncStatus.availability.enabled
                    ? undefined
                    : (syncStatus.availability.reason ?? undefined)
                }
                control={
                  <span
                    style={{
                      fontSize: 12.5,
                      color: syncStatus.availability.enabled
                        ? token.colorTextSecondary
                        : token.colorWarningText
                    }}
                  >
                    {syncStatus.availability.enabled
                      ? t('data.sync.dataApiSupported', {
                          version: String(syncStatus.availability.dataApiVersion)
                        })
                      : t('data.sync.dataApiUnsupported')}
                  </span>
                }
              />
            )}
            {syncStatus?.scheduler && (
              <>
                <SettingRow
                  title={t('data.sync.schedulerLastRun')}
                  control={
                    <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                      {syncStatus.scheduler.lastRunAt === null
                        ? t('data.sync.schedulerNever')
                        : formatEpochTime(syncStatus.scheduler.lastRunAt)}
                    </span>
                  }
                />
                <SettingRow
                  title={t('data.sync.schedulerNextRun')}
                  control={
                    <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                      {formatEpochTime(syncStatus.scheduler.nextRunAt)}
                    </span>
                  }
                />
              </>
            )}
            <CountGrid status={syncStatus} />
            {syncStatus?.scheduler?.pausedReason === 'vault-locked' && (
              <div style={{ padding: '0 18px 14px' }}>
                <Alert type="warning" showIcon title={t('data.sync.pausedVaultLocked')} />
              </div>
            )}
            {syncStatus?.scheduler?.lastError && (
              <div style={{ padding: '0 18px 14px' }}>
                <Alert
                  type="error"
                  showIcon
                  title={t('data.sync.lastSyncError')}
                  description={syncStatus.scheduler.lastError}
                />
              </div>
            )}
            {(syncStatus?.stalled ?? 0) > 0 && (
              <div style={{ padding: '0 18px 14px' }}>
                <Alert
                  type="warning"
                  showIcon
                  title={t('data.sync.stalledHint', {
                    count: String(syncStatus?.stalled ?? 0)
                  })}
                />
              </div>
            )}
            <SettingBlock>{t('data.sync.syncHint')}</SettingBlock>
          </>
        )}
      </SettingsSection>

      {/* ── Per-dataset status (only datasets with rows) ─────────────────────── */}
      <SettingsSection title={t('data.sync.datasetStatusTitle')}>
        {(syncStatus?.datasets.length ?? 0) === 0 ? (
          <SettingBlock>{t('data.sync.datasetStatusEmpty')}</SettingBlock>
        ) : (
          <div style={{ padding: '2px 18px 12px' }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) 80px 80px 90px',
                gap: 8,
                padding: '8px 0',
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
                fontSize: 11.5,
                color: token.colorTextTertiary
              }}
            >
              <span>{t('data.sync.columnDataset')}</span>
              <span style={{ textAlign: 'right' }}>{t('data.sync.pending')}</span>
              <span style={{ textAlign: 'right' }}>{t('data.sync.inflight')}</span>
              <span style={{ textAlign: 'right' }}>{t('data.sync.acked')}</span>
            </div>
            {syncStatus?.datasets.map((dataset) => {
              const labelKey = datasetLabelKey(dataset.dataset)
              return (
                <div
                  key={dataset.dataset}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr) 80px 80px 90px',
                    gap: 8,
                    padding: '9px 0',
                    borderBottom: `1px solid ${token.colorBorderSecondary}`,
                    fontSize: 12.5
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {labelKey
                      ? t(labelKey as never)
                      : t('data.backupDetail.unknownDataset', { id: dataset.dataset })}
                  </span>
                  <span style={{ textAlign: 'right', color: token.colorTextSecondary }}>
                    {formatCount(dataset.pending)}
                  </span>
                  <span style={{ textAlign: 'right', color: token.colorTextSecondary }}>
                    {formatCount(dataset.inflight)}
                  </span>
                  <span style={{ textAlign: 'right', color: token.colorTextSecondary }}>
                    {formatCount(dataset.acked)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </SettingsSection>

      {/* ── Per-dataset switches (the write surface) ─────────────────────────── */}
      <SettingsSection
        title={t('data.sync.scopeTitle')}
        description={t('data.sync.scopeDescription')}
        extra={
          dirty ? (
            <>
              <span style={{ fontSize: 11.5, color: token.colorWarningText, marginRight: 4 }}>
                {t('data.sync.unsaved')}
              </span>
              <Button size="small" type="link" disabled={saving} onClick={handleRevert}>
                {t('data.sync.revert')}
              </Button>
            </>
          ) : undefined
        }
      >
        {!scope ? (
          <div style={{ padding: '4px 18px 14px' }}>
            <Skeleton active paragraph={{ rows: 4 }} />
          </div>
        ) : (
          <>
            {DATASETS.map((dataset) => {
              const labelKey = datasetLabelKey(dataset.id)
              const label = labelKey
                ? t(labelKey as never)
                : t('data.backupDetail.unknownDataset', { id: dataset.id })
              return (
                <SettingRow
                  key={dataset.id}
                  title={label}
                  description={t('data.sync.datasetDescription', {
                    id: dataset.id,
                    merge: t(mergePolicyKey(dataset.merge) as never)
                  })}
                  control={
                    <Switch
                      checked={scope[dataset.id] === true}
                      disabled={saving}
                      aria-label={t('data.sync.toggleAria', { name: label })}
                      onChange={(checked) => handleToggle(dataset.id, checked)}
                    />
                  }
                />
              )
            })}
            {offCount > 0 ? (
              <div style={{ padding: '0 18px 14px' }}>
                <Alert
                  type="warning"
                  showIcon
                  title={t('data.sync.scopeOffHint', { count: String(offCount) })}
                />
              </div>
            ) : (
              <SettingBlock>{t('data.sync.scopeAllOn')}</SettingBlock>
            )}
          </>
        )}
      </SettingsSection>
    </>
  )
}

export default SyncView
