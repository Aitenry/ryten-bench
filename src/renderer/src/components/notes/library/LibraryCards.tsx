import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@renderer/ui'
import type { MenuProps } from '@renderer/ui'
import { RiAddLine, RiEditLine, RiMore2Line } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import LibraryDropdown from './LibraryDropdown'
import { buildCardSkeletonLayout, buildPaperSkeletonLayout } from './card-skeleton'
import { formatLibraryDate } from './library-types'

/* Quiet's folder silhouette: a tab at the top-left flowing into the folder body. */
const FOLDER_SHAPE =
  'M 0 282 L 0 18 Q 0 0 18 0 L 78 0 C 94 0 98 18 114 18 L 232 18 Q 250 18 250 36 L 250 282 Q 250 300 232 300 L 18 300 Q 0 300 0 282 Z'

/* The frosted front pocket: raised left lip stepping down to the right, rounded bottom. */
const FOLDER_GLASS =
  'M 0 165 Q 0 147 18 147 L 94 147 C 116 147 116 162 136 162 L 232 162 Q 250 162 250 180 L 250 282 Q 250 300 232 300 L 18 300 Q 0 300 0 282 Z'

/* The lit top edge of the front pocket. */
const FOLDER_GLASS_TOP =
  'M 0 165 Q 0 147 18 147 L 94 147 C 116 147 116 162 136 162 L 232 162 Q 250 162 250 180'

/* ──────────── Folder card preview (name → description → tags → cover → skeleton bars) ──────────── */

export interface FolderPreview {
  cover?: string | null
  title?: string
  text?: string
  tags?: string[]
}

const PaperSketch: React.FC = () => (
  <div className="notes-paper-sketch" aria-hidden>
    <span className="notes-paper-sketch__title" style={{ width: '58%' }} />
    <span style={{ width: '94%' }} />
    <span style={{ width: '86%' }} />
    <span style={{ width: '92%' }} />
    <span style={{ width: '64%' }} />
  </div>
)

const VirtualParagraphs: React.FC<{
  widths: ReadonlyArray<ReadonlyArray<number>>
  className: string
  containerRef?: React.Ref<HTMLDivElement>
  style?: React.CSSProperties
}> = ({ widths, className, containerRef, style }) => (
  <div ref={containerRef} className={className} style={style} aria-hidden>
    {widths.map((lines, paragraphIndex) => (
      <div key={paragraphIndex} className="notes-skeleton-para">
        {lines.map((width, lineIndex) => (
          <span
            key={lineIndex}
            className="notes-skeleton-line"
            style={{ width: `${width}%` }}
          />
        ))}
      </div>
    ))}
  </div>
)

