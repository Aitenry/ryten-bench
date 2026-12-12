import React, { useState, useEffect, useCallback } from 'react'
import { InputNumber, Switch, Select, Button, Space, Modal } from '@renderer/ui'
import { SyncOutlined } from '@ant-design/icons'
import { useMessage } from '@renderer/hooks/useMessage'
import type { SystemSettings, GraphSettings as GraphSettingsType } from '@renderer/types/settings'
import type { ProviderOption } from '@renderer/types/components'
import { isEmbeddingProvider, getProviderDisplayName } from '@renderer/utils/providerMeta'
import { useTranslation } from '@renderer/i18n'
import {
  SettingsPageHeader,
  SettingsSection,
  SettingRow
} from '@renderer/components/system/settings/SettingsUI'

interface EmbeddingIndexStatus {
  configured: boolean
  model: string | null
  modelKey: string | null
  error: string | null
  rebuilding: boolean
  stats: {
    documents: number
    indexedDocuments: number
    skippedDocuments: number
    failedDocuments: number
    chunks: number
    embeddedChunks: number
    cachedEmbeddings: number
  }
  entities: {
    entities: number
    indexedEntities: number
  }
  runtime: {
    queueLength: number
    running: boolean
    lastError: string | null
    lastRunAt: string | null
  }
}

