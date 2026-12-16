import React, { useEffect, useMemo, useState } from 'react'
import {
  RiBarChartLine,
  RiBox3Line,
  RiBugLine,
  RiBuilding2Line,
  RiBuildingLine,
  RiCalendarLine,
  RiCloseLine,
  RiCodeLine,
  RiDashboardLine,
  RiFileTextLine,
  RiFlaskLine,
  RiGitBranchLine,
  RiLightbulbLine,
  RiMapPinLine,
  RiMedalLine,
  RiQuestionLine,
  RiScalesLine,
  RiShareLine,
  RiStarLine,
  RiSwordLine,
  RiUserLine,
  RiUserStarLine
} from '@remixicon/react'
import {
  ENTITY_TYPE_COLORS,
  ENTITY_TYPE_LABEL_KEYS,
  RELATION_TYPE_LABEL_KEYS
} from '../../../types/notes'
import { useTranslation } from '@renderer/i18n'
import { notesApi } from '../../../api/notes'
import type { EntityDetailProps } from '../../../types/notes'

const ENTITY_ICONS: Record<string, React.ReactNode> = {
  person: <RiUserLine />,
  organization: <RiBuildingLine />,
  technology: <RiCodeLine />,
  concept: <RiLightbulbLine />,
  event: <RiCalendarLine />,
  location: <RiMapPinLine />,
  product: <RiBox3Line />,
  system: <RiDashboardLine />,
  document: <RiFileTextLine />,
  standard: <RiScalesLine />,
  facility: <RiBuilding2Line />,
  substance: <RiFlaskLine />,
  process: <RiGitBranchLine />,
  role: <RiUserStarLine />,
  skill: <RiStarLine />,
  measure: <RiBarChartLine />,
  artifact: <RiSwordLine />,
  creature: <RiBugLine />,
  realm: <RiMedalLine />,
  other: <RiQuestionLine />
}

