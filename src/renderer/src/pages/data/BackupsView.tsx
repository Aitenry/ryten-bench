/**
 * Backups section of Settings -> System data: the encrypted local backup catalog.
 *
 * The list is read through `listBackups()`, which returns a union: valid entries carry the manifest
 * summary the UI renders, invalid entries only carry an error and are listed so a corrupted backup
 * is visible (and deletable) instead of breaking the whole page. Creating a backup uses the
 * main-process defaults; the renderer only waits and refreshes.
 *
 * "Run maintenance now" triggers one verify → retention → garbage-collection cycle (the same cycle
 * the background loop runs on unlock and daily). The button shows the cycle's progress and every
 * other action is disabled while it runs.
 */
import React, { useCallback, useEffect, useState } from 'react'
import { App, Alert, Button, Empty, Popconfirm, Skeleton, Tag, Tooltip, theme } from '@renderer/ui'
import {
  RiAddLine,
  RiArchiveStackLine,
  RiDeleteBin6Line,
  RiErrorWarningLine,
  RiLoopRightLine,
  RiPushpin2Line,
  RiPushpinLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type { DataSectionId } from '@renderer/navigation/dataNav'
import type {
  BackupInvalidEntryDto,
  BackupListEntryDto,
  BackupMaintenanceStateDto,
  BackupValidEntryDto,
  DataPlatformFailure
} from '@shared/data-platform/api'
import {
  SettingsPageHeader,
  SettingsSection
} from '@renderer/components/system/settings/SettingsUI'
import { DataFailureAlert } from './DataFailureAlert'
import EmbeddedDataHeader from './EmbeddedDataHeader'
import { failureFromError } from './errors'
import { formatByteSize, formatDateTime } from './format'
import { useDataResource } from './useDataResource'

/** Total entity payload count of one valid backup. */
function totalEntities(entry: BackupValidEntryDto): number {
  return entry.manifest.datasets.reduce((sum, dataset) => sum + dataset.entities, 0)
}

/** One readable backup row: when it was created, what it contains and how much it occupies. */
const BackupCard: React.FC<{
  entry: BackupValidEntryDto
  disabled: boolean
  onOpen: (id: string) => void
  onPin: (id: string, pinned: boolean) => void
  onDelete: (id: string) => void
}> = ({ entry, disabled, onOpen, onPin, onDelete }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { manifest } = entry
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '13px 16px',
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 12,
        background: token.colorBgContainer
      }}
    >
      <span
        style={{
          width: 34,
          height: 34,
          flexShrink: 0,
          borderRadius: 10,
          background: token.colorFillSecondary,
          color: token.colorTextSecondary,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        <RiArchiveStackLine size={17} />
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13.5, fontWeight: 600, color: token.colorText }}>
            {formatDateTime(manifest.createdAt)}
          </span>
          {entry.pinned && (
            <Tag color="gold" style={{ marginInlineEnd: 0 }}>
              {t('data.backups.pinned')}
            </Tag>
          )}
          {entry.registeredToAccount !== null && (
            <Tag
              color={entry.registeredToAccount ? 'green' : undefined}
              style={{ marginInlineEnd: 0 }}
            >
              {t(
                entry.registeredToAccount
                  ? 'data.backups.registeredToAccount'
                  : 'data.backups.localOnly'
              )}
            </Tag>
          )}
        </div>
        <div
          style={{
            marginTop: 4,
            fontSize: 12,
            color: token.colorTextTertiary,
            display: 'flex',
            columnGap: 12,
            rowGap: 2,
            flexWrap: 'wrap'
          }}
        >
          <span>{t('data.backups.entryDatasets', { count: manifest.datasets.length })}</span>
          <span>{t('data.backups.entryEntities', { count: totalEntities(entry) })}</span>
          <span>{t('data.backups.entryStored', { size: formatByteSize(manifest.totalStoredBytes) })}</span>
          <span>
            {t('data.backups.entryUncompressed', {
              size: formatByteSize(manifest.totalUncompressedBytes)
            })}
          </span>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        <Button size="small" disabled={disabled} onClick={() => onOpen(entry.id)}>
          {t('data.backups.view')}
        </Button>
        <Popconfirm
          title={
            entry.pinned
              ? t('data.backups.unpinConfirmTitle')
              : t('data.backups.pinConfirmTitle')
          }
          description={
            entry.pinned ? t('data.backups.unpinConfirmBody') : t('data.backups.pinConfirmBody')
          }
          okText={entry.pinned ? t('data.backups.unpin') : t('data.backups.pin')}
          cancelText={t('data.common.cancel')}
          disabled={disabled}
          onConfirm={() => onPin(entry.id, !entry.pinned)}
        >
          <Button
            size="small"
            disabled={disabled}
            icon={entry.pinned ? <RiPushpin2Line size={13} /> : <RiPushpinLine size={13} />}
          >
            {entry.pinned ? t('data.backups.unpin') : t('data.backups.pin')}
          </Button>
        </Popconfirm>
        <Popconfirm
          title={t('data.backups.deleteConfirmTitle')}
          description={t('data.backups.deleteConfirmBody')}
          okText={t('data.common.delete')}
          cancelText={t('data.common.cancel')}
          okButtonProps={{ danger: true }}
          disabled={disabled}
          onConfirm={() => onDelete(entry.id)}
        >
          <Button size="small" danger disabled={disabled} icon={<RiDeleteBin6Line size={13} />}>
            {t('data.common.delete')}
          </Button>
        </Popconfirm>
      </div>
    </div>
  )
}

