import React from 'react'
import { RiBrain4Line } from '@remixicon/react'
import { Trans, useTranslation } from '@renderer/i18n'
import { ShinyIcon } from '@renderer/components/effects/ShinyText'
import { MONO_FONT, TruncatedTooltipText } from './TruncatedTooltipText'
import type { ToolCall } from '../../../../../shared/harness/types'

// ── Mnemon memory tool custom cards ──────────────────────────────────
// Read side (recall / inspect memory): memory_recall / memory_document_search / memory_related /
//   memory_spaces / mnemon_status
// Write side (persist / maintain memory): memory_hot / memory_remember / memory_document_manage /
//   memory_forget / memory_link / memory_space_*
//
// The tables and the renderer live at module scope: they used to be declared inside
// AssistantMessage and were rebuilt on every render (the renderer was a ~460-line closure).

/** Read side: recall / inspect memory (exported for the message component's branch selection) */
export const MEMORY_READ_TOOLS = new Set([
  'memory_recall',
  'memory_document_search',
  'memory_related',
  'memory_spaces',
  'mnemon_status'
])

/** Write side: persist / maintain memory (exported for the message component's branch selection) */
export const MEMORY_WRITE_TOOLS = new Set([
  'memory_hot',
  'memory_remember',
  'memory_document_manage',
  'memory_forget',
  'memory_link',
  'memory_space_create',
  'memory_space_update',
  'memory_space_merge'
])

/** Localized tool labels (card titles): only the message keys are stored, resolved with the
 * component's t */
const MEMORY_TOOL_TITLES = {
  mnemon_status: 'harness.assistantMessage.memoryStatus',
  memory_spaces: 'harness.assistantMessage.memorySpaces',
  memory_recall: 'harness.assistantMessage.memoryRecall',
  memory_document_search: 'harness.assistantMessage.memoryDocumentSearch',
  memory_related: 'harness.assistantMessage.memoryRelated'
} as const

/** Truncate long text (for memory entries / summaries) */
const clampText = (text: string, max = 300): string =>
  text.length > max ? `${text.slice(0, max)}…` : text

/** Theme colors the memory cards read (passed explicitly so the card stays presentational) */
export interface MemoryToolCardStyle {
  colorText: string
  colorTextSecondary: string
  colorTextTertiary: string
  colorFillAlter: string
  /** Collapse background already resolved from the theme by the parent */
  collapseBg: string
}

export interface MemoryToolCardProps {
  tool: ToolCall
  /** Nested subagent rendering: one size smaller */
  isNested?: boolean
  style: MemoryToolCardStyle
}

export interface MemoryToolInProgressCardProps {
  tool: ToolCall
  /** Nested subagent rendering: one size smaller */
  isNested?: boolean
  progress: 'preparing' | 'executing'
  style: Pick<MemoryToolCardStyle, 'colorTextSecondary' | 'collapseBg'>
}

/** Render an mnemon_* memory tool as a custom card: each tool has its own kind of content and
 * storage paths are never shown */
