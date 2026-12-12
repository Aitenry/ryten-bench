import React, { useEffect, useMemo, useRef } from 'react'
import { theme } from 'antd'
import { RiFileTextLine, RiFolderLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'

import type { WorkspaceFileIndexEntry } from '../../api/harness'
import { FILE_MENTION_MAX_ROWS } from '../../utils/harness/file-mention'

/**
 * File reference picker for the composer's `@` mentions.
 *
 * Opened by typing `@` anywhere in the input (previously files could only be referenced by
 * dragging them in). The panel is a normal in-flow row of the input stack, mounted above the
 * goal / plan cards through the same host as the `/` palette: it grows the input area upwards
 * instead of covering the cards, and the file list scrolls inside a capped panel.
 *
 * Filtering/ranking lives in `utils/harness/file-mention`; the parent ranks the same list it
 * passes here, so the keyboard highlight and the rendered rows always agree.
 */

interface HarnessFileMentionMenuProps {
  /** Text typed after `@` */
  query: string
  /** Ranked rows (parent computes them so its keyboard index matches the list) */
  rows: WorkspaceFileIndexEntry[]
  /** Total entries in the workspace index (header count) */
  total: number
  loading: boolean
  /** Index of the keyboard-highlighted row */
  activeIndex: number
  onActiveIndexChange: (index: number) => void
  onPick: (entry: WorkspaceFileIndexEntry) => void
  /** Panel ref (the parent uses it to tell whether a pointerdown landed inside) */
  menuRef?: React.RefObject<HTMLDivElement | null>
}

const HarnessFileMentionMenu: React.FC<HarnessFileMentionMenuProps> = ({
  query,
  rows,
  total,
  loading,
  activeIndex,
  onActiveIndexChange,
  onPick,
  menuRef
}) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const active = rows.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), rows.length - 1)
  const listRef = useRef<HTMLDivElement | null>(null)

  /** Keep the keyboard-selected row visible while arrowing through a long list */
  useEffect(() => {
    if (active < 0) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const header = useMemo(
    () =>
      query
        ? `${t('harness.input.fileMention.title')} · ${query}`
        : t('harness.input.fileMention.title'),
    [query, t]
  )
  /** Footer hint follows the highlighted row: Tab only enters folders, Enter references anything */
  const activeEntry = active >= 0 ? rows[active] : undefined

  return (
    <div
      ref={menuRef}
      role="listbox"
      aria-label={t('harness.input.fileMention.aria')}
      data-harness-file-menu="1"
      style={{
        background: token.colorBgElevated,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 14,
        boxShadow: '0 18px 48px rgba(0, 0, 0, 0.32)',
        overflow: 'hidden'
      }}
    >
      {/* Header: what the list is + how many files the workspace index holds */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '7px 14px 6px',
          fontSize: 11.5,
          lineHeight: '16px',
          color: token.colorTextTertiary,
          userSelect: 'none'
        }}
      >
        <span style={{ color: token.colorTextSecondary }}>{header}</span>
        <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>
          {t('harness.input.fileMention.count', { count: total })}
        </span>
      </div>

      {/* Rows: files first, then folders (ranking already ordered them) */}
      {loading ? (
        <div style={{ padding: '10px 14px 12px', fontSize: 12.5, color: token.colorTextTertiary }}>
          {t('harness.input.fileMention.loading')}
        </div>
      ) : rows.length === 0 ? (
        <div style={{ padding: '10px 14px 12px', fontSize: 12.5, color: token.colorTextTertiary }}>
          {t('harness.input.fileMention.empty')}
        </div>
      ) : (
        <div
          ref={listRef}
          style={{ maxHeight: 288, overflowY: 'auto', padding: '2px 0 4px' }}
          className="harness-file-menu-list"
        >
          {rows.map((entry, index) => {
            const selected = index === active
            return (
              <button
                key={entry.path}
                type="button"
                role="option"
                aria-selected={selected}
                data-index={index}
                data-harness-file-path={entry.path}
                /* mousedown instead of click: do not move focus out of the editor */
                onMouseDown={(event) => {
                  event.preventDefault()
                  onPick(entry)
                }}
                onMouseMove={() => {
                  if (!selected) onActiveIndexChange(index)
                }}
                style={{
                  width: '100%',
                  height: 34,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '0 14px',
                  border: 'none',
                  background: selected ? token.colorFillTertiary : 'transparent',
                  color: token.colorText,
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'background 0.12s'
                }}
              >
                {entry.isDirectory ? (
                  <RiFolderLine
                    size={15}
                    style={{ color: token.colorTextTertiary, flexShrink: 0 }}
                  />
                ) : (
                  <RiFileTextLine
                    size={15}
                    style={{ color: token.colorTextTertiary, flexShrink: 0 }}
                  />
                )}
                <span
                  style={{
                    fontSize: 13,
                    lineHeight: '18px',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    flexShrink: 1,
                    minWidth: 0
                  }}
                >
                  {entry.name}
                  {entry.isDirectory ? '/' : ''}
                </span>
                <span
                  style={{
                    marginLeft: 'auto',
                    fontSize: 11.5,
                    lineHeight: '16px',
                    color: token.colorTextTertiary,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    minWidth: 0,
                    paddingLeft: 12,
                    textAlign: 'left'
                  }}
                  title={entry.relPath}
                >
                  {/* Every row is a direct child of the current level, so the right side only
                      advertises that Tab walks into a folder */}
                  {entry.isDirectory ? t('harness.input.fileMention.enterHint') : ''}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {/* Footer: keyboard hints (and a note when the match set was truncated) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '6px 14px 7px',
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          fontSize: 10.5,
          lineHeight: '14px',
          color: token.colorTextTertiary,
          userSelect: 'none'
        }}
      >
        <span>
          {activeEntry?.isDirectory
            ? t('harness.input.fileMention.hintDir')
            : t('harness.input.fileMention.hint')}
        </span>
        {rows.length >= FILE_MENTION_MAX_ROWS ? (
          <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>
            {t('harness.input.fileMention.truncated', { count: FILE_MENTION_MAX_ROWS })}
          </span>
        ) : null}
      </div>
    </div>
  )
}

export default HarnessFileMentionMenu