/** One unreadable backup directory: report it and still allow deleting it. */
const InvalidBackupCard: React.FC<{
  entry: BackupInvalidEntryDto
  disabled: boolean
  onDelete: (id: string) => void
}> = ({ entry, disabled, onDelete }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 12,
        padding: '13px 16px',
        border: `1px solid ${token.colorErrorBorder}`,
        borderRadius: 12,
        background: token.colorErrorBg
      }}
    >
      <span style={{ color: token.colorError, display: 'flex', flexShrink: 0, paddingTop: 2 }}>
        <RiErrorWarningLine size={17} />
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: 600, color: token.colorText }}>
          {t('data.backups.invalidTitle')}
        </div>
        <div style={{ marginTop: 3, fontSize: 12, color: token.colorTextSecondary }}>
          {t('data.backups.invalidBody', { id: entry.id })}
        </div>
        <div
          style={{
            marginTop: 3,
            fontSize: 11.5,
            color: token.colorTextTertiary,
            wordBreak: 'break-all'
          }}
        >
          {entry.error.code}: {entry.error.message}
        </div>
      </div>
      <Popconfirm
        title={t('data.backups.deleteConfirmTitle')}
        description={t('data.backups.deleteConfirmBody')}
        okText={t('data.common.delete')}
        cancelText={t('data.common.cancel')}
        okButtonProps={{ danger: true }}
        disabled={disabled}
        onConfirm={() => onDelete(entry.id)}
      >
        <Button size="small" danger disabled={disabled} icon={<RiDeleteBin6Line size={13} />}>
          {t('data.common.delete')}
        </Button>
      </Popconfirm>
    </div>
  )
}

