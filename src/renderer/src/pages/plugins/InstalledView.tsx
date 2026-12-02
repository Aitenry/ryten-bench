/**
 * Plugin hub -> Installed section (`/plugins/installed`).
 *
 * Lists the plugins installed on this machine and exposes the local management actions that do not
 * need the platform: install from a local package, enable/disable, per-plugin settings and the
 * detail page (which owns uninstall). Shared by both editions: a pristine build simply has no
 * Discover section next to it.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { App, Button, Empty, Input, Modal, Switch, theme } from 'antd'
import { useNavigate } from 'react-router-dom'
import {
  RiAddLine,
  RiCheckboxCircleLine,
  RiRefreshLine,
  RiSearchLine,
  RiSettings3Line
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { usePluginSettingsSections } from '@renderer/plugin-host/PluginHostContext'
import { PluginBoundary } from '@renderer/plugin-host/PluginBoundary'
import PluginIcon from '@renderer/components/system/PluginIcon'
import { SettingsPageHeader } from '@renderer/components/system/settings/SettingsUI'
import { pluginDetailPath, type PluginSectionDefinition } from '@renderer/navigation/pluginNav'
import type { PluginListEntry } from '@shared/plugin/types'

export interface InstalledViewProps {
  /** Active section definition (label/description come from the shared nav model). */
  readonly section: PluginSectionDefinition
}

