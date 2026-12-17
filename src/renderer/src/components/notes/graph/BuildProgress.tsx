import React from 'react'
import { Modal, Progress, Button } from '@renderer/ui'
import { LoadingOutlined, MinusOutlined, DatabaseOutlined, LinkOutlined } from '@ant-design/icons'
import { useTranslation } from '@renderer/i18n'
import type { BuildProgressProps } from '../../../types/notes'

const BuildProgress: React.FC<BuildProgressProps> = ({
  open,
  title,
  phaseLabel,
  phaseProgress,
  overallProgress,
  processedDocs,
  totalDocs,
  processedChunks,
  totalChunks,
  entityCount,
  relationCount,
  message,
  onMinimize
}) => {
  const { t } = useTranslation()
  return (
    <Modal
      title={
        <div className="notes-graph-progress__title">
          <span className="notes-graph-progress__title-main">
            <LoadingOutlined spin />
            <span>{title}</span>
          </span>
          <Button
            type="text"
            icon={<MinusOutlined />}
            onClick={onMinimize}
            size="small"
            aria-label={t('graph.progress.minimize')}
            title={t('graph.progress.minimize')}
          />
        </div>
      }
      open={open}
      footer={null}
      closable={false}
      mask={{ closable: false }}
      width={480}
    >
      <div className="notes-graph-progress">
        <div className="notes-graph-progress__block">
          <div className="notes-graph-progress__row">
            <span className="notes-graph-progress__label">
              {t('graph.progress.overallProgress')}
            </span>
            <span className="notes-graph-progress__value">{overallProgress}%</span>
          </div>
          <Progress
            percent={overallProgress}
            status="active"
            strokeColor="#1677ff"
            showInfo={false}
            strokeWidth={8}
          />
        </div>

        <div className="notes-graph-progress__block">
          <div className="notes-graph-progress__row">
            <span className="notes-graph-progress__phase">{phaseLabel}</span>
            <span className="notes-graph-progress__value notes-graph-progress__value--muted">
              {phaseProgress}%
            </span>
          </div>
          <Progress
            percent={phaseProgress}
            status="active"
            strokeColor="#52c41a"
            showInfo={false}
            strokeWidth={4}
          />
        </div>

        <div className="notes-graph-progress__message">{message}</div>

        <div className="notes-graph-progress__stats">
          <div className="notes-graph-progress__stat">
            <DatabaseOutlined style={{ color: '#1677ff' }} />
            <span className="notes-graph-progress__stat-label">
              {t('graph.progress.entityLabel')}
            </span>
            <span className="notes-graph-progress__stat-value">{entityCount}</span>
          </div>
          <div className="notes-graph-progress__stat">
            <LinkOutlined style={{ color: '#52c41a' }} />
            <span className="notes-graph-progress__stat-label">
              {t('graph.progress.relationLabel')}
            </span>
            <span className="notes-graph-progress__stat-value">{relationCount}</span>
          </div>
        </div>

        {(totalDocs > 0 || totalChunks > 0) && (
          <div className="notes-graph-progress__counts">
            {totalDocs > 0 && (
              <span>
                {t('graph.progress.documentsProcessed', {
                  processed: processedDocs,
                  total: totalDocs
                })}
              </span>
            )}
            {totalChunks > 0 && (
              <span>
                {t('graph.progress.chunksProcessed', {
                  processed: processedChunks,
                  total: totalChunks
                })}
              </span>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}

export default BuildProgress
