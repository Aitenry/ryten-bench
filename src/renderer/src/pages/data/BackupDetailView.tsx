/**
 * Backup detail of Settings -> System data: manifest contents, byte usage and the actions
 * restore / pin / delete.
 *
 * The detail is opened inline by the System data panel (it replaces the backup list); it resolves
 * the entry from the catalog again instead of trusting passed state, so a stale id shows the
 * "not found" state rather than crashing.
 *
 * Inside the panel the section switcher is hidden: a detail is a subpage of the catalog, so the
 * "back to the backup list" action is the leading control of the toolbar row and the page actions
 * (pin / restore / delete) stay on the right. This keeps the actions from overlapping or clipping
 * the tabs when the panel is narrow.
 *
 * Restore is deliberately **upsert-only** for now: the confirm dialog says so explicitly and the
 * main-process `replace` option is not requested.
 */
import React, { useCallback, useState } from 'react'
import { App, Button, Empty, Popconfirm, Skeleton, Tag, theme } from '@renderer/ui'
import {
  RiArrowLeftLine,
  RiDeleteBin6Line,
  RiDownloadCloud2Line,
  RiErrorWarningLine,
  RiPushpin2Line,
  RiPushpinLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type { DataSectionId } from '@renderer/navigation/dataNav'
import type {
  BackupBytesDto,
  BackupListEntryDto,
  BackupValidEntryDto,
  DataPlatformFailure
} from '@shared/data-platform/api'
import {
  SettingBlock,
  SettingRow,
  SettingsPageHeader,
  SettingsSection
} from '@renderer/components/system/settings/SettingsUI'
import { DataFailureAlert } from './DataFailureAlert'
import { datasetLabelKey } from './datasetLabels'
import EmbeddedDataHeader from './EmbeddedDataHeader'
import { failureFromError } from './errors'
import { formatByteSize, formatCount, formatDateTime } from './format'
import { useDataResource } from './useDataResource'

/** Column template shared by the dataset table header and rows. */
const DATASET_GRID = 'minmax(0, 2.2fr) 70px 70px 92px 104px'

/**
 * Reclaimable storage of one backup: the bytes a delete followed by garbage collection would
 * actually free (its own files plus chunks no other backup references).
 *
 * Rendered as a child component so the request only runs for a readable backup: an invalid catalog
 * entry cannot be measured, and its page already renders the read error.
 */
const ReclaimableBytesRow: React.FC<{ backupId: string }> = ({ backupId }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const load = useCallback(
    () => window.api.dataPlatform.getBackupBytes({ id: backupId }),
    [backupId]
  )
  const reclaimable = useDataResource<BackupBytesDto>(load)
  return (
    <>
      <SettingRow
        title={t('data.backupDetail.reclaimableBytes')}
        description={t('data.backupDetail.reclaimableHint')}
        control={
          <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
            {formatByteSize(reclaimable.data?.bytes)}
          </span>
        }
      />
      {reclaimable.failure && (
        <div style={{ padding: '0 18px 14px' }}>
          <DataFailureAlert failure={reclaimable.failure} onRetry={reclaimable.reload} />
        </div>
      )}
    </>
  )
}

const BackupDetailView: React.FC<{
  backupId: string
  /** Rendered inside the System data panel: the panel owns the page header. */
  embedded?: boolean
  /** Return to the backup list inside the same panel. */
  onBack: () => void
  /** Switch the panel to another section (the vault unlock action). */
  onOpenSection: (section: DataSectionId) => void
}> = ({ backupId, embedded = false, onBack, onOpenSection }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { message, modal } = App.useApp()

  const load = useCallback(() => window.api.dataPlatform.listBackups(), [])
  const list = useDataResource<BackupListEntryDto[]>(load)
  const [restoring, setRestoring] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionFailure, setActionFailure] = useState<DataPlatformFailure | null>(null)

  const entry = list.data?.find((candidate) => candidate.id === backupId)
  const validEntry: BackupValidEntryDto | null = entry?.valid ? entry : null
  const disabled = restoring || busy

  const handlePin = useCallback(
    async (id: string, pinned: boolean): Promise<void> => {
      setBusy(true)
      setActionFailure(null)
      try {
        const result = await window.api.dataPlatform.pinBackup({ id, pinned })
        if (result.ok) {
          message.success(
            t(pinned ? 'data.backupDetail.pinSucceeded' : 'data.backupDetail.unpinSucceeded')
          )
          list.reload()
        } else {
          setActionFailure(result)
        }
      } catch (error) {
        setActionFailure(failureFromError(error))
      } finally {
        setBusy(false)
      }
    },
    [list, message, t]
  )

  const handleDelete = useCallback(
    async (id: string): Promise<void> => {
      setBusy(true)
      setActionFailure(null)
      try {
        const result = await window.api.dataPlatform.deleteBackup({ id })
        if (result.ok) {
          message.success(t('data.backupDetail.deleteSucceeded'))
          onBack()
        } else {
          setActionFailure(result)
        }
      } catch (error) {
        setActionFailure(failureFromError(error))
      } finally {
        setBusy(false)
      }
    },
    [message, onBack, t]
  )

  const handleRestore = useCallback((): void => {
    if (!validEntry) return
    modal.confirm({
      title: t('data.backupDetail.restoreConfirmTitle'),
      content: t('data.backupDetail.restoreConfirmBody'),
      okText: t('data.backupDetail.restoreConfirmOk'),
      cancelText: t('data.common.cancel'),
      onOk: async () => {
        setRestoring(true)
        setActionFailure(null)
        try {
          const result = await window.api.dataPlatform.restoreBackup({ id: validEntry.id })
          if (result.ok) {
            message.success(
              t('data.backupDetail.restored', {
                entities: String(result.data.totalEntities),
                size: formatByteSize(result.data.totalUncompressedBytes)
              })
            )
          } else {
            setActionFailure(result)
          }
        } catch (error) {
          setActionFailure(failureFromError(error))
        } finally {
          setRestoring(false)
        }
      }
    })
  }, [message, modal, t, validEntry])

  const backButton = (
    <Button icon={<RiArrowLeftLine size={14} />} onClick={onBack}>
      {t('data.backupDetail.back')}
    </Button>
  )

  /**
   * Page actions of a readable backup. The return action is delivered separately: when embedded it
   * is the leading control of the toolbar row, so the actions never crowd the section switcher.
   */
  const pageActions = validEntry ? (
    <>
      <Popconfirm
        title={
          validEntry.pinned
            ? t('data.backups.unpinConfirmTitle')
            : t('data.backups.pinConfirmTitle')
        }
        description={
          validEntry.pinned
            ? t('data.backups.unpinConfirmBody')
            : t('data.backups.pinConfirmBody')
        }
        okText={validEntry.pinned ? t('data.backupDetail.unpin') : t('data.backupDetail.pin')}
        cancelText={t('data.common.cancel')}
        disabled={disabled}
        onConfirm={() => void handlePin(validEntry.id, !validEntry.pinned)}
      >
        <Button
          disabled={disabled}
          icon={validEntry.pinned ? <RiPushpin2Line size={14} /> : <RiPushpinLine size={14} />}
        >
          {validEntry.pinned ? t('data.backupDetail.unpin') : t('data.backupDetail.pin')}
        </Button>
      </Popconfirm>
      <Button
        type="primary"
        loading={restoring}
        disabled={busy}
        icon={<RiDownloadCloud2Line size={14} />}
        onClick={handleRestore}
      >
        {restoring ? t('data.backupDetail.restoring') : t('data.backupDetail.restore')}
      </Button>
      <Popconfirm
        title={t('data.backupDetail.deleteConfirmTitle')}
        description={t('data.backupDetail.deleteConfirmBody')}
        okText={t('data.common.delete')}
        cancelText={t('data.common.cancel')}
        okButtonProps={{ danger: true }}
        disabled={disabled}
        onConfirm={() => void handleDelete(validEntry.id)}
      >
        <Button danger disabled={disabled} icon={<RiDeleteBin6Line size={14} />}>
          {t('data.common.delete')}
        </Button>
      </Popconfirm>
    </>
  ) : null

  return (
    <>
      {embedded ? (
        // The detail replaces the catalog, so the section switcher is hidden: the return action is
        // the leading control of the toolbar row. The page actions keep the right-hand side and can
        // no longer overlap (or clip) the tabs.
        <EmbeddedDataHeader toolbar={backButton}>{pageActions}</EmbeddedDataHeader>
      ) : (
        <SettingsPageHeader
          title={t('data.backupDetail.detailTitle')}
          description={t('data.backupDetail.detailDescription')}
          extra={
            <>
              {backButton}
              {pageActions}
            </>
          }
        />
      )}

      <DataFailureAlert failure={actionFailure} />
      <DataFailureAlert
        failure={list.failure}
        onRetry={list.failure?.code === 'vault-locked' ? undefined : list.reload}
        action={
          list.failure?.code === 'vault-locked' ? (
            <Button size="small" type="primary" onClick={() => onOpenSection('vault')}>
              {t('data.backups.lockedAction')}
            </Button>
          ) : undefined
        }
      />

      {list.loading && !list.data ? (
        <Skeleton active paragraph={{ rows: 6 }} />
      ) : !entry ? (
        <SettingsSection>
          <div style={{ padding: '44px 24px' }}>
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <div style={{ color: token.colorTextSecondary, fontSize: 12.8 }}>
                  <div style={{ color: token.colorText, fontSize: 13.5, marginBottom: 6 }}>
                    {t('data.backupDetail.notFound')}
                  </div>
                  {t('data.backupDetail.notFoundHint')}
                </div>
              }
            >
              {backButton}
            </Empty>
          </div>
        </SettingsSection>
      ) : !entry.valid ? (
        <SettingsSection>
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 12,
              padding: '16px 18px'
            }}
          >
            <span style={{ color: token.colorError, display: 'flex', paddingTop: 2 }}>
              <RiErrorWarningLine size={17} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                {t('data.backupDetail.invalidTitle')}
              </div>
              <div style={{ marginTop: 4, fontSize: 12, color: token.colorTextSecondary }}>
                {t('data.backupDetail.invalidBody')}
              </div>
              <div
                style={{
                  marginTop: 4,
                  fontSize: 11.5,
                  color: token.colorTextTertiary,
                  wordBreak: 'break-all'
                }}
              >
                {entry.error.code}: {entry.error.message}
              </div>
            </div>
            <Popconfirm
              title={t('data.backupDetail.deleteConfirmTitle')}
              description={t('data.backupDetail.deleteConfirmBody')}
              okText={t('data.common.delete')}
              cancelText={t('data.common.cancel')}
              okButtonProps={{ danger: true }}
              disabled={disabled}
              onConfirm={() => void handleDelete(entry.id)}
            >
              <Button size="small" danger disabled={disabled} icon={<RiDeleteBin6Line size={13} />}>
                {t('data.common.delete')}
              </Button>
            </Popconfirm>
          </div>
        </SettingsSection>
      ) : (
        <>
          <SettingsSection title={t('data.backupDetail.totals')}>
            <SettingRow
              title={t('data.backupDetail.createdAt')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatDateTime(entry.manifest.createdAt)}
                </span>
              }
            />
            <SettingRow
              title={t('data.backupDetail.cursor')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatCount(entry.manifest.cursor)}
                </span>
              }
            />
            <SettingRow
              title={t('data.backupDetail.pinned')}
              control={
                entry.pinned ? (
                  <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                    {t('data.backups.pinned')}
                  </Tag>
                ) : (
                  <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                    {t('data.backupDetail.notPinned')}
                  </span>
                )
              }
            />
            <SettingRow
              title={t('data.backupDetail.totalEntities')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatCount(
                    entry.manifest.datasets.reduce((sum, dataset) => sum + dataset.entities, 0)
                  )}
                </span>
              }
            />
            <SettingRow
              title={t('data.backupDetail.totalStored')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatByteSize(entry.manifest.totalStoredBytes)}
                </span>
              }
            />
            <SettingRow
              title={t('data.backupDetail.totalUncompressed')}
              control={
                <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
                  {formatByteSize(entry.manifest.totalUncompressedBytes)}
                </span>
              }
            />
            <ReclaimableBytesRow backupId={entry.id} />
            <SettingBlock>{t('data.backupDetail.restoreHint')}</SettingBlock>
          </SettingsSection>

          <SettingsSection title={t('data.backupDetail.datasetBreakdown')}>
            <div style={{ padding: '2px 18px 12px' }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: DATASET_GRID,
                  gap: 8,
                  padding: '8px 0',
                  borderBottom: `1px solid ${token.colorBorderSecondary}`,
                  fontSize: 11.5,
                  color: token.colorTextTertiary
                }}
              >
                <span>{t('data.backupDetail.columnDataset')}</span>
                <span style={{ textAlign: 'right' }}>{t('data.backupDetail.columnEntities')}</span>
                <span style={{ textAlign: 'right' }}>{t('data.backupDetail.columnChunks')}</span>
                <span style={{ textAlign: 'right' }}>{t('data.backupDetail.columnStored')}</span>
                <span style={{ textAlign: 'right' }}>
                  {t('data.backupDetail.columnUncompressed')}
                </span>
              </div>
              {entry.manifest.datasets.map((dataset) => {
                const labelKey = datasetLabelKey(dataset.id)
                return (
                  <div
                    key={dataset.id}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: DATASET_GRID,
                      gap: 8,
                      padding: '9px 0',
                      borderBottom: `1px solid ${token.colorBorderSecondary}`,
                      fontSize: 12.5,
                      color: token.colorText
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {labelKey
                          ? t(labelKey as never)
                          : t('data.backupDetail.unknownDataset', { id: dataset.id })}
                      </div>
                      <div
                        style={{
                          marginTop: 1,
                          fontSize: 11,
                          color: token.colorTextTertiary
                        }}
                      >
                        {dataset.id}
                      </div>
                    </div>
                    <span style={{ textAlign: 'right', color: token.colorTextSecondary }}>
                      {formatCount(dataset.entities)}
                    </span>
                    <span style={{ textAlign: 'right', color: token.colorTextSecondary }}>
                      {formatCount(dataset.chunks)}
                    </span>
                    <span style={{ textAlign: 'right', color: token.colorTextSecondary }}>
                      {formatByteSize(dataset.bytesStored)}
                    </span>
                    <span style={{ textAlign: 'right', color: token.colorTextSecondary }}>
                      {formatByteSize(dataset.bytesUncompressed)}
                    </span>
                  </div>
                )
              })}
            </div>
          </SettingsSection>
        </>
      )}
    </>
  )
}

export default BackupDetailView