const parseStringList = (raw?: string | null): string[] => {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

const EntityDetail: React.FC<EntityDetailProps> = ({
  entity,
  entities,
  relations,
  onRelationClick,
  onDocClick,
  onClose
}) => {
  const { t, i18n } = useTranslation()
  /** Format timestamps in the current UI language (previously hardcoded to zh-CN, which kept Chinese conventions on English screens) */
  const dateLocale = i18n.resolvedLanguage === 'en-US' ? 'en-US' : 'zh-CN'

  // Build an entity id → name lookup table
  const entityNameMap = useMemo(() => {
    const map = new Map<number, string>()
    for (const e of entities) {
      map.set(e.id, e.name)
    }
    return map
  }, [entities])

  // Fetch titles of the source docs
  const [docTitles, setDocTitles] = useState<Map<number, string>>(new Map())

  const sourceDocIds = useMemo(() => {
    if (!entity?.source_note_ids) return []
    try {
      const parsed: unknown = JSON.parse(entity.source_note_ids)
      return Array.isArray(parsed)
        ? parsed.filter((id): id is number => typeof id === 'number')
        : []
    } catch {
      return []
    }
  }, [entity])

  useEffect(() => {
    if (!entity || sourceDocIds.length === 0) return

    let cancelled = false
    const fetchTitles = async (): Promise<void> => {
      const titles = new Map<number, string>()
      await Promise.all(
        sourceDocIds.map(async (id) => {
          try {
            const doc = await notesApi.docs.getById(id)
            if (!cancelled && doc) {
              titles.set(id, doc.title)
            }
          } catch {
            // ignore fetch errors
          }
        })
      )
      if (!cancelled) {
        setDocTitles(titles)
      }
    }
    fetchTitles().then()
    return () => {
      cancelled = true
    }
  }, [entity, sourceDocIds])

  if (!entity) {
    return (
      <div className="notes-graph-detail notes-graph-detail--empty custom-scrollbar">
        <span className="notes-graph-detail__empty-icon" aria-hidden>
          <RiShareLine size={22} />
        </span>
        <p className="notes-graph-detail__empty-text">{t('graph.empty.noSelection')}</p>
      </div>
    )
  }

  const relatedRelations = relations.filter(
    (r) => r.source_id === entity.id || r.target_id === entity.id
  )

  const entityTypeLabelKey = ENTITY_TYPE_LABEL_KEYS[entity.type]
  const entityTypeLabel = entityTypeLabelKey ? t(entityTypeLabelKey) : entity.type
  const entityColor = ENTITY_TYPE_COLORS[entity.type] || ENTITY_TYPE_COLORS.other
  const aliases = parseStringList(entity.aliases)

  return (
    <div className="notes-graph-detail custom-scrollbar">
      <div className="notes-graph-detail__header">
        <div className="notes-graph-detail__heading">
          <span className="notes-graph-detail__icon" style={{ color: entityColor }} aria-hidden>
            {ENTITY_ICONS[entity.type] || ENTITY_ICONS.other}
          </span>
          <h3 className="notes-graph-detail__title">{entity.name}</h3>
        </div>
        {onClose && (
          <button
            type="button"
            className="notes-graph-icon-btn notes-graph-detail__close"
            aria-label={t('common.action.close')}
            onClick={onClose}
          >
            <RiCloseLine size={15} />
          </button>
        )}
      </div>

      <div className="notes-graph-detail__chips">
        <span className="notes-graph-chip">
          <span
            className="notes-graph-chip__dot"
            style={{ background: entityColor }}
            aria-hidden
          />
          {entityTypeLabel}
        </span>
        {/* The confidence column is nullable (DEFAULT 1); treat null as the default confidence of 1 */}
        {(entity.confidence ?? 1) < 1 && (
          <span className="notes-graph-chip notes-graph-chip--muted">
            {t('graph.detail.confidence', {
              percent: ((entity.confidence ?? 1) * 100).toFixed(0)
            })}
          </span>
        )}
      </div>

      {entity.description && (
        <section className="notes-graph-section">
          <div className="notes-graph-section__label">{t('graph.detail.description')}</div>
          <p className="notes-graph-section__text">{entity.description}</p>
        </section>
      )}

      {aliases.length > 0 && (
        <section className="notes-graph-section">
          <div className="notes-graph-section__label">{t('graph.detail.aliases')}</div>
          <div className="notes-graph-chips">
            {aliases.map((alias) => (
              <span key={alias} className="notes-graph-chip notes-graph-chip--muted">
                {alias}
              </span>
            ))}
          </div>
        </section>
      )}

      {sourceDocIds.length > 0 && (
        <section className="notes-graph-section">
          <div className="notes-graph-section__label">
            {t('graph.detail.sourceDocs', { count: sourceDocIds.length })}
          </div>
          <div className="notes-graph-docs">
            {sourceDocIds.map((id) => (
              <button
                key={id}
                type="button"
                className="notes-graph-doc"
                disabled={!onDocClick}
                onClick={() => onDocClick?.(id)}
              >
                <RiFileTextLine size={14} />
                <span className="notes-graph-doc__title">
                  {docTitles.get(id) || t('graph.detail.docFallback', { id })}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="notes-graph-section">
        <div className="notes-graph-section__label">
          {t('graph.detail.relatedRelations', { count: relatedRelations.length })}
        </div>
        {relatedRelations.length > 0 ? (
          <div className="notes-graph-relations">
            {relatedRelations.map((rel) => {
              const isSource = rel.source_id === entity.id
              const otherId = isSource ? rel.target_id : rel.source_id
              const relationLabelKey = RELATION_TYPE_LABEL_KEYS[rel.relation_type]
              const relLabel = relationLabelKey ? t(relationLabelKey) : rel.relation_type
              const sourceName = entityNameMap.get(rel.source_id) || `#${rel.source_id}`
              const targetName = entityNameMap.get(rel.target_id) || `#${rel.target_id}`
              const content = (
                <>
                  <div className="notes-graph-relation__line">
                    <span className="notes-graph-relation__name">{sourceName}</span>
                    <span className="notes-graph-relation__kind">
                      {t('graph.detail.relationLine', { relation: relLabel })}
                    </span>
                    <span className="notes-graph-relation__name">{targetName}</span>
                  </div>
                  {rel.description && (
                    <div className="notes-graph-relation__desc">{rel.description}</div>
                  )}
                </>
              )
              const key = `${rel.source_id}-${rel.target_id}-${rel.relation_type}`
              return onRelationClick ? (
                <button
                  key={key}
                  type="button"
                  className="notes-graph-relation notes-graph-relation--clickable"
                  onClick={() => onRelationClick(otherId)}
                >
                  {content}
                </button>
              ) : (
                <div key={key} className="notes-graph-relation">
                  {content}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="notes-graph-section__empty">{t('graph.detail.noRelations')}</div>
        )}
      </section>

      <section className="notes-graph-section notes-graph-section--meta">
        <div className="notes-graph-meta-row">
          <span>{t('graph.detail.createdAt')}</span>
          <span>
            {entity.created_at ? new Date(entity.created_at).toLocaleString(dateLocale) : '—'}
          </span>
        </div>
        <div className="notes-graph-meta-row">
          <span>{t('graph.detail.updatedAt')}</span>
          <span>
            {entity.updated_at ? new Date(entity.updated_at).toLocaleString(dateLocale) : '—'}
          </span>
        </div>
      </section>
    </div>
  )
}

export default EntityDetail