export const MemoryToolCard: React.FC<MemoryToolCardProps> = ({
  tool,
  isNested = false,
  style
}) => {
  const { t } = useTranslation()
  const { colorText, colorTextSecondary, colorTextTertiary, colorFillAlter, collapseBg } = style
  const size = isNested ? 14 : 16
  const fontSize = isNested ? '12px' : '13px'
  const smallFont = isNested ? '11px' : '12px'
  const query = (tool.input as Record<string, unknown>)?.query as string | undefined

  // Parse the tool output JSON safely
  let parsed: Record<string, unknown> | null = null
  if (tool.output) {
    try {
      parsed = JSON.parse(tool.output) as Record<string, unknown>
    } catch {
      parsed = null
    }
  }
  const asList = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? (v as Record<string, unknown>[]) : []

  /** Shared entry row: primary text + meta line + optional badge (separated by hairlines) */
  const renderEntry = (
    entryKey: number,
    primary: string,
    meta?: string,
    badge?: { text: string; active?: boolean }
  ): React.ReactNode => (
    <div
      key={entryKey}
      className="flex items-start gap-2 py-1.5 first:pt-0"
      style={{
        borderTop: entryKey === 0 ? 'none' : `1px solid ${colorFillAlter}`
      }}
    >
      <div className="flex-1 min-w-0">
        <div style={{ color: colorText, fontSize }} className="whitespace-pre-wrap break-words">
          {clampText(primary)}
        </div>
        {meta ? (
          <div className="mt-0.5" style={{ color: colorTextTertiary, fontSize: smallFont }}>
            {meta}
          </div>
        ) : null}
      </div>
      {badge ? (
        <span
          className="shrink-0 rounded px-1.5 py-0.5 mt-px"
          style={{
            background: badge.active ? 'rgba(82,196,26,0.12)' : colorFillAlter,
            color: badge.active ? '#52c41a' : colorTextSecondary,
            fontSize: isNested ? '10px' : '11px'
          }}
        >
          {badge.text}
        </span>
      ) : null}
    </div>
  )

  /** Card shell: icon + title + header stats + query + content */
  const shell = (
    title: string,
    headExtra: React.ReactNode,
    body: React.ReactNode
  ): React.ReactNode => (
    <div
      style={{
        background: collapseBg,
        border: 'var(--ant-line-width) var(--ant-line-type) var(--ant-color-border)',
        marginBottom: isNested ? '4px' : '6px',
        borderRadius: '8px',
        padding: '8px 12px'
      }}
      className="rounded-lg"
    >
      <div className="flex items-center gap-2 mb-1">
        <RiBrain4Line size={size} style={{ color: colorTextSecondary, flexShrink: 0 }} />
        <span style={{ color: colorTextSecondary, fontSize, fontWeight: 500, flexShrink: 0 }}>
          {title}
        </span>
        {headExtra}
        {query ? (
          <span
            style={{ color: colorTextTertiary, fontSize: smallFont }}
            className="truncate text-right"
            title={query}
          >
            {t('harness.assistantMessage.queryQuote', { query: clampText(query, 60) })}
          </span>
        ) : null}
      </div>
      <div className="max-h-64 overflow-y-auto harness-scrollbar pl-0.5">{body}</div>
    </div>
  )

  /** Empty state row */
  const empty = (text: string): React.ReactNode => (
    <div style={{ color: colorTextTertiary, fontSize: smallFont }} className="py-0.5">
      {text}
    </div>
  )

  // ── mnemon_status: memory status overview ──
  if (tool.name === 'mnemon_status') {
    const activeSpaces = asList(parsed?.active_spaces)
    const rows: [string, string][] = [
      [
        t('harness.assistantMessage.memorySpaces'),
        t('harness.assistantMessage.memoryBodyActivate', {
          active: parsed?.memory_bodies_active ?? 0,
          total: parsed?.memory_bodies_total ?? 0
        })
      ],
      [
        t('harness.assistantMessage.memoryBodyHot'),
        parsed?.runtime_memory_configured
          ? t('common.state.configured')
          : t('common.state.notConfigured')
      ],
      [
        t('harness.assistantMessage.memoryBodyDocuments'),
        parsed?.documents_configured
          ? t('common.state.configured')
          : t('common.state.notConfigured')
      ]
    ]
    return shell(
      t(MEMORY_TOOL_TITLES.mnemon_status),
      null,
      <div>
        {parsed ? (
          <>
            {rows.map(([label, value], i) => (
              <div
                key={label}
                className="flex items-center justify-between py-1"
                style={{
                  borderTop: i === 0 ? 'none' : `1px solid ${colorFillAlter}`
                }}
              >
                <span style={{ color: colorTextSecondary, fontSize: smallFont }}>{label}</span>
                <span style={{ color: colorTextTertiary, fontSize: smallFont }}>{value}</span>
              </div>
            ))}
            {activeSpaces.length > 0 ? (
              <div className="flex flex-wrap gap-1 pt-1.5">
                {activeSpaces.map((s, i) => (
                  <span
                    key={i}
                    className="rounded px-1.5 py-0.5"
                    style={{
                      background: colorFillAlter,
                      color: colorTextSecondary,
                      fontSize: isNested ? '10px' : '11px'
                    }}
                  >
                    {String(
                      s.name ??
                        t('harness.assistantMessage.memoryBodySpaceFallback', {
                          index: i + 1
                        })
                    )}{' '}
                    ·{' '}
                    {t('harness.assistantMessage.memoryBodyInsights', {
                      count: Number(s.totalInsights ?? 0)
                    })}
                  </span>
                ))}
              </div>
            ) : null}
          </>
        ) : (
          empty(t('harness.assistantMessage.statusParseFailed'))
        )}
      </div>
    )
  }

  // ── memory_spaces: memory space catalog ──
  if (tool.name === 'memory_spaces') {
    const bodies = asList(parsed?.bodies)
    return shell(
      t(MEMORY_TOOL_TITLES.memory_spaces),
      parsed ? (
        <span style={{ color: colorTextTertiary, fontSize: smallFont, flexShrink: 0 }}>
          <Trans
            i18nKey="harness.assistantMessage.memoryBodyTotalActive"
            values={{
              total: Number(parsed.total ?? 0),
              active: Number(parsed.activeCount ?? 0)
            }}
            components={{ mono: <span style={{ fontFamily: MONO_FONT }} /> }}
          />
        </span>
      ) : null,
      bodies.length === 0 ? (
        empty(t('harness.assistantMessage.memoryBodyEmpty'))
      ) : (
        <div>
          {bodies.map((b, i) => (
            <div
              key={i}
              className="flex items-start gap-2 py-1.5 first:pt-0"
              style={{
                borderTop: i === 0 ? 'none' : `1px solid ${colorFillAlter}`
              }}
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    style={{ color: colorText, fontSize, fontWeight: 500 }}
                    className="truncate"
                    title={String(b.name ?? '')}
                  >
                    {String(b.name ?? t('harness.assistantMessage.memoryBodyUnnamed'))}
                  </span>
                  <span
                    className="shrink-0 rounded px-1.5 py-px"
                    style={{
                      background: b.active ? 'rgba(82,196,26,0.12)' : colorFillAlter,
                      color: b.active ? '#52c41a' : colorTextTertiary,
                      fontSize: isNested ? '10px' : '11px'
                    }}
                  >
                    {b.active
                      ? t('harness.assistantMessage.memoryBodyActive')
                      : t('harness.assistantMessage.memoryBodyInactive')}
                  </span>
                </div>
                {b.description ? (
                  <div
                    className="mt-0.5 truncate"
                    style={{ color: colorTextTertiary, fontSize: smallFont }}
                    title={String(b.description)}
                  >
                    {String(b.description)}
                  </div>
                ) : null}
              </div>
              <span
                style={{
                  color: colorTextTertiary,
                  fontSize: smallFont,
                  flexShrink: 0
                }}
              >
                <Trans
                  i18nKey="harness.assistantMessage.memoryBodyInsights"
                  count={Number(b.totalInsights ?? 0)}
                  components={{ mono: <span style={{ fontFamily: MONO_FONT }} /> }}
                />
              </span>
            </div>
          ))}
        </div>
      )
    )
  }

  // ── memory_recall: recalled memory entries ──
  if (tool.name === 'memory_recall') {
    const results = asList(parsed?.results)
    return shell(
      t(MEMORY_TOOL_TITLES.memory_recall),
      results.length > 0 ? (
        <span style={{ color: colorTextTertiary, fontSize: smallFont, flexShrink: 0 }}>
          <Trans
            i18nKey="harness.assistantMessage.memoryBodyCount"
            count={results.length}
            components={{ mono: <span style={{ fontFamily: MONO_FONT }} /> }}
          />
        </span>
      ) : null,
      results.length === 0 ? (
        empty(
          typeof parsed?.hint === 'string'
            ? String(parsed.hint)
            : t('harness.assistantMessage.memoryRecallEmpty')
        )
      ) : (
        <div>
          {results.map((item, i) => {
            const primary = String(item.content ?? '')
            const meta = [
              typeof item.memory_body_name === 'string'
                ? t('harness.assistantMessage.memoryEntrySource', {
                    name: item.memory_body_name
                  })
                : '',
              typeof item.score === 'number'
                ? t('harness.assistantMessage.memoryEntryScore', {
                    score: item.score.toFixed(2)
                  })
                : ''
            ]
              .filter(Boolean)
              .join(' · ')
            return renderEntry(
              i,
              primary,
              meta || undefined,
              typeof item.category === 'string' ? { text: item.category, active: false } : undefined
            )
          })}
        </div>
      )
    )
  }

  // ── memory_document_search: project document search ──
  if (tool.name === 'memory_document_search') {
    const results = asList(parsed?.results)
    return shell(
      t(MEMORY_TOOL_TITLES.memory_document_search),
      results.length > 0 ? (
        <span style={{ color: colorTextTertiary, fontSize: smallFont, flexShrink: 0 }}>
          <Trans
            i18nKey="harness.assistantMessage.memoryDocumentCount"
            count={results.length}
            components={{ mono: <span style={{ fontFamily: MONO_FONT }} /> }}
          />
        </span>
      ) : null,
      results.length === 0 ? (
        empty(t('harness.assistantMessage.memoryDocumentEmpty'))
      ) : (
        <div>
          {results.map((item, i) => {
            const title = String(item.title ?? '')
            const excerpt =
              (typeof item.excerpt === 'string' && item.excerpt) ||
              (typeof item.description === 'string' && item.description) ||
              ''
            return (
              <div
                key={i}
                className="py-1.5 first:pt-0"
                style={{
                  borderTop: i === 0 ? 'none' : `1px solid ${colorFillAlter}`
                }}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    style={{ color: colorText, fontSize, fontWeight: 500 }}
                    className="truncate"
                    title={title}
                  >
                    {clampText(title, 80)}
                  </span>
                  {item.status ? (
                    <span
                      className="shrink-0 rounded px-1.5 py-px"
                      style={{
                        background:
                          item.status === 'active' ? 'rgba(82,196,26,0.12)' : colorFillAlter,
                        color: item.status === 'active' ? '#52c41a' : colorTextTertiary,
                        fontSize: isNested ? '10px' : '11px'
                      }}
                    >
                      {item.status === 'active'
                        ? t('harness.assistantMessage.memoryDocumentActive')
                        : item.status === 'archived'
                          ? t('harness.assistantMessage.memoryDocumentArchived')
                          : String(item.status)}
                    </span>
                  ) : null}
                </div>
                {excerpt ? (
                  <div className="mt-0.5" style={{ color: colorTextTertiary, fontSize: smallFont }}>
                    {clampText(excerpt, 120)}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )
    )
  }

  // ── memory_related: related memory traversal ──
  if (tool.name === 'memory_related') {
    const results = asList(parsed?.results)
    return shell(
      t(MEMORY_TOOL_TITLES.memory_related),
      results.length > 0 ? (
        <span style={{ color: colorTextTertiary, fontSize: smallFont, flexShrink: 0 }}>
          <Trans
            i18nKey="harness.assistantMessage.memoryBodyCount"
            count={results.length}
            components={{ mono: <span style={{ fontFamily: MONO_FONT }} /> }}
          />
        </span>
      ) : null,
      results.length === 0 ? (
        empty(t('harness.assistantMessage.memoryRelatedEmpty'))
      ) : (
        <div>
          {results.map((item, i) => {
            const primary = String(item.content ?? '')
            const meta = [
              typeof item.edge_type === 'string' ? item.edge_type : '',
              typeof item.depth === 'number'
                ? t('harness.assistantMessage.memoryEntryDepth', { depth: item.depth })
                : ''
            ]
              .filter(Boolean)
              .join(' · ')
            return renderEntry(i, primary, meta || undefined)
          })}
        </div>
      )
    )
  }

  // ── Write side: persist / maintain results ──
  const writeBody = (): React.ReactNode => {
    // memory_remember: JSON output, shows where the entry was persisted
    if (tool.name === 'memory_remember' && parsed) {
      const category =
        typeof parsed.category === 'string'
          ? t('harness.assistantMessage.memoryCategory', { category: parsed.category })
          : ''
      const importance =
        typeof parsed.importance === 'number'
          ? t('harness.assistantMessage.memoryImportance', { importance: parsed.importance })
          : ''
      return (
        <div>
          <div style={{ color: colorText, fontSize }}>
            {t('harness.assistantMessage.memoryRemembered', {
              name: String(parsed.memory_body_name ?? t('harness.assistantMessage.memorySpaces'))
            })}
          </div>
          {category || importance ? (
            <div className="mt-0.5" style={{ color: colorTextTertiary, fontSize: smallFont }}>
              {[category, importance].filter(Boolean).join(' · ')}
            </div>
          ) : null}
        </div>
      )
    }
    return (
      <div style={{ color: colorText, fontSize }} className="whitespace-pre-wrap break-words">
        {clampText(tool.output, 500)}
      </div>
    )
  }
  // Note: memory_remember returns **plain text** (not JSON), so a failed JSON parse must not
  // show "cannot parse" — writeBody itself falls back to "JSON first, otherwise show as is"
  return shell(t('harness.assistantMessage.memoryWrite'), null, writeBody())
}

/** In-progress card for an mnemon memory tool: brain icon + title + status suffix, with the
 * gloss sweeping (a completed call still renders its dedicated result card) */
export const MemoryToolInProgressCard: React.FC<MemoryToolInProgressCardProps> = ({
  tool,
  isNested = false,
  progress,
  style
}) => {
  const { t } = useTranslation()
  const { colorTextSecondary, collapseBg } = style
  const size = isNested ? 14 : 16
  const fontSize = isNested ? '12px' : '13px'
  const title = MEMORY_TOOL_TITLES[tool.name]
    ? t(MEMORY_TOOL_TITLES[tool.name])
    : MEMORY_WRITE_TOOLS.has(tool.name)
      ? t('harness.assistantMessage.memoryWrite')
      : t('harness.assistantMessage.memoryTool')
  const status =
    progress === 'preparing'
      ? ` · ${t('harness.assistantMessage.toolPreparing')}`
      : ` · ${t('harness.assistantMessage.toolExecuting')}`
  return (
    <div
      style={{
        background: collapseBg,
        border: 'var(--ant-line-width) var(--ant-line-type) var(--ant-color-border)',
        marginBottom: isNested ? '4px' : '6px',
        borderRadius: '8px',
        padding: '8px 12px',
        display: 'flex',
        alignItems: 'center',
        gap: '8px'
      }}
      className="rounded-lg"
    >
      <ShinyIcon icon={RiBrain4Line} size={size} baseColor={colorTextSecondary} />
      <TruncatedTooltipText
        text={`${title}${status}`}
        shinyBaseColor={colorTextSecondary}
        style={{ color: colorTextSecondary, fontSize }}
      />
    </div>
  )
}
