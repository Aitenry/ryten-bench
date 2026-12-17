import React, { useMemo, useState } from 'react'
import { Input, Modal, Select, Tag, Tooltip } from '@renderer/ui'
import {
  RiApps2AddLine,
  RiArrowLeftLine,
  RiLoader4Line,
  RiRefreshLine,
  RiSearchLine,
  RiShareLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type { GraphToolbarProps } from '../../../types/notes'

const GraphToolbar: React.FC<GraphToolbarProps> = ({
  title,
  isLoading,
  onBack,
  searchQuery,
  entityCount,
  relationCount,
  docs,
  addedDocIds,
  isAppending,
  docFilter,
  isDocGraph = false,
  onSearchChange,
  onAppendDocs,
  onDocFilterChange,
  onBuildGraph
}) => {
  const { t } = useTranslation()
  const [modalOpen, setModalOpen] = useState(false)
  const [selectedDocIds, setSelectedDocIds] = useState<number[]>([])

  // Filter out docs that are already in the graph
  const availableDocs = useMemo(
    () => docs.filter((d) => !addedDocIds.has(d.id)),
    [docs, addedDocIds]
  )

  // Doc filter dropdown options (stable reference so Select is not rebuilt repeatedly)
  const docOptions = useMemo(() => docs.map((d) => ({ value: d.id, label: d.title })), [docs])

  // Options for appending docs inside the modal
  const appendOptions = useMemo(
    () => availableDocs.map((d) => ({ value: d.id, label: d.title })),
    [availableDocs]
  )

  const handleOpenModal = (): void => {
    setSelectedDocIds([])
    setModalOpen(true)
  }

  const handleConfirm = (): void => {
    if (selectedDocIds.length > 0) {
      onAppendDocs(selectedDocIds)
    }
    setModalOpen(false)
  }

  const handleCancel = (): void => {
    setModalOpen(false)
  }

  const renderDocTag = (props: {
    label?: React.ReactNode
    closable?: boolean
    onClose?: () => void
  }): React.ReactElement => {
    const { label, closable, onClose } = props
    return (
      <Tag
        closable={closable}
        onClose={onClose}
        className="notes-graph-select-tag"
        style={{ background: '#1677ff12', border: '1px solid #1677ff30', color: '#1677ff' }}
      >
        <span className="notes-graph-select-tag__text">{label}</span>
      </Tag>
    )
  }

  return (
    <>
      <div className="notes-graph-toolbar">
        <div className="notes-graph-toolbar__heading">
          {onBack && (
            <Tooltip title={t('graph.toolbar.back')}>
              <button
                type="button"
                className="notes-graph-icon-btn"
                aria-label={t('graph.toolbar.back')}
                onClick={onBack}
              >
                <RiArrowLeftLine size={16} />
              </button>
            </Tooltip>
          )}
          <span className="notes-graph-toolbar__glyph" aria-hidden>
            <RiShareLine size={16} />
          </span>
          <div className="notes-graph-toolbar__titles">
            <div className="notes-graph-toolbar__title">{t('notes.library.graphBreadcrumb')}</div>
            <div className="notes-graph-toolbar__meta">
              <span className="notes-graph-toolbar__scope" title={title}>
                {title}
              </span>
              <span className="notes-graph-toolbar__dot" aria-hidden>
                ·
              </span>
              <span className="notes-graph-toolbar__stats">
                {t('graph.toolbar.stats', { entityCount, relationCount })}
              </span>
            </div>
          </div>
        </div>

        <div className="notes-graph-toolbar__actions">
          <Input
            size="small"
            className="notes-graph-search"
            placeholder={t('graph.toolbar.searchPlaceholder')}
            prefix={<RiSearchLine size={14} />}
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            allowClear
            aria-label={t('graph.toolbar.searchPlaceholder')}
          />
          {/* Doc-level subgraph: hide the right-side actions (doc filter / append / rebuild) */}
          {!isDocGraph && (
            <>
              <Select
                mode="multiple"
                size="small"
                className="notes-graph-doc-select"
                placeholder={t('graph.toolbar.allDocs')}
                popupStyle={{ minWidth: 270 }}
                value={docFilter}
                onChange={onDocFilterChange}
                options={docOptions}
                showSearch
                maxTagCount={1}
                allowClear
                notFoundContent={t('graph.toolbar.noDocs')}
                maxTagPlaceholder={(omitted) => <span>+{omitted.length}</span>}
                tagRender={renderDocTag}
              />
              <Tooltip title={t('graph.toolbar.appendDocs')}>
                <button
                  type="button"
                  className="notes-graph-icon-btn"
                  aria-label={t('graph.toolbar.appendDocs')}
                  onClick={handleOpenModal}
                  disabled={isAppending}
                >
                  {isAppending ? (
                    <RiLoader4Line size={15} className="notes-graph-spin" />
                  ) : (
                    <RiApps2AddLine size={15} />
                  )}
                </button>
              </Tooltip>
              <Tooltip title={t('graph.toolbar.rebuildGraph')}>
                <button
                  type="button"
                  className="notes-graph-icon-btn"
                  aria-label={t('graph.toolbar.rebuildGraph')}
                  onClick={onBuildGraph}
                  disabled={isLoading}
                >
                  {isLoading ? (
                    <RiLoader4Line size={15} className="notes-graph-spin" />
                  ) : (
                    <RiRefreshLine size={15} />
                  )}
                </button>
              </Tooltip>
            </>
          )}
        </div>
      </div>

      <Modal
        title={t('graph.toolbar.appendModalTitle')}
        open={modalOpen}
        onOk={handleConfirm}
        onCancel={handleCancel}
        okText={t('graph.toolbar.appendConfirm')}
        cancelText={t('common.action.cancel')}
        okButtonProps={{ disabled: selectedDocIds.length === 0 }}
        destroyOnHidden
      >
        <div className="notes-graph-append">
          <p className="notes-graph-append__hint">
            {t('graph.toolbar.appendHint', { count: addedDocIds.size })}
          </p>
          <Select
            mode="multiple"
            className="notes-graph-append__select"
            placeholder={t('graph.toolbar.appendSearchPlaceholder')}
            value={selectedDocIds}
            onChange={setSelectedDocIds}
            options={appendOptions}
            showSearch={{ optionFilterProp: 'label' }}
            notFoundContent={
              docs.length === 0 ? t('graph.toolbar.noDocs') : t('graph.toolbar.allDocsAdded')
            }
            tagRender={renderDocTag}
          />
        </div>
      </Modal>
    </>
  )
}

export default GraphToolbar