const FolderPaperPreview: React.FC<{ preview: FolderPreview }> = ({ preview }) => {
  const [coverFailed, setCoverFailed] = useState(false)
  const sketchRef = useRef<HTMLDivElement | null>(null)
  const [sketchHeight, setSketchHeight] = useState(0)
  useEffect(() => {
    setCoverFailed(false)
  }, [preview.cover])
  useLayoutEffect(() => {
    const element = sketchRef.current
    if (!element) return
    const measure = (): void => setSketchHeight(element.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [preview.cover])
  const sketch = useMemo(() => buildPaperSkeletonLayout(sketchHeight), [sketchHeight])
  const sketchStyle = sketch
    ? ({
        '--notes-skeleton-line-gap': `${sketch.lineGap}px`,
        '--notes-skeleton-paragraph-gap': `${sketch.paragraphGap}px`
      } as React.CSSProperties)
    : undefined
  const cover = preview.cover && !coverFailed ? preview.cover : null
  return (
    <div className="notes-paper-preview">
      {preview.title && <div className="notes-paper-preview__title">{preview.title}</div>}
      {preview.text && <div className="notes-paper-preview__text">{preview.text}</div>}
      {preview.tags && preview.tags.length > 0 && (
        <div className="notes-paper-preview__tags">
          {preview.tags.slice(0, 3).map((tag) => (
            <span key={tag} className="notes-paper-preview__tag">
              {tag}
            </span>
          ))}
        </div>
      )}
      {cover && (
        <div className="notes-paper-preview__cover" aria-hidden>
          <img src={cover} alt="" draggable={false} onError={() => setCoverFailed(true)} />
        </div>
      )}
      <VirtualParagraphs
        widths={sketch?.paragraphs ?? []}
        className="notes-paper-preview__sketch"
        containerRef={sketchRef}
        style={sketchStyle}
      />
    </div>
  )
}

/* ──────────── Folder card: tabbed folder silhouette, 3 fanned papers, front pocket ──────────── */

export interface FolderCardProps {
  title: string
  description?: string | null
  tags?: string[]
  /** Number of descendant items in the folder; capped at 3 papers (0 = empty folder). */
  itemCount: number
  countLabel?: string
  preview: FolderPreview
  onClick: () => void
  onEdit?: () => void
  createItems?: MenuProps['items']
  menuItems?: MenuProps['items']
}

export const FolderCard: React.FC<FolderCardProps> = ({
  title,
  description,
  tags,
  itemCount,
  countLabel,
  preview,
  onClick,
  onEdit,
  createItems,
  menuItems
}) => {
  const { t } = useTranslation()
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const backId = `folder-back-${uid}`
  const frostId = `folder-frost-${uid}`
  const hasCreateMenu = Boolean(createItems && createItems.length > 0)
  const hasMenu = Boolean(menuItems && menuItems.length > 0)
  const hasEdit = Boolean(onEdit)
  const hasActions = hasEdit || hasCreateMenu || hasMenu
  const visibleTags = tags ? tags.slice(0, 2) : []
  const extraTagCount = tags && tags.length > 2 ? tags.length - 2 : 0
  const paperCount = Math.min(3, Math.max(0, itemCount))
  const showBack = paperCount >= 2
  const showMid = paperCount >= 3
  const showFront = paperCount >= 1
  return (
    <div
      className="notes-folder-card"
      role="button"
      tabIndex={0}
      aria-label={title}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onClick()
        }
      }}
    >
      <svg
        className="notes-folder-card__back"
        viewBox="0 0 250 300"
        preserveAspectRatio="none"
        aria-hidden
      >
        <defs>
          <linearGradient id={backId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className="notes-folder-card__back-stop notes-folder-card__back-stop--top" />
            <stop offset="1" className="notes-folder-card__back-stop" />
          </linearGradient>
        </defs>
        <path d={FOLDER_SHAPE} fill={`url(#${backId})`} />
      </svg>
      {showBack && (
        <div className="notes-folder-card__paper notes-folder-card__paper--back" aria-hidden>
          <PaperSketch />
        </div>
      )}
      {showMid && (
        <div className="notes-folder-card__paper notes-folder-card__paper--mid" aria-hidden>
          <PaperSketch />
        </div>
      )}
      {showFront && (
        <div className="notes-folder-card__paper notes-folder-card__paper--front">
          <FolderPaperPreview preview={preview} />
        </div>
      )}
      <svg
        className="notes-folder-card__glass"
        viewBox="0 0 250 300"
        preserveAspectRatio="none"
        aria-hidden
      >
        <defs>
          <linearGradient id={frostId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className="notes-folder-card__frost-stop notes-folder-card__frost-stop--top" />
            <stop offset="0.42" className="notes-folder-card__frost-stop" />
            <stop offset="1" className="notes-folder-card__frost-stop" />
          </linearGradient>
        </defs>
        <path d={FOLDER_GLASS} fill={`url(#${frostId})`} />
        <path d={FOLDER_GLASS} className="notes-folder-card__glass-hairline" />
        <path d={FOLDER_GLASS_TOP} className="notes-folder-card__glass-lit" />
      </svg>
      <div className="notes-folder-card__label">
        <div className="notes-folder-card__head">
          <div className="notes-folder-card__title">{title}</div>
          {(visibleTags.length > 0 || extraTagCount > 0) && (
            <div className="notes-folder-card__tags">
              {visibleTags.map((tag) => (
                <span key={tag} className="notes-folder-card__tag">
                  {tag}
                </span>
              ))}
              {extraTagCount > 0 && (
                <span className="notes-folder-card__tag">+{extraTagCount}</span>
              )}
            </div>
          )}
        </div>
        {description && description.trim() !== '' && (
          <div className="notes-folder-card__summary">{description.trim()}</div>
        )}
        {countLabel && <div className="notes-folder-card__count">{countLabel}</div>}
      </div>
      {hasActions && (
        <div
          className="notes-folder-card__actions"
          onClick={(event) => event.stopPropagation()}
        >
          {hasEdit && (
            <button
              type="button"
              className="notes-card-action-btn"
              aria-label={t('notes.library.editProperties')}
              title={t('notes.library.editProperties')}
              onClick={onEdit}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <RiEditLine size={15} />
            </button>
          )}
          {hasCreateMenu && createItems && (
            <LibraryDropdown items={createItems} placement="bottomRight">
              <button
                type="button"
                className="notes-card-action-btn"
                aria-label={t('notes.library.createContent')}
                title={t('notes.library.createContent')}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <RiAddLine size={16} />
              </button>
            </LibraryDropdown>
          )}
          {hasMenu && menuItems && (
            <LibraryDropdown items={menuItems} placement="bottomRight">
              <button
                type="button"
                className="notes-card-action-btn"
                aria-label={t('notes.library.more')}
                title={t('notes.library.more')}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <RiMore2Line size={16} />
              </button>
            </LibraryDropdown>
          )}
        </div>
      )}
    </div>
  )
}

/* ──────────── Note / document / todo card ──────────── */

export interface NoteCardProps {
  title: string
  summary?: string | null
  tags?: string[]
  cover?: string | null
  leading?: React.ReactNode
  footerLeft?: React.ReactNode
  footerRight?: React.ReactNode
  updatedAt?: string | null
  onClick: () => void
  onEdit?: () => void
  menuItems?: MenuProps['items']
}

export const NoteCard: React.FC<NoteCardProps> = ({
  title,
  summary,
  tags,
  cover,
  leading,
  footerLeft,
  footerRight,
  updatedAt,
  onClick,
  onEdit,
  menuItems
}) => {
  const { t } = useTranslation()
  const [coverFailed, setCoverFailed] = useState(false)
  useEffect(() => {
    setCoverFailed(false)
  }, [cover])
  const text = summary?.trim()
  const hasCover = Boolean(cover) && !coverFailed
  const hasMenu = Boolean(menuItems && menuItems.length > 0)
  const hasEdit = Boolean(onEdit)
  const fillerRef = useRef<HTMLDivElement | null>(null)
  const [fillerHeight, setFillerHeight] = useState(0)
  useLayoutEffect(() => {
    const element = fillerRef.current
    if (!element) return
    const measure = (): void => setFillerHeight(element.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const skeleton = useMemo(() => buildCardSkeletonLayout(fillerHeight), [fillerHeight])
  const skeletonStyle = skeleton
    ? ({
        '--notes-skeleton-line-gap': `${skeleton.lineGap}px`,
        '--notes-skeleton-paragraph-gap': `${skeleton.paragraphGap}px`
      } as React.CSSProperties)
    : undefined
  return (
    <div
      className={`notes-note-card${hasCover ? ' notes-note-card--cover' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={title}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onClick()
        }
      }}
    >
      <div
        className="notes-note-card__head"
        style={{ paddingRight: (hasMenu ? 28 : 0) + (hasEdit ? 34 : 0) }}
      >
        {leading}
        <div className="notes-note-card__title">{title}</div>
      </div>
      {text ? (
        <div className="notes-note-card__body">{text}</div>
      ) : null}
      {tags && tags.length > 0 && (
        <div className="notes-note-card__tags">
          {tags.slice(0, 3).map((tag) => (
            <span key={tag} className="notes-note-card__tag">
              {tag}
            </span>
          ))}
          {tags.length > 3 && (
            <span className="notes-note-card__tag">+{tags.length - 3}</span>
          )}
        </div>
      )}
      {hasCover && (
        <div className="notes-note-card__cover" aria-hidden>
          <img src={cover ?? ''} alt="" draggable={false} onError={() => setCoverFailed(true)} />
        </div>
      )}
      <VirtualParagraphs
        widths={skeleton?.paragraphs ?? []}
        className="notes-note-card__filler"
        containerRef={fillerRef}
        style={skeletonStyle}
      />
      <div className="notes-note-card__foot">
        <span className="notes-note-card__foot-left">
          {footerLeft ?? (updatedAt ? formatLibraryDate(updatedAt) : null)}
        </span>
        <span style={{ flex: 1 }} />
        {footerRight}
      </div>
      {(hasEdit || (hasMenu && menuItems)) && (
        <div
          className="notes-note-card__menu"
          onClick={(event) => event.stopPropagation()}
        >
          {hasEdit && (
            <button
              type="button"
              className="notes-card-action-btn"
              aria-label={t('notes.library.editProperties')}
              title={t('notes.library.editProperties')}
              onClick={onEdit}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <RiEditLine size={15} />
            </button>
          )}
          {hasMenu && menuItems && (
            <LibraryDropdown items={menuItems} placement="bottomRight">
              <button
                type="button"
                className="notes-card-action-btn"
                aria-label={t('notes.library.more')}
                title={t('notes.library.more')}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <RiMore2Line size={15} />
              </button>
            </LibraryDropdown>
          )}
        </div>
      )}
    </div>
  )
}

/** Compact button used by library empty states. */
export const LibraryActionButton: React.FC<{
  icon: React.ReactNode
  label: string
  onClick: () => void
}> = ({ icon, label, onClick }) => (
  <Button
    onClick={onClick}
    style={{
      height: 32,
      borderRadius: 8,
      fontSize: 12.5,
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6
    }}
  >
    {icon}
    {label}
  </Button>
)

/* ──────────── List view ──────────── */

export interface LibraryListRow {
  id: string
  title: string
  icon: React.ReactNode
  meta?: string
  updatedAt?: string | null
  createdAt?: string | null
  onClick: () => void
  onEdit?: () => void
  menuItems?: MenuProps['items']
}

export const LibraryList: React.FC<{ rows: LibraryListRow[] }> = ({ rows }) => {
  const { t } = useTranslation()
  return (
    <div className="notes-lib-list" role="list">
      <div className="notes-lib-list__head" aria-hidden>
        <span>{t('notes.library.columns.title')}</span>
        <span className="notes-lib-col--modified">{t('notes.library.columns.modified')}</span>
        <span className="notes-lib-col--created">{t('notes.library.columns.created')}</span>
        <span />
      </div>
      {rows.map((row) => (
        <div
          key={row.id}
          className="notes-lib-list__row"
          role="listitem"
          tabIndex={0}
          onClick={row.onClick}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              row.onClick()
            }
          }}
        >
          <div className="notes-lib-list__title">
            <span className="notes-lib-list__icon">{row.icon}</span>
            <span className="notes-lib-list__name">{row.title}</span>
            {row.meta && <span className="notes-lib-list__meta">{row.meta}</span>}
          </div>
          <span className="notes-lib-list__date notes-lib-col--modified">
            {formatLibraryDate(row.updatedAt)}
          </span>
          <span className="notes-lib-list__date notes-lib-col--created">
            {formatLibraryDate(row.createdAt)}
          </span>
          <div className="notes-lib-list__actions" onClick={(event) => event.stopPropagation()}>
            {row.onEdit && (
              <button
                type="button"
                className="notes-lib-list__more"
                aria-label={t('notes.library.editProperties')}
                title={t('notes.library.editProperties')}
                onClick={row.onEdit}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <RiEditLine size={15} />
              </button>
            )}
            {row.menuItems && row.menuItems.length > 0 && (
              <LibraryDropdown items={row.menuItems} placement="bottomRight">
                <button
                  type="button"
                  className="notes-lib-list__more"
                  aria-label={t('notes.library.more')}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  <RiMore2Line size={15} />
                </button>
              </LibraryDropdown>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

/* ──────────── Empty state ──────────── */

export const LibraryEmpty: React.FC<{
  icon: React.ReactNode
  title: string
  hint?: string
  actions?: React.ReactNode
}> = ({ icon, title, hint, actions }) => (
  <div className="notes-lib-empty">
    <div className="notes-lib-empty__icon" aria-hidden>
      {icon}
    </div>
    <div className="notes-lib-empty__title">{title}</div>
    {hint && <div className="notes-lib-empty__hint">{hint}</div>}
    {actions && <div className="notes-lib-empty__actions">{actions}</div>}
  </div>
)
