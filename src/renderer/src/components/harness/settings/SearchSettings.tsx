/**
 * Settings -> "Web Search" page.
 *
 * - Two search engines (DeepSeek / Tavily), each with a brand icon, a status pill, a masked key
 *   (first 6 + last 6) and "Test / Configure"; there is no keyless default engine, so with nothing
 *   configured no engine is selected and the `web_search` tool is not offered to the model;
 * - Behavior toggle: request-body summary;
 * - The configure dialog only asks for the key (no request URL, no footer hint), and saves only
 *   after a successful test;
 * - Keys are stored only on this machine and encrypted; when "Models" already has a key for the
 *   same provider, show a reuse hint.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, App, Button, Input, Modal, Radio, Spin, Switch, Tag, theme } from '@renderer/ui'
import deepseekIcon from '@renderer/assets/brands/deepseek.png'
import tavilyIcon from '@renderer/assets/brands/tavily.png'
import { useTranslation } from '@renderer/i18n'
import {
  SettingsPageHeader,
  SettingsSection,
  SettingRow
} from '@renderer/components/system/settings/SettingsUI'
import { harnessApi, type SearchProviderId, type SearchSettingsView } from '../../../api/harness'

const PROVIDER_ICONS: Record<SearchProviderId, React.ReactNode> = {
  deepseek: <img src={deepseekIcon} alt="DeepSeek" style={{ width: 18, height: 18 }} />,
  tavily: <img src={tavilyIcon} alt="Tavily" style={{ width: 18, height: 18 }} />
}

/** Help link for each engine ("Get key") */
const PROVIDER_KEY_URLS: Record<SearchProviderId, string> = {
  deepseek: 'https://platform.deepseek.com',
  tavily: 'https://app.tavily.com'
}

