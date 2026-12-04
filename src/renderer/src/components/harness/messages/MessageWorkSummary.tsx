/**
 * "What this reply changed / delivered" summary under an assistant message.
 *
 * Two blocks (each hidden when empty, so plain Q&A never grows an extra card):
 *
 * 1. **Edited files** — aggregated from this message's `write_file` / `edit_file` / `apply_patch`
 *    tool cards (`card.path` + `card.added/removed`, produced by the main process). One row per
 *    file, whole row clickable → opens that file in the workspace panel. The per-segment chip in
 *    AssistantMessage only says "N files changed"; this card is the answer to "which ones, and how
 *    big".
 * 2. **Deliverables** — the files/knowledge-base documents the model declared with the `present`
 *    tool. Rows come from the **validated** `card.deliverables` list (main-process projection), not
 *    from the raw tool input, so a declaration that failed validation never becomes a card that
 *    cannot be opened.
 *
 * Why it lives here instead of inside the tool cards: the tool cards sit inside the task fold and
 * unmount when folded; this summary stays outside, next to the answer.
 */
import React, { useMemo, useState } from 'react'
import { theme } from 'antd'
import { useNavigate } from 'react-router-dom'
import {
  RiArrowDownSLine,
  RiBookOpenLine,
  RiCodeSSlashLine,
  RiFileImageLine,
  RiFileTextLine,
  RiArrowRightSLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import {
  useWorkspaceBridge,
  type WorkspaceBridge
} from '../../../contexts/harness/workspace-bridge'
import { collectDeliverables, type DeliverableRow } from '../../../utils/harness/deliverables'
import { requestOpenDocument } from '../../../utils/notes/open-doc-request'
import OpenWithButton from '../OpenWithButton'
import type { MessageBlock } from '../../../../../shared/harness/types'

/**
 * File-writing tools whose cards carry a path (and usually line stats).
 * `str_replace_editor` create / str_replace / insert write the file too (its `view` command only
 * reads it and is excluded by the extraction below).
 */
const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'apply_patch', 'str_replace_editor'])

/** Rows shown before the list folds ("show all") */
const COLLAPSED_ROWS = 4

interface ChangedFile {
  path: string
  /** Line stats for this file; undefined for apply_patch rows (the patch only knows the aggregate) */
  added?: number
  removed?: number
}

/**
 * Open the pending-change review for a path — the unified "open a diff" entry.
 *
 * `openChange` is part of the `WorkspaceBridge` contract; it is read through a runtime check anyway
 * so a row can never throw when a bridge object without the review entry is mounted (older page
 * shell), and opening the plain file is the correct graceful fallback there.
 */
function openChangeOrFile(bridge: WorkspaceBridge | null, virtualPath: string): void {
  if (!bridge) return
  const openChange = (bridge as WorkspaceBridge & { openChange?: (path: string) => void })
    .openChange
  if (typeof openChange === 'function') openChange(virtualPath)
  else bridge.openFile(virtualPath)
}

/** Path → store format (separators normalized, no trailing slash) for de-duplication */
function pathKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '')
}

/** Code-ish extension? Drives the row icon (code vs document vs image) */
function kindOf(path: string): 'code' | 'image' | 'doc' {
  const ext = pathKey(path).split('.').pop()?.toLowerCase() ?? ''
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'css', 'scss', 'html', 'vue', 'py', 'go', 'rs', 'java', 'sql', 'sh'].includes(ext)) {
    return 'code'
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) return 'image'
  return 'doc'
}

function FileKindIcon({ path, size = 14 }: { path: string; size?: number }): React.ReactElement {
  const kind = kindOf(path)
  if (kind === 'code') return <RiCodeSSlashLine size={size} />
  if (kind === 'image') return <RiFileImageLine size={size} />
  return <RiFileTextLine size={size} />
}

/** "src/renderer/x.tsx" → "…/renderer/x.tsx" so long paths keep their meaningful tail */
function shortPath(path: string): string {
  // Virtual workspace paths start with "/", which reads better without the leading slash here
  const normalized = pathKey(path).replace(/^\/+/, '')
  if (normalized.length <= 64) return normalized
  const segments = normalized.split('/')
  while (segments.length > 3 && segments.join('/').length > 60) segments.shift()
  return `…/${segments.join('/')}`
}