const InstalledView: React.FC<InstalledViewProps> = ({ section }) => {
  const { token } = theme.useToken()
  const { message } = App.useApp()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const allSettingsSections = usePluginSettingsSections()

  const [entries, setEntries] = useState<PluginListEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [installing, setInstalling] = useState(false)
  const [switching, setSwitching] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [settingsPlugin, setSettingsPlugin] = useState<{ id: string; name: string } | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const list = await window.api.plugin.list()
      setEntries(Array.isArray(list) ? list : [])
    } catch (err) {
      console.error('[plugins] Failed to load list:', err)
      message.error(t('common.message.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [message, t])

  useEffect(() => {
    void refresh()
    const unsubscribe = window.api.plugin.onStateChanged(() => void refresh())
    return unsubscribe
  }, [refresh])

  const installLocal = useCallback(async (): Promise<void> => {
    if (installing) return
    setInstalling(true)
    try {
      const result = await window.api.plugin.installLocalFromDialog()
      // A canceled system chooser is not a failure.
      if (result.canceled) return
      if (!result.ok) {
        message.error(result.error || t('settings.plugins.installFail'))
        return
      }
      const name = result.name ?? result.id ?? ''
      message.success(
        result.upgraded
          ? t('settings.plugins.localUpgraded', { name })
          : t('settings.plugins.localInstalled', { name })
      )
      await refresh()
    } catch (err) {
      console.error('[plugins] Failed to install a local plugin:', err)
      message.error(t('settings.plugins.installFail'))
    } finally {
      setInstalling(false)
    }
  }, [installing, message, refresh, t])

  const toggle = useCallback(
    async (entry: PluginListEntry, enabled: boolean): Promise<void> => {
      setSwitching(entry.id)
      try {
        const list = await window.api.plugin.setEnabled(entry.id, enabled)
        setEntries(Array.isArray(list) ? list : [])
      } catch (err) {
        console.error('[plugins] Failed to change the enabled state:', err)
        message.error(t('settings.plugins.switchFail'))
      } finally {
        setSwitching(null)
      }
    },
    [message, t]
  )

  const sectionsOf = useCallback(
    (id: string) => allSettingsSections.filter((settings) => settings.pluginId === id),
    [allSettingsSections]
  )

  const normalizedQuery = query.trim().toLowerCase()
  const visible = useMemo(() => {
    if (!normalizedQuery) return entries
    return entries.filter((entry) =>
      [entry.name, entry.id, entry.description ?? '']
        .join(' ')
        .toLowerCase()
        .includes(normalizedQuery)
    )
  }, [entries, normalizedQuery])

  return (
    <div data-plugin-view="installed">
      <SettingsPageHeader
        title={t(section.labelKey as never)}
        description={t(section.descriptionKey as never)}
        extra={
          <>
            <Button
              icon={<RiRefreshLine size={14} />}
              onClick={() => void refresh()}
              title={t('common.action.refresh')}
            />
            <Button
              type="primary"
              icon={<RiAddLine size={14} />}
              loading={installing}
              onClick={() => void installLocal()}
            >
              {t('settings.plugins.installLocal')}
            </Button>
          </>
        }
      />

      <div style={{ marginTop: -8, fontSize: 11.5, color: token.colorTextTertiary }}>
        {t('settings.plugins.localInstallHint')}
      </div>

      <div style={{ marginTop: 18, maxWidth: 380 }}>
        <Input
          allowClear
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          prefix={<RiSearchLine size={14} style={{ color: token.colorTextTertiary }} />}
          placeholder={t('settings.plugins.searchPlaceholder')}
        />
      </div>

      {!loading && visible.length === 0 ? (
        <div style={{ marginTop: 40 }}>
          <Empty
            description={
              normalizedQuery ? t('settings.plugins.noMatch') : t('settings.plugins.noPlugins')
            }
          />
        </div>
      ) : (
        <div
          style={{
            marginTop: 18,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
            gap: 14
          }}
        >
          {visible.map((entry) => {
            const sections = sectionsOf(entry.id)
            return (
              <div
                key={entry.id}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  padding: 16,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: 12,
                  background: token.colorBgElevated,
                  cursor: 'pointer'
                }}
                onClick={() => navigate(pluginDetailPath('installed', entry.id))}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                  <PluginIcon id={entry.id} icon={entry.icon} iconName={entry.iconName} size={44} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span
                        style={{
                          fontSize: 14.5,
                          fontWeight: 600,
                          color: token.colorText,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        {entry.name}
                      </span>
                      <span
                        style={{
                          flexShrink: 0,
                          padding: '0 7px',
                          height: 20,
                          display: 'inline-flex',
                          alignItems: 'center',
                          borderRadius: 999,
                          background: token.colorFillSecondary,
                          color: token.colorTextTertiary,
                          fontSize: 10
                        }}
                      >
                        {t('settings.plugins.localOnlyBadge')}
                      </span>
                    </div>
                    <div style={{ marginTop: 6, fontSize: 10.5, color: token.colorTextTertiary }}>
                      {`v${entry.version}`}
                    </div>
                  </div>
                  <div onClick={(event) => event.stopPropagation()}>
                    <Switch
                      size="small"
                      checked={entry.enabled}
                      loading={switching === entry.id}
                      onChange={(checked) => void toggle(entry, checked)}
                    />
                  </div>
                </div>

                <div
                  style={{
                    marginTop: 12,
                    minHeight: 41,
                    fontSize: 12.5,
                    lineHeight: 1.65,
                    color: token.colorTextSecondary
                  }}
                >
                  {entry.description || t('settings.plugins.noDescription')}
                </div>

                <div
                  style={{
                    marginTop: 'auto',
                    paddingTop: 12,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 10
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      color: entry.enabled ? token.colorSuccess : token.colorTextTertiary
                    }}
                  >
                    {entry.enabled ? (
                      <>
                        <RiCheckboxCircleLine size={12} />
                        {t('common.state.enabled')}
                      </>
                    ) : (
                      t('common.state.disabled')
                    )}
                  </span>
                  {sections.length > 0 && (
                    <Button
                      size="small"
                      type="text"
                      style={{ marginLeft: 'auto', fontSize: 10.5 }}
                      icon={<RiSettings3Line size={13} />}
                      onClick={(event) => {
                        event.stopPropagation()
                        setSettingsPlugin({ id: entry.id, name: entry.name })
                      }}
                    >
                      {t('settings.plugins.pluginSettings')}
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* A single plugin's own settings page (modal) */}
      <Modal
        open={settingsPlugin !== null}
        onCancel={() => setSettingsPlugin(null)}
        footer={null}
        width={760}
        destroyOnHidden
        title={t('settings.plugins.pluginSettings')}
      >
        <div
          className="custom-scrollbar app-modal-scroll"
          style={{ maxHeight: '68vh', overflowY: 'auto' }}
        >
          {allSettingsSections
            .filter((settings) => settings.pluginId === settingsPlugin?.id)
            .map((settingsSection) => (
              <PluginBoundary
                key={settingsSection.tabKey}
                pluginId={settingsSection.pluginId}
                surface="settings"
              >
                <settingsSection.Component />
              </PluginBoundary>
            ))}
        </div>
      </Modal>
    </div>
  )
}

export default InstalledView
