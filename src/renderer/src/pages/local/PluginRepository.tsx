import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { App, Button, Empty, Input, Modal, Switch, theme } from 'antd'
import { useNavigate } from 'react-router-dom'
import {
  RiAddLine,
  RiCheckboxCircleLine,
  RiHammerLine,
  RiRefreshLine,
  RiSearchLine,
  RiSettings3Line
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { usePluginSettingsSections } from '@renderer/plugin-host/PluginHostContext'
import { PluginBoundary } from '@renderer/plugin-host/PluginBoundary'
import PluginIcon from '@renderer/components/system/PluginIcon'
import WorkshopSettings from '@renderer/components/harness/settings/WorkshopSettings'
import {
  subscribeWorkshopModalRequest,
  takeWorkshopModalRequest
} from '@renderer/components/harness/workshop/workshop-modal-request'
import type { PluginListEntry } from '@shared/plugin/types'

/**
 * Plugin repository page of the **pristine edition** (route `/plugins`).
 *
 * The cloud edition shows the platform catalog merged with local installs; a pristine build has no
 * platform at all, so this page manages only what is installed on this machine:
 * install from a local folder/zip, enable/disable, per-plugin settings, the plugin workshop and the
 * detail page (uninstall). It deliberately imports no `@renderer/lattice/**` module.
 */
const LocalPluginRepository: React.FC = () => {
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
  const [workshopOpen, setWorkshopOpen] = useState(false)
  const [workshopDraftPending, setWorkshopDraftPending] = useState<string | null>(null)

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

  /**
   * Clicking a plugin row in the assistant sidebar requests "navigate to /plugins, open the plugin
   * workshop and expand this draft" (the request is staged module-level because the page may not be
   * mounted when the click happens).
   */
  useEffect(() => {
    const apply = (request: { draftId?: string } | null): void => {
      if (!request) return
      setWorkshopOpen(true)
      if (request.draftId) setWorkshopDraftPending(request.draftId)
    }
    apply(takeWorkshopModalRequest())
    return subscribeWorkshopModalRequest(() => apply(takeWorkshopModalRequest()))
  }, [])

  useEffect(() => {
    if (!workshopOpen || !workshopDraftPending) return
    const id = workshopDraftPending
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('workshop-open-draft', { detail: { id } }))
      setWorkshopDraftPending(null)
    }, 80)
    return () => window.clearTimeout(timer)
  }, [workshopOpen, workshopDraftPending])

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
    (id: string) => allSettingsSections.filter((section) => section.pluginId === id),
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

  const openDetail = (id: string): void => {
    navigate(`/plugins/${id}`)
  }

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
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap'
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 19, fontWeight: 650, color: token.colorText }}>
            {t('shell.nav.pluginRepo')}
          </div>
          <div style={{ marginTop: 5, fontSize: 12.5, color: token.colorTextSecondary }}>
            {t('settings.plugins.localPageDescription')}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button icon={<RiHammerLine size={14} />} onClick={() => setWorkshopOpen(true)}>
            {t('settings.plugins.viewWorkshop')}
          </Button>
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
        </div>
      </div>

      <div style={{ marginTop: 6, fontSize: 11.5, color: token.colorTextTertiary }}>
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
            description={normalizedQuery ? t('settings.plugins.noMatch') : t('settings.plugins.noPlugins')}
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
                onClick={() => openDetail(entry.id)}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                  <PluginIcon
                    id={entry.id}
                    icon={entry.icon}
                    iconName={entry.iconName}
                    size={44}
                  />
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
                    <div
                      style={{
                        marginTop: 6,
                        fontSize: 10.5,
                        color: token.colorTextTertiary
                      }}
                    >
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

      {/* The plugin workshop (drafts / build / install) is a local feature: keep it reachable here */}
      <Modal
        open={workshopOpen}
        onCancel={() => setWorkshopOpen(false)}
        footer={null}
        width={960}
        destroyOnHidden
        title={t('settings.plugins.workshopTitle')}
      >
        <div
          className="custom-scrollbar app-modal-scroll"
          style={{ maxHeight: '72vh', overflowY: 'auto' }}
        >
          <WorkshopSettings embedded />
        </div>
      </Modal>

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
            .filter((section) => section.pluginId === settingsPlugin?.id)
            .map((section) => (
              <PluginBoundary key={section.tabKey} pluginId={section.pluginId} surface="settings">
                <section.Component />
              </PluginBoundary>
            ))}
        </div>
      </Modal>
    </div>
  )
}

export default LocalPluginRepository