/** Diameter / stroke of the added-vs-removed ring */
const RING_SIZE = 18
const RING_STROKE = 3

/**
 * Diff ring: a **full base circle** plus a single overlay arc.
 *
 * Two independent arcs left a sub-pixel gap where both stroke caps met (the "red and green ends
 * don't line up" report). A conic-gradient removed that gap but drew the 18px rim through a CSS
 * mask, which rasterized into jagged edges at 1x. Here the base color is continuous underneath,
 * so the overlay's end always lands on its own color instead of showing a dark seam, and Chrome
 * antialiases the SVG stroke at any DPI.
 */
const DiffRing: React.FC<{
  added: number
  removed: number
  addColor: string
  delColor: string
  label: string
}> = ({ added, removed, addColor, delColor, label }) => {
  const total = added + removed
  if (total <= 0) return null
  const center = RING_SIZE / 2
  const radius = (RING_SIZE - RING_STROKE) / 2
  const baseColor = added > 0 ? addColor : delColor
  return (
    <svg
      width={RING_SIZE}
      height={RING_SIZE}
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      role="img"
      aria-label={label}
      shapeRendering="geometricPrecision"
      style={{ flex: '0 0 auto', display: 'block', overflow: 'visible' }}
    >
      <title>{label}</title>
      {/* Continuous base: no cap is exposed at the overlay's end (12 o'clock). */}
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={baseColor}
        strokeWidth={RING_STROKE}
      />
      {/* Removed share, painted over the base from the additions' end back to 12 o'clock. */}
      {added > 0 && removed > 0 && (
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={delColor}
          strokeWidth={RING_STROKE}
          pathLength={100}
          strokeDasharray={`${((removed / total) * 100).toFixed(2)} 100`}
          strokeDashoffset={`${(-(added / total) * 100).toFixed(2)}`}
          transform={`rotate(-90 ${center} ${center})`}
        />
      )}
    </svg>
  )
}

