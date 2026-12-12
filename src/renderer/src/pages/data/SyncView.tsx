/**
 * Sync section of Settings -> System data: status snapshot + per-dataset sync switches.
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
import { Alert, App, Button, Skeleton, Switch, Tooltip, theme } from '@renderer/ui'
import { RiRefreshLine, RiSaveLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { DATASETS, type DatasetId } from '@shared/data-platform/datasets'
import type {
  DataPlatformFailure,
  SyncEntitySummaryDto,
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
import EmbeddedDataHeader from './EmbeddedDataHeader'
import { failureFromError } from './errors'
import { formatCount, formatDateTime, formatEpochTime } from './format'
import {
  SYNC_PAUSED_LABEL_KEY,
  classifySyncAvailability,
  syncPauseReasonI18nKey
} from './syncAvailability'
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

/**
 * "Synced items" list of one dataset: the picker behind "remove one item from sync".
 *
 * The list is read from the main process (local rows joined through the sync-id map); Remove asks for
 * confirmation and then calls `forgetEntity`, which deletes locally, queues the tombstone and asks
 * the account to purge the entity. A `pending` result is not a failure: the local row is already
 * gone and the account purge continues on a later sync.
 */
const SyncedItemsGroup: React.FC<{
  dataset: DatasetId
  /** Called after a successful removal so the page can refresh the outbox counters. */
  onRemoved: () => void
}> = ({ dataset, onRemoved }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { message, modal } = App.useApp()
  const [actionFailure, setActionFailure] = useState<DataPlatformFailure | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const resource = useDataResource(
    useCallback(() => window.api.dataPlatform.listSyncedEntities({ dataset }), [dataset])
  )
  const { data, failure, loading, reload } = resource
  const items = data ?? []
  const labelKey = datasetLabelKey(dataset)
  const label = labelKey ? t(labelKey as never) : dataset

  const handleRemove = useCallback(
    (item: SyncEntitySummaryDto): void => {
      const name = item.title || t('data.sync.entityUntitled')
      modal.confirm({
        title: t('data.sync.removeConfirmTitle'),
        content: t('data.sync.removeConfirmBody', { title: name }),
        okText: t('data.sync.removeConfirmOk'),
        okButtonProps: { danger: true },
        cancelText: t('data.common.cancel'),
        onOk: async () => {
          setRemoving(item.entityId)
          setActionFailure(null)
          try {
            const result = await window.api.dataPlatform.forgetEntity({
              dataset,
              entityId: item.entityId
            })
            if (result.ok) {
              message.success(
                result.data.pending
                  ? t('data.sync.entityRemovedPending')
                  : t('data.sync.entityRemoved')
              )
              reload()
              onRemoved()
            } else {
              setActionFailure(result)
            }
          } catch (error) {
            setActionFailure(failureFromError(error))
          } finally {
            setRemoving(null)
          }
        }
      })
    },
    [dataset, message, modal, onRemoved, reload, t]
  )

  return (
    <div style={{ padding: '2px 18px 12px' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 0',
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          fontSize: 12,
          fontWeight: 600,
          color: token.colorTextSecondary
        }}
      >
        <span>{label}</span>
        <span style={{ fontWeight: 400, color: token.colorTextTertiary }}>
          {t('data.sync.entitiesCount', { count: String(items.length) })}
        </span>
      </div>
      {loading && !data ? (
        <div style={{ padding: '10px 0' }}>
          <Skeleton active paragraph={{ rows: 2 }} title={false} />
        </div>
      ) : items.length === 0 ? (
        <div style={{ padding: '8px 0' }}>
          <SettingBlock>{t('data.sync.entitiesEmpty')}</SettingBlock>
        </div>
      ) : (
        items.map((item) => (
          <div
            key={item.entityId}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              padding: '9px 0',
              borderBottom: `1px solid ${token.colorBorderSecondary}`
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: 12.5,
                  color: token.colorText,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap'
                }}
              >
                {item.title || t('data.sync.entityUntitled')}
              </div>
              <div style={{ fontSize: 11.5, color: token.colorTextTertiary, marginTop: 2 }}>
                {t('data.sync.entityUpdatedAt', { time: formatDateTime(item.updatedAt) })}
              </div>
            </div>
            <Button
              size="small"
              danger
              loading={removing === item.entityId}
              disabled={removing !== null}
              aria-label={t('data.sync.entitiesRemoveAria', {
                name: item.title || t('data.sync.entityUntitled')
              })}
              onClick={() => handleRemove(item)}
            >
              {t('data.sync.entitiesRemove')}
            </Button>
          </div>
        ))
      )}
      <DataFailureAlert failure={failure} onRetry={reload} />
      <DataFailureAlert failure={actionFailure} />
    </div>
  )
}