const GraphSettings: React.FC = () => {
  const { viewMessage } = useMessage()
  const { t } = useTranslation()

  const [settings, setSettings] = useState<SystemSettings | null>(null)
  const [providers, setProviders] = useState<ProviderOption[]>([])
  const [embeddingProviders, setEmbeddingProviders] = useState<ProviderOption[]>([])
  const [indexStatus, setIndexStatus] = useState<EmbeddingIndexStatus | null>(null)

  const loadSettings = useCallback(async () => {
    const msgKey = 'graph-settings-load'
    try {
      const [result, providerList] = await Promise.all([
        window.api.systemSettings.getAll(),
        window.api.providers.getEnabled()
      ])
      setSettings(result)
      const allProviders = providerList as ProviderOption[]
      setProviders(allProviders.filter((p) => !isEmbeddingProvider(p)))
      setEmbeddingProviders(allProviders.filter((p) => isEmbeddingProvider(p)))
    } catch (error) {
      viewMessage(
        msgKey,
        'error',
        t('common.message.loadFailedWithReason', { reason: String(error) })
      )
    }
  }, [viewMessage, t])

  const loadIndexStatus = useCallback(async () => {
    try {
      const status = (await window.api.system.invoke(
        'notes:embedding-index-status'
      )) as EmbeddingIndexStatus
      setIndexStatus(status)
    } catch (error) {
      console.error('Failed to load embedding index status:', error)
    }
  }, [])

  useEffect(() => {
    loadSettings().then()
    loadIndexStatus().then()
  }, [loadSettings, loadIndexStatus])

  // Poll the counters while the page is open. Entity indexing runs in the background without a
  // "running" flag in the document runtime, so a slow [6s] poll keeps coverage readable; a rebuild
  // or a queued document job switches to the faster [2.5s] cadence.
  useEffect(() => {
    if (!indexStatus?.configured) return
    const busy =
      indexStatus.rebuilding || indexStatus.runtime.running || indexStatus.runtime.queueLength > 0
    const timer = setInterval(
      () => {
        loadIndexStatus().then()
      },
      busy ? 2500 : 6000
    )
    return () => clearInterval(timer)
  }, [
    indexStatus?.configured,
    indexStatus?.rebuilding,
    indexStatus?.runtime.running,
    indexStatus?.runtime.queueLength,
    loadIndexStatus
  ])

  const handleRebuildIndex = (): void => {
    Modal.confirm({
      title: t('graphSettings.index.rebuildConfirmTitle'),
      content: t('graphSettings.index.rebuildConfirmContent'),
      okText: t('graphSettings.index.rebuild'),
      cancelText: t('common.action.cancel'),
      onOk: async () => {
        try {
          const result = (await window.api.system.invoke('notes:embedding-index-rebuild')) as {
            started: boolean
            reason?: string
          }
          if (result.started) {
            viewMessage(
              'embedding-index-rebuild',
              'success',
              t('graphSettings.index.rebuildStarted'),
              3
            )
          } else if (result.reason === 'not-configured') {
            viewMessage(
              'embedding-index-rebuild',
              'warning',
              t('graphSettings.index.rebuildNotConfigured'),
              3
            )
          } else if (result.reason === 'already-running') {
            viewMessage(
              'embedding-index-rebuild',
              'info',
              t('graphSettings.index.rebuildAlreadyRunning'),
              2
            )
          } else {
            viewMessage(
              'embedding-index-rebuild',
              'error',
              t('graphSettings.index.rebuildFailed', { reason: result.reason ?? '' })
            )
          }
          await loadIndexStatus()
        } catch (error) {
          viewMessage(
            'embedding-index-rebuild',
            'error',
            t('graphSettings.index.rebuildFailed', { reason: String(error) })
          )
        }
      }
    })
  }

  const updateSettings = async (updates: Partial<SystemSettings>): Promise<void> => {
    const msgKey = 'graph-settings-save'
    try {
      viewMessage(msgKey, 'loading', t('common.action.saving'))
      await window.api.systemSettings.update(updates)
      viewMessage(msgKey, 'success', t('common.action.saveSuccess'), 2)
      await loadSettings()
    } catch (error) {
      viewMessage(
        msgKey,
        'error',
        t('common.message.saveFailedWithReason', { reason: String(error) })
      )
    }
  }

  const handleGraphChange = (field: keyof GraphSettingsType, value: unknown): void => {
    if (!settings) return
    updateSettings({ graph: { ...settings.graph, [field]: value } }).then()
  }

  const handleDefaultModelChange = (value: number): void => {
    updateSettings({ defaultModelId: value }).then()
  }

  const handleEmbeddingModelChange = (value: number): void => {
    // The index status depends on this selection; refresh it once the setting is persisted.
    void updateSettings({ defaultEmbeddingModelId: value }).then(() => loadIndexStatus())
  }

  return (
    <div>
      <SettingsPageHeader
        title={t('graphSettings.pageTitle')}
        description={t('graphSettings.pageDescription')}
      />

      {/* Graph build parameters */}
      <SettingsSection title={t('graphSettings.build.sectionTitle')} bodyPadding={0}>
        <SettingRow
          title={t('graphSettings.build.maxConcurrencyTitle')}
          description={t('graphSettings.build.maxConcurrencyDescription')}
          control={
            <InputNumber
              min={1}
              max={32}
              value={settings?.graph.maxConcurrency}
              onChange={(v) => v !== null && handleGraphChange('maxConcurrency', v)}
              style={{ width: 120 }}
            />
          }
        />
        <SettingRow
          title={t('graphSettings.build.gleaningTitle')}
          description={t('graphSettings.build.gleaningDescription')}
          control={
            <Switch
              checked={settings?.graph.enableGleaning}
              onChange={(v) => handleGraphChange('enableGleaning', v)}
            />
          }
        />
        <SettingRow
          title={t('graphSettings.build.gleaningThresholdTitle')}
          description={t('graphSettings.build.gleaningThresholdDescription')}
          control={
            <InputNumber
              min={0}
              max={500}
              value={settings?.graph.gleaningThreshold}
              onChange={(v) => v !== null && handleGraphChange('gleaningThreshold', v)}
              style={{ width: 120 }}
              disabled={!settings?.graph.enableGleaning}
            />
          }
        />
        <SettingRow
          title={t('graphSettings.build.chunkSizeTitle')}
          description={t('graphSettings.build.chunkSizeDescription')}
          control={
            <InputNumber
              min={500}
              max={10000}
              step={100}
              value={settings?.graph.maxChunkSize}
              onChange={(v) => v !== null && handleGraphChange('maxChunkSize', v)}
              style={{ width: 140 }}
            />
          }
        />
      </SettingsSection>

      {/* Default models */}
      <SettingsSection title={t('graphSettings.model.sectionTitle')}>
        <SettingRow
          title={t('graphSettings.model.graphModelTitle')}
          description={t('graphSettings.model.graphModelDescription')}
          control={
            <Select
              placeholder={t('graphSettings.model.graphModelPlaceholder')}
              value={settings?.defaultModelId}
              onChange={handleDefaultModelChange}
              allowClear
              options={providers.map((p) => ({
                value: p.id,
                label: `${p.provider.toUpperCase()}: ${getProviderDisplayName(p)}`
              }))}
              style={{ width: 260 }}
            />
          }
        />
        <SettingRow
          title={t('graphSettings.model.embeddingTitle')}
          description={t('graphSettings.model.embeddingDescription')}
          control={
            <Select
              placeholder={t('graphSettings.model.embeddingPlaceholder')}
              value={settings?.defaultEmbeddingModelId}
              onChange={handleEmbeddingModelChange}
              allowClear
              options={embeddingProviders.map((p) => ({
                value: p.id,
                label: `${p.provider.toUpperCase()}: ${p.model}`
              }))}
              notFoundContent={
                <span style={{ color: 'inherit', opacity: 0.6 }}>
                  {t('graphSettings.model.embeddingEmpty')}
                </span>
              }
              style={{ width: 260 }}
            />
          }
        />
      </SettingsSection>

      {/* Knowledge index: status + rebuild */}
      <SettingsSection title={t('graphSettings.index.sectionTitle')}>
        <SettingRow
          title={
            indexStatus?.configured
              ? t('graphSettings.index.stats', {
                  documents: indexStatus.stats.documents,
                  chunks: indexStatus.stats.chunks,
                  embedded: indexStatus.stats.embeddedChunks
                })
              : t('graphSettings.index.notConfigured')
          }
          description={[
            indexStatus?.model
              ? t('graphSettings.index.modelLabel', { model: indexStatus.model })
              : null,
            indexStatus?.configured
              ? t('graphSettings.index.cacheStats', {
                  cached: indexStatus.stats.cachedEmbeddings
                })
              : null,
            indexStatus?.configured
              ? t('graphSettings.index.entityStats', {
                  indexed: indexStatus.entities?.indexedEntities ?? 0,
                  entities: indexStatus.entities?.entities ?? 0
                })
              : null,
            indexStatus?.error
              ? t('graphSettings.index.error', { error: indexStatus.error })
              : null,
            indexStatus?.runtime.lastError
              ? t('graphSettings.index.error', { error: indexStatus.runtime.lastError })
              : null,
            indexStatus?.rebuilding ? t('graphSettings.index.rebuilding') : null,
            !indexStatus?.rebuilding && indexStatus?.runtime.running
              ? t('graphSettings.index.busy')
              : null,
            indexStatus?.runtime.lastRunAt
              ? t('graphSettings.index.lastRun', {
                  time: new Date(indexStatus.runtime.lastRunAt).toLocaleString()
                })
              : t('graphSettings.index.neverRun')
          ]
            .filter(Boolean)
            .join(' · ')}
          control={
            <Space>
              <Button icon={<SyncOutlined />} onClick={() => void loadIndexStatus()}>
                {t('graphSettings.index.refresh')}
              </Button>
              <Button
                type="primary"
                onClick={handleRebuildIndex}
                disabled={!indexStatus?.configured || indexStatus?.rebuilding}
              >
                {t('graphSettings.index.rebuild')}
              </Button>
            </Space>
          }
        />
      </SettingsSection>
    </div>
  )
}

export default GraphSettings
