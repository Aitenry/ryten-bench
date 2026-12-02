import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { App, Button, Checkbox, Modal, Switch, theme } from 'antd'
import { useNavigate, useParams } from 'react-router-dom'
import {
  RiArrowLeftLine,
  RiDeleteBin6Line,
  RiExternalLinkLine,
  RiInformationLine,
  RiSettings3Line
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import {
  usePluginRoutes,
  usePluginSettingsSections
} from '@renderer/plugin-host/PluginHostContext'
import { PluginBoundary } from '@renderer/plugin-host/PluginBoundary'
import PluginIcon from '@renderer/components/system/PluginIcon'
import { setWindowTitleSource } from '@renderer/window-title'
import {
  DEFAULT_PLUGIN_SECTION,
  pluginSectionHasDetail,
  pluginSectionPath
} from '@renderer/navigation/pluginNav'
import type { PluginDetailPageProps } from '../../cloud/contract'
import type { PluginListEntry } from '@shared/plugin/types'

/**
 * Plugin detail page of the **pristine edition** (`/plugins/installed/:pluginId`).
 *
 * Only local capabilities: runtime state, enable/disable, open the plugin page, the plugin's own
 * settings, and uninstall (optionally purging its data). Versions/publishing/source downloads are
 * cloud features provided by the connected edition's page instead.
 *
 * The detail is a single component parameterised by the L2 section that opened it; a pristine build
 * only exposes the Installed section, so the back link always points there.
 */
const LocalPluginDetail: React.FC<PluginDetailPageProps> = ({ section }) => {
  const { pluginId = '' } = useParams<{ pluginId: string }>()
  const { token } = theme.useToken()
  const { message } = App.useApp()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const routes = usePluginRoutes()
  const allSettingsSections = usePluginSettingsSections()
  /** Section list this detail belongs to (Workshop has no detail route; fall back to Installed). */
  const backPath = pluginSectionPath(
    pluginSectionHasDetail(section) ? section : DEFAULT_PLUGIN_SECTION
  )

  const [entry, setEntry] = useState<PluginListEntry | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [uninstallOpen, setUninstallOpen] = useState(false)
  const [purgeData, setPurgeData] = useState(false)
  const [uninstalling, setUninstalling] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      const list = await window.api.plugin.list()
      setEntry(list.find((item) => item.id === pluginId) ?? null)
    } catch (err) {
      console.error('[plugins] Failed to load plugin details:', err)
    } finally {
      setLoading(false)
    }
  }, [pluginId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setWindowTitleSource('plugin', entry?.name ?? pluginId)
    return () => setWindowTitleSource('plugin', '')
  }, [entry?.name, pluginId])

  const route = useMemo(
    () => routes.find((registered) => registered.pluginId === pluginId),
    [pluginId, routes]
  )
  const settingsSections = useMemo(
    () => allSettingsSections.filter((section) => section.pluginId === pluginId),
    [allSettingsSections, pluginId]
  )
  const canPurgePluginData = Boolean(entry?.purgeLabel)

  const toggle = useCallback(async (): Promise<void> => {
    if (!entry || busy) return
    setBusy(true)
    try {
      const list = await window.api.plugin.setEnabled(entry.id, !entry.enabled)
      setEntry(list.find((item) => item.id === entry.id) ?? null)
    } catch (err) {
      console.error('[plugins] Failed to change the enabled state:', err)
      message.error(t('settings.plugins.switchFail'))
    } finally {
      setBusy(false)
    }
  }, [busy, entry, message, t])

  const openUninstall = useCallback((): void => {
    setPurgeData(false)
    setUninstallOpen(true)
  }, [])

  const confirmUninstall = useCallback(async (): Promise<void> => {
    if (!entry || uninstalling) return
    setUninstalling(true)
    try {
      await window.api.plugin.uninstall(entry.id, purgeData && canPurgePluginData)
      message.success(
        purgeData && canPurgePluginData
          ? t('settings.plugins.uninstallDone')
          : t('settings.plugins.uninstallKeptData')
      )
      setUninstallOpen(false)
      navigate(pluginSectionPath('installed'))
    } catch (err) {
      console.error('[plugins] Failed to uninstall:', err)
      message.error(t('settings.plugins.uninstallFail'))
    } finally {
      setUninstalling(false)
    }
  }, [canPurgePluginData, entry, message, navigate, purgeData, t, uninstalling])

  if (!loading && !entry) {
    return (
      <div
        className="h-full flex-1 flex"
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          background: token.colorBgContainer,
          borderTopLeftRadius: token.borderRadiusLG
        }}
      >
        <div style={{ fontSize: 13, color: token.colorTextSecondary }}>
          {t('settings.plugins.pluginNotFound')}
        </div>
      </div>
    )
  }

  if (!entry) {
    return (
      <div
        className="h-full flex-1"
        style={{ background: token.colorBgContainer, borderTopLeftRadius: token.borderRadiusLG }}
      />
    )
  }

  const infoRow = (label: string, value: React.ReactNode): React.ReactNode => (
    <div
      key={label}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        padding: '9px 0',
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
        fontSize: 12
      }}
    >
      <span style={{ color: token.colorTextTertiary, flexShrink: 0 }}>{label}</span>
      <span
        style={{
          color: token.colorTextSecondary,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          textAlign: 'right'
        }}
      >
        {value}
      </span>
    </div>
  )

  const actionRow = (
    icon: React.ReactNode,
    title: string,
    description: string,
    onClick?: () => void,
    disabled = false,
    danger = false
  ): React.ReactNode => (
    <button
      key={title}
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        width: '100%',
        padding: '11px 12px',
        border: 'none',
        borderRadius: 10,
        background: 'transparent',
        color: danger ? token.colorError : token.colorText,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        textAlign: 'left'
      }}
    >
      <span style={{ display: 'inline-flex', flexShrink: 0 }}>{icon}</span>
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 12.5, fontWeight: 550 }}>{title}</span>
        <span
          style={{
            display: 'block',
            marginTop: 1,
            fontSize: 11,
            color: token.colorTextTertiary
          }}
        >
          {description}
        </span>
      </span>
    </button>
  )

  return (
    <div
      className="h-full flex-1 overflow-y-auto custom-scrollbar"
      style={{
        boxSizing: 'border-box',
        padding: '22px 26px',
        background: token.colorBgContainer,
        borderTopLeftRadius: token.borderRadiusLG
      }}
    >
      <Button
        type="text"
        size="small"
        icon={<RiArrowLeftLine size={14} />}
        onClick={() => navigate(backPath)}
        style={{ marginBottom: 12, paddingLeft: 0 }}
      >
        {t('settings.plugins.backToRepo')}
      </Button>

      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16 }}>
        <PluginIcon id={entry.id} icon={entry.icon} iconName={entry.iconName} size={54} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 19, fontWeight: 650, color: token.colorText }}>
              {entry.name}
            </span>
            <span
              style={{
                padding: '0 8px',
                height: 20,
                display: 'inline-flex',
                alignItems: 'center',
                borderRadius: 999,
                background: token.colorFillSecondary,
                color: token.colorTextTertiary,
                fontSize: 10
              }}
            >
              {`v${entry.version}`}
            </span>
            <span
              style={{
                padding: '0 8px',
                height: 20,
                display: 'inline-flex',
                alignItems: 'center',
                borderRadius: 999,
                background: token.colorFillQuaternary,
                color: entry.enabled ? token.colorSuccess : token.colorTextTertiary,
                fontSize: 10
              }}
            >
              {entry.enabled ? t('common.state.enabled') : t('common.state.disabled')}
            </span>
          </div>
          <div
            style={{
              marginTop: 6,
              fontSize: 12.5,
              lineHeight: 1.7,
              color: token.colorTextSecondary
            }}
          >
            {entry.description || t('settings.plugins.noDescription')}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
          <span style={{ fontSize: 11.5, color: token.colorTextTertiary }}>
            {t('settings.plugins.enable')}
          </span>
          <Switch checked={entry.enabled} loading={busy} onChange={() => void toggle()} />
        </div>
      </div>

      <div
        style={{
          marginTop: 22,
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.4fr) minmax(260px, 0.8fr)',
          gap: 20
        }}
      >
        <div
          style={{
            padding: 16,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 12,
            background: token.colorBgElevated
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginBottom: 8,
              fontSize: 12.5,
              fontWeight: 600,
              color: token.colorText
            }}
          >
            <RiInformationLine size={14} />
            {t('settings.plugins.pluginInfo')}
          </div>
          {infoRow(t('settings.plugins.version'), entry.version)}
          {infoRow('ID', entry.id)}
          {infoRow(
            t('settings.plugins.pluginRuntime'),
            entry.state === 'error'
              ? t('settings.plugins.loadFailed')
              : entry.enabled
                ? t('common.state.enabled')
                : t('common.state.disabled')
          )}
          {entry.entry?.renderer && infoRow(t('settings.plugins.entry'), entry.entry.renderer)}
        </div>

        <div
          style={{
            padding: 10,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 12,
            background: token.colorBgElevated
          }}
        >
          <div
            style={{
              padding: '4px 8px 8px',
              fontSize: 12.5,
              fontWeight: 600,
              color: token.colorText
            }}
          >
            {t('settings.plugins.pluginActions')}
          </div>
          {route
            ? actionRow(
                <RiExternalLinkLine size={15} />,
                t('settings.plugins.openPage'),
                route.path,
                () => navigate(route.path)
              )
            : actionRow(
                <RiExternalLinkLine size={15} />,
                t('settings.plugins.openPage'),
                t('settings.plugins.noPage'),
                undefined,
                true
              )}
          {settingsSections.length > 0
            ? actionRow(
                <RiSettings3Line size={15} />,
                t('settings.plugins.pluginSettings'),
                t('settings.plugins.pluginSettingsDescription'),
                () => setSettingsOpen(true)
              )
            : null}
          {actionRow(
            <RiDeleteBin6Line size={15} />,
            t('settings.plugins.uninstall'),
            t('settings.plugins.uninstallBody'),
            openUninstall,
            false,
            true
          )}
        </div>
      </div>

      {/* The plugin's own settings page (modal) */}
      <Modal
        open={settingsOpen}
        onCancel={() => setSettingsOpen(false)}
        footer={null}
        width={760}
        destroyOnHidden
        title={t('settings.plugins.pluginSettings')}
      >
        <div
          className="custom-scrollbar app-modal-scroll"
          style={{ maxHeight: '68vh', overflowY: 'auto' }}
        >
          {settingsSections.map((section) => (
            <PluginBoundary key={section.tabKey} pluginId={section.pluginId} surface="settings">
              <section.Component />
            </PluginBoundary>
          ))}
        </div>
      </Modal>

      {/* Uninstall confirmation: code and data are separate (unchecked by default = keep data) */}
      <Modal
        open={uninstallOpen}
        title={t('settings.plugins.uninstallTitle', { name: entry.name })}
        okText={t('settings.plugins.uninstallConfirm')}
        cancelText={t('common.action.cancel')}
        okButtonProps={{ danger: true }}
        confirmLoading={uninstalling}
        onOk={() => void confirmUninstall()}
        onCancel={() => {
          if (!uninstalling) setUninstallOpen(false)
        }}
        width={460}
        destroyOnHidden
      >
        <div style={{ fontSize: 12.5, color: token.colorTextSecondary, lineHeight: 1.7 }}>
          {t('settings.plugins.uninstallBody')}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 16, alignItems: 'flex-start' }}>
          <Checkbox
            checked={purgeData}
            disabled={!canPurgePluginData}
            onChange={(event) => setPurgeData(event.target.checked)}
            style={{ marginTop: 1 }}
          />
          <div
            style={{
              cursor: canPurgePluginData ? 'pointer' : 'not-allowed',
              userSelect: 'none',
              opacity: canPurgePluginData ? 1 : 0.6
            }}
            onClick={() => canPurgePluginData && setPurgeData((value) => !value)}
          >
            <div style={{ fontSize: 13, color: token.colorText }}>
              {canPurgePluginData
                ? t('settings.plugins.purgeCheckbox')
                : t('settings.plugins.purgeUnavailable')}
            </div>
            <div style={{ marginTop: 3, fontSize: 11.5, color: token.colorTextTertiary }}>
              {canPurgePluginData ? t('settings.plugins.purgeDetail') : t('settings.plugins.purgeUnavailableDetail')}
            </div>
          </div>
        </div>
      </Modal>
    </div>
  )
}

export default LocalPluginDetail