const MessageWorkSummary: React.FC<{ blocks: MessageBlock[]; isDarkMode: boolean }> = ({
  blocks,
  isDarkMode
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const bridge = useWorkspaceBridge()
  const navigate = useNavigate()
  const [expanded, setExpanded] = useState(false)

  const changedFiles = useMemo<{
    rows: ChangedFile[]
    /** Aggregate +/- of multi-file patch cards: belong to the header total, not to a single row */
    aggregateAdded: number
    aggregateRemoved: number
  }>(() => {
    const byPath = new Map<string, ChangedFile>()
    let aggregateAdded = 0
    let aggregateRemoved = 0
    /**
     * Add one changed file. Stats are accumulated per normalized path (editing the same file several
     * times in one turn yields several cards and one row). A row keeps `undefined` stats when the
     * card knows only the aggregate (apply_patch with several files).
     */
    const addRow = (rawPath: string, added?: number, removed?: number): void => {
      const key = pathKey(rawPath)
      const prev = byPath.get(key)
      if (!prev) {
        byPath.set(key, { path: rawPath, added, removed })
        return
      }
      if (added !== undefined || removed !== undefined) {
        prev.added = (prev.added ?? 0) + (added ?? 0)
        prev.removed = (prev.removed ?? 0) + (removed ?? 0)
      }
    }
    for (const block of blocks) {
      if (block.type !== 'tool') continue
      const tool = block.tool
      if (!tool || !EDIT_TOOLS.has(tool.name)) continue
      const card = tool.card
      // Failed calls changed nothing
      if (card?.status === 'error') continue
      const input = (tool.input ?? {}) as Record<string, unknown>
      // str_replace_editor 'view' only reads the file; it is not a change
      if (tool.name === 'str_replace_editor' && input.command === 'view') continue
      const cardAdded = typeof card?.added === 'number' ? card.added : undefined
      const cardRemoved = typeof card?.removed === 'number' ? card.removed : undefined
      if (tool.name === 'apply_patch') {
        // One patch can write several files. The projection only carries the aggregate +/- numbers
        // (per-file stats would need a second diff pass), so the rows list the paths while the
        // header total keeps the aggregate.
        const paths = Array.isArray(card?.paths)
          ? card.paths.filter((path): path is string => typeof path === 'string')
          : []
        if (paths.length > 0) {
          for (const path of paths) addRow(path)
          aggregateAdded += cardAdded ?? 0
          aggregateRemoved += cardRemoved ?? 0
          continue
        }
        // Older cards only carry the first path: fall through to the single-file extraction
      }
      const fallbackInputPath =
        tool.name === 'str_replace_editor' ? input.path : input.file_path
      const rawPath =
        typeof card?.path === 'string' && card.path
          ? card.path
          : typeof fallbackInputPath === 'string'
            ? fallbackInputPath
            : ''
      if (!rawPath.trim()) continue
      addRow(rawPath, cardAdded, cardRemoved)
    }
    return { rows: [...byPath.values()], aggregateAdded, aggregateRemoved }
  }, [blocks])

  const deliverables = useMemo<DeliverableRow[]>(() => collectDeliverables(blocks), [blocks])

  const changedRows = changedFiles.rows
  if (changedRows.length === 0 && deliverables.length === 0) return null

  // Rows carry per-file stats where the cards know them; multi-file patch cards only contribute to
  // the header aggregate, so the header total is "row stats + patch aggregate".
  const totalAdded =
    changedRows.reduce((sum, file) => sum + (file.added ?? 0), 0) + changedFiles.aggregateAdded
  const totalRemoved =
    changedRows.reduce((sum, file) => sum + (file.removed ?? 0), 0) + changedFiles.aggregateRemoved
  const totalChanges = totalAdded + totalRemoved
  const hasStats = totalChanges > 0
  const addColor = isDarkMode ? '#56d364' : '#2da44e'
  const delColor = isDarkMode ? '#ff7b72' : '#e5534b'
  const addPercent = hasStats ? Math.round((totalAdded / totalChanges) * 100) : 0
  const diffLabel = t('harness.assistantMessage.workDiffTip', {
    added: String(totalAdded),
    removed: String(totalRemoved),
    percent: String(addPercent)
  })
  const visibleFiles = expanded ? changedRows : changedRows.slice(0, COLLAPSED_ROWS)
  const hiddenCount = changedRows.length - visibleFiles.length

  /** Deliverables open the plain file; changed-file rows open the pending-change review instead */
  const openFile = (path: string): void => {
    bridge?.openFile(path)
  }
  const openChangedFile = (path: string): void => {
    openChangeOrFile(bridge, path)
  }
  /**
   * Open one validated deliverable: workspace files go to the workspace panel, knowledge-base
   * documents go to the library page (the notes view consumes the one-shot request on mount).
   */
  const openDeliverable = (file: DeliverableRow): void => {
    if (file.documentId !== undefined) {
      requestOpenDocument(file.documentId)
      navigate('/notes')
      return
    }
    if (file.path) openFile(file.path)
  }

  return (
    <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {changedRows.length > 0 && (
        <div
          data-work-summary="changes"
          data-work-files={changedRows.length}
          style={{
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 14,
            overflow: 'hidden',
            background: token.colorFillQuaternary
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              height: 50,
              padding: '0 14px',
              borderBottom: `1px solid ${token.colorBorderSecondary}`
            }}
          >
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: 9,
                flex: '0 0 auto',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: token.colorPrimary,
                background: token.colorPrimaryBg,
                border: `1px solid ${token.colorPrimaryBorder}`
              }}
            >
              <RiCodeSSlashLine size={16} />
            </div>
            <div
              style={{
                minWidth: 0,
                flex: '0 1 auto',
                fontSize: 13.5,
                fontWeight: 650,
                lineHeight: '18px',
                color: token.colorText,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis'
              }}
            >
              {t('harness.assistantMessage.workEditedFiles', {
                count: String(changedRows.length)
              })}
            </div>
            {hasStats && (
              <div
                style={{
                  marginLeft: 'auto',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 9,
                  flex: '0 0 auto'
                }}
              >
                <span
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontFamily: 'ui-monospace, Consolas, monospace',
                    fontSize: 11.5,
                    fontVariantNumeric: 'tabular-nums'
                  }}
                >
                  <span style={{ color: addColor }}>+{totalAdded}</span>
                  <span style={{ color: delColor }}>−{totalRemoved}</span>
                </span>
                <DiffRing
                  added={totalAdded}
                  removed={totalRemoved}
                  addColor={addColor}
                  delColor={delColor}
                  label={diffLabel}
                />
              </div>
            )}
          </div>

          {visibleFiles.map((file) => (
            <button
              key={file.path}
              type="button"
              className="ryt-work-row"
              onClick={() => openChangedFile(file.path)}
              title={file.path}
              disabled={!bridge}
            >
              <span className="ryt-work-row__kind" style={{ color: token.colorTextTertiary }}>
                <FileKindIcon path={file.path} />
              </span>
              <span className="ryt-work-row__path" style={{ color: token.colorTextSecondary }}>
                {shortPath(file.path)}
              </span>
              {/* A multi-file patch card only knows the aggregate +/-: its rows carry no per-file
                  numbers instead of showing a misleading "+0 −0" */}
              {file.added !== undefined || file.removed !== undefined ? (
                <span className="ryt-work-row__stat">
                  <span style={{ color: addColor }}>+{file.added ?? 0}</span>
                  <span style={{ color: delColor }}>−{file.removed ?? 0}</span>
                </span>
              ) : null}
              <span className="ryt-work-chev" style={{ color: token.colorTextTertiary }}>
                <RiArrowRightSLine size={13} />
              </span>
            </button>
          ))}

          {hiddenCount > 0 || expanded ? (
            <button
              type="button"
              className="ryt-work-row ryt-work-row--more"
              onClick={() => setExpanded((prev) => !prev)}
              style={{ color: token.colorTextTertiary, fontSize: 11.5 }}
            >
              <span style={{ display: 'inline-flex', transform: expanded ? 'rotate(180deg)' : 'none' }}>
                <RiArrowDownSLine size={13} />
              </span>
              {expanded
                ? t('harness.assistantMessage.workCollapse')
                : t('harness.assistantMessage.workShowAll', { count: String(hiddenCount) })}
            </button>
          ) : null}
        </div>
      )}

      {deliverables.length > 0 && (
        <div
          data-work-summary="deliverables"
          data-work-deliverables={deliverables.length}
          style={{
            display: 'grid',
            gridTemplateColumns: deliverables.length > 1 ? '1fr 1fr' : '1fr',
            gap: 10
          }}
        >
          {deliverables.map((file) => {
            const isDocument = file.documentId !== undefined
            const title = isDocument
              ? (file.title ??
                t('harness.assistantMessage.workDocumentWithId', {
                  id: String(file.documentId)
                }))
              : (pathKey(file.path ?? '')
                  .split('/')
                  .filter(Boolean)
                  .pop() ?? (file.path ?? ''))
            const subtitle =
              file.description ??
              (isDocument
                ? t('harness.assistantMessage.workLibraryDocument')
                : pathKey(file.path ?? ''))
            return (
              <div
                key={file.key}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '9px 10px',
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: 13,
                  background: token.colorFillQuaternary,
                  minWidth: 0
                }}
              >
                <div
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 9,
                    flex: '0 0 auto',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: token.colorPrimary,
                    background: token.colorPrimaryBg,
                    border: `1px solid ${token.colorPrimaryBorder}`
                  }}
                >
                  {isDocument ? (
                    <RiBookOpenLine size={18} />
                  ) : (
                    <FileKindIcon path={file.path ?? ''} size={18} />
                  )}
                </div>
                <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                  <div
                    style={{
                      fontSize: 12.3,
                      fontWeight: 600,
                      color: token.colorText,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}
                    title={isDocument ? title : file.path}
                  >
                    {title}
                  </div>
                  <div
                    style={{
                      marginTop: 3,
                      fontSize: 10.8,
                      color: token.colorTextTertiary,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}
                    title={subtitle}
                  >
                    {subtitle}
                  </div>
                </div>
                {isDocument ? (
                  <button
                    type="button"
                    onClick={() => openDeliverable(file)}
                    style={{
                      height: 24,
                      padding: '0 9px',
                      borderRadius: 7,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorFillTertiary,
                      color: token.colorTextSecondary,
                      fontSize: 11,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      flex: '0 0 auto'
                    }}
                  >
                    {t('harness.assistantMessage.workOpen')}
                  </button>
                ) : (
                  <OpenWithButton
                    virtualPath={file.path ?? ''}
                    label={t('harness.assistantMessage.workOpen')}
                    onOpenInApp={bridge ? () => openDeliverable(file) : undefined}
                    small
                  />
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default MessageWorkSummary
