import React, { useEffect, useMemo, useRef, useState } from 'react'
import { theme, Empty } from '@renderer/ui'
import { RiListCheck2, RiInformationLine } from '@remixicon/react'
import { useEditorState, type Editor } from '@tiptap/react'
import { useTranslation } from '@renderer/i18n'
import { resolveActiveHeadingIndex } from '@renderer/utils/notes/outlineActive'
import dayjs from 'dayjs'

export interface OutlineHeading {
  level: number
  text: string
  pos: number
}

interface OutlinePanelProps {
  editor: Editor | null
  /** Editor scroll container (used for scroll-listener positioning) */
  scrollRef: React.RefObject<HTMLDivElement | null>
  /** Data for the document properties section */
  meta?: {
    tags: string[]
    wordCount: number
    createdAt?: string
    updatedAt?: string
  }
  /** Panel width (adjustable by dragging) */
  width?: number
}

const OutlinePanel: React.FC<OutlinePanelProps> = ({ editor, scrollRef, meta, width = 236 }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const [activePos, setActivePos] = useState<number | null>(null)
  const rafRef = useRef(0)

  /* Extract the heading outline from the editor document */
  const headingsState = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      if (!ed) return [] as OutlineHeading[]
      const result: OutlineHeading[] = []
      ed.state.doc.descendants((node, pos) => {
        if (node.type.name === 'heading') {
          result.push({
            level: (node.attrs.level as number) ?? 1,
            text: node.textContent.slice(0, 120),
            pos
          })
        }
        return true
      })
      return result
    }
  })
  const headings = useMemo(() => headingsState ?? [], [headingsState])

  /* ── Scroll sync: highlight the heading currently in view ── */
  useEffect(() => {
    const container = scrollRef.current
    if (!container || headings.length === 0) return
    /* Note: at a node's start boundary (offset 0) domAtPos falls back to the contentDOM instead of
       the heading element, so every heading gets the same container rect and the highlight always
       ends up on the last one; use coordsAtPos for viewport coordinates instead */
    const topAt = (pos: number): number | null => {
      if (!editor || editor.isDestroyed) return null
      const coords = editor.view.coordsAtPos(pos)
      return coords ? coords.top : null
    }
    const compute = (): void => {
      rafRef.current = 0
      if (!editor || editor.isDestroyed) return
      const index = resolveActiveHeadingIndex({
        headingCount: headings.length,
        headingTopAt: (i) => topAt(headings[i].pos),
        viewportTop: container.getBoundingClientRect().top,
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight,
        scrollHeight: container.scrollHeight
      })
      setActivePos(index == null ? null : headings[index].pos)
    }
    const schedule = (): void => {
      if (!rafRef.current) rafRef.current = requestAnimationFrame(compute)
    }
    /* Editing, late-loading media and window/panel resizes move headings without a scroll event, so
       watch the sizes as well — otherwise the highlight keeps pointing at a section that is no
       longer in view after the layout changed under it */
    const observer = new ResizeObserver(schedule)
    observer.observe(container)
    const body = container.firstElementChild
    if (body) observer.observe(body)
    compute()
    container.addEventListener('scroll', schedule)
    return () => {
      container.removeEventListener('scroll', schedule)
      observer.disconnect()
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
    }
  }, [headings, scrollRef, editor])

  /* ── Click an outline item to jump (without moving the cursor) ── */
  const handleNavigate = (pos: number): void => {
    const container = scrollRef.current
    if (!editor || !container) return
    /* domAtPos cannot be used here either: it returns the content container, so scrollIntoView would scroll to the top of the document */
    const coords = editor.view.coordsAtPos(pos)
    if (!coords) return
    const containerTop = container.getBoundingClientRect().top
    container.scrollTo({
      top: container.scrollTop + (coords.top - containerTop) - 8,
      behavior: 'smooth'
    })
  }

  const tagChips = useMemo(() => meta?.tags ?? [], [meta])

  return (
    <aside
      style={{
        width,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        background: token.colorBgContainer,
        /* Edge-docked panel: square top-right/bottom-right corners, rounded left edge to echo the center area (mirrors the left sidebar) */
        borderRadius: '0 12px 12px 0',
        overflow: 'hidden'
      }}
    >
      {/* Outline */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <div
          className="shell-topbar"
          style={{
            gap: 6,
            padding: '11px 14px',
            fontSize: 12.5,
            fontWeight: 600,
            color: token.colorTextSecondary,
            borderBottom: `1px solid ${token.colorBorderSecondary}`
          }}
        >
          <RiListCheck2 size={14} style={{ color: token.colorTextTertiary }} />
          {t('notes.outline.title')}
        </div>
        <div
          className="custom-scrollbar"
          style={{ flex: 1, overflowY: 'auto', padding: '8px 6px' }}
        >
          {headings.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={<span style={{ fontSize: 12 }}>{t('notes.outline.empty')}</span>}
              style={{ margin: '24px 0' }}
            />
          ) : (
            headings.map((h) => {
              const active = activePos === h.pos
              return (
                <div
                  key={h.pos}
                  onClick={() => handleNavigate(h.pos)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    height: 26,
                    paddingLeft: 6 + (h.level - 1) * 14,
                    paddingRight: 8,
                    borderRadius: 6,
                    cursor: 'pointer',
                    fontSize: 12.5,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    color: active ? token.colorPrimary : token.colorTextSecondary,
                    background: active ? token.colorPrimaryBg : 'transparent'
                  }}
                >
                  <span
                    style={{
                      width: 3,
                      height: 3,
                      borderRadius: '50%',
                      flexShrink: 0,
                      background: active ? token.colorPrimary : token.colorTextQuaternary
                    }}
                  />
                  <span
                    style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
                  >
                    {h.text}
                  </span>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Properties */}
      {meta && (
        <div
          style={{
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            padding: '10px 14px 14px',
            flexShrink: 0,
            maxHeight: '42%',
            overflowY: 'auto'
          }}
          className="custom-scrollbar"
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12.5,
              fontWeight: 600,
              color: token.colorTextSecondary,
              marginBottom: 8
            }}
          >
            <RiInformationLine size={14} style={{ color: token.colorTextTertiary }} />
            {t('notes.term.properties')}
          </div>
          {tagChips.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {tagChips.map((tag) => (
                <span
                  key={tag}
                  style={{
                    fontSize: 11,
                    padding: '1px 8px',
                    borderRadius: 10,
                    background: token.colorPrimaryBg,
                    color: token.colorPrimary,
                    lineHeight: '18px'
                  }}
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <MetaRow
              token={token}
              label={t('notes.outline.wordCount')}
              value={`${meta.wordCount ?? 0}`}
            />
            {meta.createdAt && (
              <MetaRow
                token={token}
                label={t('notes.outline.created')}
                value={dayjs(meta.createdAt).format('YYYY-MM-DD HH:mm')}
              />
            )}
            {meta.updatedAt && (
              <MetaRow
                token={token}
                label={t('notes.outline.updated')}
                value={dayjs(meta.updatedAt).format('YYYY-MM-DD HH:mm')}
              />
            )}
          </div>
        </div>
      )}
    </aside>
  )
}

const MetaRow: React.FC<{
  token: ReturnType<typeof theme.useToken>['token']
  label: string
  value: string
}> = ({ token, label, value }) => (
  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12 }}>
    {/*
      A fixed 32px label column fitted the two-character Chinese labels but not the English ones
      ("Created" / "Updated" / "Words"), which painted over the value ("Created2026-12-09").
      56px holds the English labels and still keeps all values aligned in both locales.
    */}
    <span style={{ color: token.colorTextTertiary, flexShrink: 0, width: 56 }}>{label}</span>
    <span
      style={{
        color: token.colorTextSecondary,
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap'
      }}
    >
      {value}
    </span>
  </div>
)

export default OutlinePanel