const SyncView: React.FC<{
  /** Rendered inside the System data panel: the panel owns the page header and tabs. */
  embedded?: boolean
  /** Panel-owned leading control of the toolbar row (the section switcher). */
  toolbar?: React.ReactNode
}> = ({ embedded = false, toolbar }) => {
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
  // GUI-C-01: split "the server does not support the data API" from "the loop is paused for now"
  // instead of printing the main process's raw English stop reason for both.
  const availabilityState = classifySyncAvailability(syncStatus?.availability ?? null)

  const headerActions = (
    <>
      <Tooltip title={t('data.sync.refresh')}>
        <Button
          icon={<RiRefreshLine size={14} />}
          aria-label={t('data.sync.refresh')}
          onClick={() => {
            status.reload()
            scopeResource.reload()
          }}
          loading={status.loading || scopeResource.loading}
        />
      </Tooltip>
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
  )

  return (
    <>
      {embedded ? (
        // The panel owns the page header; the switcher and the page actions share one row.
        <EmbeddedDataHeader toolbar={toolbar}>{headerActions}</EmbeddedDataHeader>
      ) : (
        <SettingsPageHeader
          title={t('data.sections.sync.label')}
          description={t('data.sections.sync.description')}
          extra={headerActions}
        />
      )}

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
            {availabilityState && (
              <SettingRow
                title={t('data.sync.dataApiTitle')}
                description={
                  availabilityState.kind === 'paused'
                    ? t(syncPauseReasonI18nKey(availabilityState.reason) as never)
                    : undefined
                }
                control={
                  <span
                    style={{
                      fontSize: 12.5,
                      color:
                        availabilityState.kind === 'supported'
                          ? token.colorTextSecondary
                          : token.colorWarningText
                    }}
                  >
                    {availabilityState.kind === 'supported'
                      ? t('data.sync.dataApiSupported', {
                          version: String(availabilityState.dataApiVersion)
                        })
                      : availabilityState.kind === 'unsupported'
                        ? t('data.sync.dataApiUnsupported')
                        : t(SYNC_PAUSED_LABEL_KEY as never)}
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
            {syncStatus?.outboxMaintenance && (
              <SettingRow
                title={t('data.sync.outboxMaintenance')}
                control={
                  <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                    {syncStatus.outboxMaintenance.lastRunAt === null
                      ? t('data.sync.schedulerNever')
                      : t('data.sync.outboxMaintenanceSummary', {
                          time: formatEpochTime(syncStatus.outboxMaintenance.lastRunAt),
                          compacted: String(syncStatus.outboxMaintenance.lastCompacted),
                          pruned: String(syncStatus.outboxMaintenance.lastPruned)
                        })}
                  </span>
                }
              />
            )}
            <CountGrid status={syncStatus} />
            {syncStatus?.scheduler?.pausedReason === 'vault-locked' && (
              <div style={{ padding: '0 18px 14px' }}>
                <Alert type="warning" showIcon title={t('data.sync.pausedVaultLocked')} />
              </div>
            )}
            {syncStatus?.scheduler?.pausedReason === 'vault-uninitialized' && (
              <div style={{ padding: '0 18px 14px' }}>
                <Alert
                  type="warning"
                  showIcon
                  title={t('data.sync.pausedVaultUninitialized')}
                />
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
                  description={
                    (syncStatus?.stalledTooLarge ?? 0) > 0
                      ? t('data.sync.tooLargeHint', {
                          count: String(syncStatus?.stalledTooLarge ?? 0)
                        })
                      : undefined
                  }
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

      {/* ── Remove individual synced items (per-entity forget) ────────────────── */}
      <SettingsSection
        title={t('data.sync.entitiesTitle')}
        description={t('data.sync.entitiesDescription')}
      >
        <SyncedItemsGroup dataset="notes.documents" onRemoved={status.reload} />
        <SyncedItemsGroup dataset="notes.todos" onRemoved={status.reload} />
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