const BackupsView: React.FC<{
  /** Rendered inside the System data panel: the panel owns the page header and tabs. */
  embedded?: boolean
  /** Panel-owned leading control of the toolbar row (the section switcher). */
  toolbar?: React.ReactNode
  /** Open one backup's detail inside the same panel. */
  onOpenBackup: (backupId: string) => void
  /** Switch the panel to another section (the vault unlock action). */
  onOpenSection: (section: DataSectionId) => void
}> = ({ embedded = false, toolbar, onOpenBackup, onOpenSection }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { message } = App.useApp()

  const load = useCallback(() => window.api.dataPlatform.listBackups(), [])
  const list = useDataResource<BackupListEntryDto[]>(load)
  /**
   * Maintenance status. Read even while locked (it is runtime metadata and reports a stopped job),
   * so a cycle that is already running when the page opens disables the action.
   */
  const maintenance = useDataResource<BackupMaintenanceStateDto>(
    useCallback(() => window.api.dataPlatform.getBackupMaintenanceState(), [])
  )
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [maintenanceRunning, setMaintenanceRunning] = useState(false)
  const [maintenanceError, setMaintenanceError] = useState<string | null>(null)
  const [actionFailure, setActionFailure] = useState<DataPlatformFailure | null>(null)

  const failureCode = list.failure?.code
  const locked = failureCode === 'vault-locked'
  /** A profile with neither a vault nor a provisionable data key: point the user at the Vault page. */
  const uninitialized = failureCode === 'vault-uninitialized'
  const gated = locked || uninitialized
  const entries = list.data ?? []
  /** Backups confirmed to be visible on the account (unknown/local-only entries are not counted). */
  const registeredCount = entries.reduce(
    (count, entry) => (entry.valid && entry.registeredToAccount === true ? count + 1 : count),
    0
  )
  // A cycle started earlier (for example the one that runs on unlock) is reported by the status
  // channel; a cycle started from this page is tracked locally until its IPC call resolves.
  const running = maintenanceRunning || maintenance.data?.running === true
  const disabled = creating || busy || running

  const maintenanceIsRunning = maintenance.data?.running === true
  const maintenanceReload = maintenance.reload
  // Poll while a background cycle is in flight so the action re-enables when it finishes: there is
  // no push channel for the maintenance state, and the page may open while the unlock cycle runs.
  useEffect(() => {
    if (!maintenanceIsRunning) return undefined
    const timer = setInterval(() => maintenanceReload(), 2_000)
    return (): void => clearInterval(timer)
  }, [maintenanceIsRunning, maintenanceReload])

  const handleCreate = useCallback(async (): Promise<void> => {
    setCreating(true)
    setActionFailure(null)
    try {
      const result = await window.api.dataPlatform.createBackup()
      if (result.ok) {
        message.success(
          t('data.backups.created', { time: formatDateTime(result.data.backup.createdAt) })
        )
        list.reload()
      } else {
        setActionFailure(result)
      }
    } catch (error) {
      setActionFailure(failureFromError(error))
    } finally {
      setCreating(false)
    }
  }, [list, message, t])

  const handlePin = useCallback(
    async (id: string, pinned: boolean): Promise<void> => {
      setBusy(true)
      setActionFailure(null)
      try {
        const result = await window.api.dataPlatform.pinBackup({ id, pinned })
        if (result.ok) {
          message.success(
            t(pinned ? 'data.backups.pinSucceeded' : 'data.backups.unpinSucceeded')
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
          message.success(t('data.backups.deleteSucceeded'))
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

  const handleRunMaintenance = useCallback(async (): Promise<void> => {
    if (maintenanceRunning) return
    setMaintenanceRunning(true)
    setMaintenanceError(null)
    setActionFailure(null)
    try {
      const result = await window.api.dataPlatform.runBackupMaintenance()
      if (result.ok) {
        const last = result.data.lastResult
        if (result.data.lastError) {
          // The cycle itself failed (the IPC call succeeded): show the English diagnostic inline.
          setMaintenanceError(result.data.lastError)
        } else {
          message.success(
            t('data.backups.maintenanceCompleted', {
              verified: String(last?.verified ?? 0),
              deleted: String(last?.deleted ?? 0),
              size: formatByteSize(last?.freedBytes ?? 0)
            })
          )
        }
        list.reload()
        maintenance.reload()
      } else {
        setActionFailure(result)
      }
    } catch (error) {
      setActionFailure(failureFromError(error))
    } finally {
      setMaintenanceRunning(false)
    }
  }, [list, maintenance, maintenanceRunning, message, t])

  /**
   * Page actions: one primary action plus a single icon-only maintenance shortcut.
   *
   * The catalog refreshes on mount and after every action, so the old explicit "refresh" button was
   * redundant; maintenance runs by itself on unlock and daily, so its manual trigger does not need
   * a label next to the primary action.
   */
  const headerActions = (
    <>
      <Tooltip title={t('data.backups.runMaintenance')}>
        <Button
          icon={<RiLoopRightLine size={14} />}
          aria-label={t('data.backups.runMaintenance')}
          loading={maintenanceRunning}
          disabled={gated || busy || running}
          onClick={() => void handleRunMaintenance()}
        />
      </Tooltip>
      <Button
        type="primary"
        icon={<RiAddLine size={14} />}
        loading={creating}
        disabled={gated || busy || running}
        onClick={() => void handleCreate()}
      >
        {t('data.backups.create')}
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
          title={t('data.sections.backups.label')}
          description={t('data.sections.backups.description')}
          extra={headerActions}
        />
      )}

      {creating && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 14 }}
          title={t('data.backups.creating')}
        />
      )}

      {running && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 14 }}
          title={t('data.backups.maintenanceRunningHint')}
        />
      )}

      {maintenanceError && (
        <Alert
          type="warning"
          showIcon
          closable
          style={{ marginBottom: 14 }}
          title={t('data.backups.maintenanceFailed')}
          description={maintenanceError}
          onClose={() => setMaintenanceError(null)}
        />
      )}

      <DataFailureAlert
        failure={actionFailure}
        onRetry={actionFailure ? list.reload : undefined}
      />
      <DataFailureAlert
        failure={list.failure}
        onRetry={gated ? undefined : list.reload}
        action={
          gated ? (
            <Button size="small" type="primary" onClick={() => onOpenSection('vault')}>
              {uninitialized
                ? t('data.overview.vaultActionUninitialized')
                : t('data.backups.lockedAction')}
            </Button>
          ) : undefined
        }
      />

      {registeredCount > 0 && (
        <div style={{ marginBottom: 10, fontSize: 12, color: token.colorTextTertiary }}>
          {t('data.backups.registeredSummary', { count: registeredCount })}
        </div>
      )}

      {list.loading && !list.data ? (
        <Skeleton active paragraph={{ rows: 5 }} />
      ) : entries.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {entries.map((entry) =>
            entry.valid ? (
              <BackupCard
                key={entry.id}
                entry={entry}
                disabled={disabled}
                onOpen={onOpenBackup}
                onPin={(id, pinned) => void handlePin(id, pinned)}
                onDelete={(id) => void handleDelete(id)}
              />
            ) : (
              <InvalidBackupCard
                key={entry.id}
                entry={entry}
                disabled={disabled}
                onDelete={(id) => void handleDelete(id)}
              />
            )
          )}
        </div>
      ) : (
        !list.failure && (
          <SettingsSection>
            <div style={{ padding: '48px 24px' }}>
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <div style={{ color: token.colorTextSecondary, fontSize: 12.8 }}>
                    <div style={{ color: token.colorText, fontSize: 13.5, marginBottom: 6 }}>
                      {t('data.backups.empty')}
                    </div>
                    {t('data.backups.emptyHint')}
                  </div>
                }
              >
              </Empty>
            </div>
          </SettingsSection>
        )
      )}
    </>
  )
}

export default BackupsView