const SearchSettings: React.FC = () => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [view, setView] = useState<SearchSettingsView | null>(null)
  const [loading, setLoading] = useState(true)
  const [testing, setTesting] = useState<SearchProviderId | null>(null)
  const [configProvider, setConfigProvider] = useState<SearchProviderId | null>(null)
  const [configKey, setConfigKey] = useState('')
  const [saving, setSaving] = useState(false)
  const { message: messageApi, modal: modalApi } = App.useApp()

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      setView(await harnessApi.harness.getSearchSettings())
    } catch (error) {
      messageApi.error(t('searchSettings.loadFailed', { reason: String(error) }))
      setView(null)
    } finally {
      setLoading(false)
    }
  }, [messageApi, t])

  useEffect(() => {
    void load()
  }, [load])

  const providerName = useCallback(
    (provider: SearchProviderId): string => {
      if (provider === 'deepseek') return t('searchSettings.deepseekName')
      return t('searchSettings.tavilyName')
    },
    [t]
  )

  const providerDesc = useCallback(
    (provider: SearchProviderId): string => {
      if (provider === 'deepseek') return t('searchSettings.deepseekDesc')
      return t('searchSettings.tavilyDesc')
    },
    [t]
  )

  const errorLabel = useCallback(
    (code: string | undefined): string => {
      if (!code) return t('searchSettings.saveFailed')
      const labels = t('searchSettings.errorLabels', { returnObjects: true }) as Record<
        string,
        string
      >
      return labels?.[code] ?? code
    },
    [t]
  )

  const runTest = useCallback(
    async (provider: SearchProviderId): Promise<boolean> => {
      setTesting(provider)
      try {
        const result = await harnessApi.harness.testSearchProvider(provider)
        if (result.ok) {
          messageApi.success(t('searchSettings.testSuccess', { ms: String(result.elapsedMs) }))
          return true
        }
        messageApi.error(t('searchSettings.testFailed', { reason: errorLabel(result.code) }))
        return false
      } catch (error) {
        messageApi.error(t('searchSettings.testFailed', { reason: String(error) }))
        return false
      } finally {
        setTesting(null)
      }
    },
    [errorLabel, messageApi, t]
  )

  const selectDefault = useCallback(
    async (provider: SearchProviderId): Promise<void> => {
      const state = view?.providers.find((item) => item.provider === provider)
      if (!state?.configured) {
        messageApi.info(t('searchSettings.notConfiguredHint'))
        setConfigProvider(provider)
        setConfigKey('')
        return
      }
      const result = await harnessApi.harness.setSearchDefault(provider).catch(() => null)
      if (!result?.ok) {
        messageApi.error(t('searchSettings.saveFailed'))
        return
      }
      messageApi.success(t('searchSettings.defaultChanged'))
      await load()
    },
    [load, messageApi, t, view]
  )

  const toggleContent = useCallback(
    async (includeContent: boolean): Promise<void> => {
      const previous = view
      if (view) setView({ ...view, includeContent })
      const result = await harnessApi.harness
        .setSearchBehaviors({ includeContent })
        .catch(() => null)
      if (!result?.ok) {
        setView(previous)
        messageApi.error(t('searchSettings.saveFailed'))
      }
    },
    [messageApi, t, view]
  )

  const handleSaveKey = useCallback(async (): Promise<void> => {
    if (!configProvider) return
    const key = configKey.trim()
    if (!key) {
      messageApi.error(t('searchSettings.keyEmpty'))
      return
    }
    if (/\s/.test(key)) {
      messageApi.error(t('searchSettings.keyInvalid'))
      return
    }
    setSaving(true)
    try {
      const saved = await harnessApi.harness.saveSearchProviderKey(configProvider, key)
      if (!saved.ok) {
        messageApi.error(errorLabel(saved.error))
        return
      }
      // Test immediately after saving; on failure revoke the key so no unusable config is left
      // behind
      const passed = await runTest(configProvider)
      if (!passed) {
        await harnessApi.harness.clearSearchProviderKey(configProvider).catch(() => null)
        await load()
        return
      }
      messageApi.success(t('searchSettings.saveSuccess'))
      // Saving the first key already selects it; this keeps an explicit switch in the flow
      await harnessApi.harness.setSearchDefault(configProvider).catch(() => null)
      setConfigProvider(null)
      setConfigKey('')
      await load()
    } catch (error) {
      messageApi.error(t('searchSettings.loadFailed', { reason: String(error) }))
    } finally {
      setSaving(false)
    }
  }, [configKey, configProvider, errorLabel, load, messageApi, runTest, t])

  const handleClear = useCallback(
    (provider: SearchProviderId): void => {
      modalApi.confirm({
        title: t('searchSettings.clearConfirmTitle', { name: providerName(provider) }),
        content: t('searchSettings.clearConfirmBody'),
        okText: t('searchSettings.clearKey'),
        okButtonProps: { danger: true },
        cancelText: t('searchSettings.cancel'),
        onOk: async () => {
          await harnessApi.harness.clearSearchProviderKey(provider).catch(() => null)
          messageApi.success(t('searchSettings.clearSuccess'))
          await load()
        }
      })
    },
    [load, messageApi, modalApi, providerName, t]
  )

  const providers = view?.providers ?? []
  const configUrl = configProvider ? PROVIDER_KEY_URLS[configProvider] : null

  const content = useMemo(() => {
    if (loading) {
      return (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '40px 0' }}>
          <Spin />
        </div>
      )
    }
    if (!view) return null
    return (
      <>
        {view.defaultProvider === null && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 14 }}
            message={t('searchSettings.noEngineTitle')}
            description={t('searchSettings.noEngineDesc')}
          />
        )}
        <SettingsSection
          title={t('searchSettings.sectionServices')}
          description={t('searchSettings.sectionServicesDesc')}
        >
          {providers.map((state) => {
            const isDefault = view.defaultProvider === state.provider
            return (
              <div
                key={state.provider}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: '13px 14px',
                  borderTop: `1px solid ${token.colorBorderSecondary}`
                }}
              >
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 9,
                    flex: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: token.colorFillQuaternary,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    color: token.colorTextSecondary
                  }}
                >
                  {PROVIDER_ICONS[state.provider]}
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: token.colorText }}>
                      {providerName(state.provider)}
                    </span>
                    {isDefault && <Tag color="default">{t('searchSettings.currentDefault')}</Tag>}
                    {state.configured ? (
                      <Tag color="success">{t('searchSettings.connected')}</Tag>
                    ) : (
                      <Tag color="warning">{t('searchSettings.notConfigured')}</Tag>
                    )}
                  </div>
                  <div
                    style={{
                      marginTop: 3,
                      fontSize: 11.3,
                      color: token.colorTextTertiary
                    }}
                  >
                    {providerDesc(state.provider)}
                  </div>
                  {!state.configured && state.canReuseModelKey && (
                    <div
                      style={{
                        marginTop: 4,
                        fontSize: 11.3,
                        color: token.colorWarning
                      }}
                    >
                      {t('searchSettings.reuseHint')}
                    </div>
                  )}
                </div>
                <div
                  style={{
                    marginLeft: 'auto',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flex: 'none'
                  }}
                >
                  {state.maskedKey && (
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: 6,
                        background: token.colorFillQuaternary,
                        border: `1px solid ${token.colorBorderSecondary}`,
                        fontFamily: 'ui-monospace, Consolas, monospace',
                        fontSize: 11,
                        color: token.colorTextSecondary,
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {state.maskedKey}
                    </span>
                  )}
                  <Button
                    size="small"
                    loading={testing === state.provider}
                    disabled={!state.configured}
                    onClick={() => void runTest(state.provider)}
                  >
                    {t('searchSettings.test')}
                  </Button>
                  {state.configured && (
                    <Button size="small" onClick={() => handleClear(state.provider)}>
                      {t('searchSettings.clearKey')}
                    </Button>
                  )}
                  <Button
                    size="small"
                    type={state.configured ? 'default' : 'primary'}
                    onClick={() => {
                      setConfigProvider(state.provider)
                      setConfigKey('')
                    }}
                  >
                    {t('searchSettings.configure')}
                  </Button>
                  <Radio checked={isDefault} onChange={() => void selectDefault(state.provider)} />
                </div>
              </div>
            )
          })}
        </SettingsSection>

        <SettingsSection
          title={t('searchSettings.sectionBehavior')}
          description={t('searchSettings.sectionBehaviorDesc')}
        >
          <SettingRow
            title={t('searchSettings.includeContent')}
            description={t('searchSettings.includeContentHint')}
            control={
              <Switch
                checked={view.includeContent}
                onChange={(checked) => void toggleContent(checked)}
              />
            }
          />
        </SettingsSection>
      </>
    )
  }, [
    handleClear,
    loading,
    messageApi,
    providerDesc,
    providerName,
    providers,
    runTest,
    selectDefault,
    t,
    testing,
    toggleContent,
    token,
    view
  ])

  return (
    <div>
      <SettingsPageHeader
        title={t('searchSettings.pageTitle')}
        description={t('searchSettings.pageDescription')}
      />
      {content}

      <Modal
        open={configProvider !== null}
        title={
          configProvider
            ? t('searchSettings.configTitle', { name: providerName(configProvider) })
            : ''
        }
        onCancel={() => {
          setConfigProvider(null)
          setConfigKey('')
        }}
        confirmLoading={saving}
        okText={t('searchSettings.saveAndTest')}
        cancelText={t('searchSettings.cancel')}
        onOk={() => void handleSaveKey()}
        destroyOnHidden
      >
        <div style={{ fontSize: 12.3, lineHeight: 1.6, color: token.colorTextSecondary }}>
          {t('searchSettings.configDesc')}
        </div>
        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 12, color: token.colorTextSecondary, marginBottom: 7 }}>
            {t('searchSettings.keyLabel')}
          </div>
          <Input.Password
            value={configKey}
            autoFocus
            placeholder={t('searchSettings.keyPlaceholder')}
            onChange={(event) => setConfigKey(event.target.value)}
            onPressEnter={() => void handleSaveKey()}
          />
          <div style={{ marginTop: 7, fontSize: 11.3, color: token.colorTextTertiary }}>
            {t('searchSettings.keyHelp', {
              link: t('searchSettings.keyHelpLink')
            })}
            {configUrl && (
              <a
                href={configUrl}
                target="_blank"
                rel="noreferrer"
                style={{ marginLeft: 4, color: token.colorLink }}
              >
                ↗
              </a>
            )}
          </div>
        </div>
      </Modal>
    </div>
  )
}

export default SearchSettings
