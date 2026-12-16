import React, { useEffect, useMemo, useRef, useState } from 'react'
import * as echarts from 'echarts'
import type { EChartsOption } from 'echarts'
import { RiEyeLine, RiEyeOffLine } from '@remixicon/react'
import { useTheme } from '@renderer/hooks/useTheme'
import { useTranslation } from '@renderer/i18n'
import { GraphEntity } from '../../../../../shared/notes/types'
import type { GraphCanvasProps } from '../../../types/notes'

let _chart: echarts.ECharts | null = null
let _container: HTMLDivElement | null = null

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

function getOrCreateChart(container: HTMLDivElement): echarts.ECharts {
  if (_chart && !_chart.isDisposed() && _container === container) return _chart
  if (_chart && !_chart.isDisposed()) _chart.dispose()
  _chart = echarts.init(container)
  _container = container
  return _chart
}

const GraphCanvas: React.FC<GraphCanvasProps> = ({ data, onEntityClick, onEntityDblClick }) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const [hideIsolated, setHideIsolated] = useState(true)
  const [hiddenCats, setHiddenCats] = useState<Record<string, boolean>>({})
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null)
  const { effectiveTheme } = useTheme()
  const { t } = useTranslation()
  const isDarkMode = effectiveTheme === 'dark'

  // Count isolated nodes (no connections) — used by both chart and hint overlay
  // (fix: a new connectedNodes reference was created on every render, so any parent re-render such as
  // selecting an entity re-ran the effect below → full graph rebuild, resetting the zoom/pan viewport)
  const { connectedNodes, isolatedCount } = useMemo(() => {
    const connectedNodeIds = new Set<string>()
    for (const link of data.links) {
      connectedNodeIds.add(String(link.source))
      connectedNodeIds.add(String(link.target))
    }
    const connected = data.nodes.filter((n) => connectedNodeIds.has(n.id))
    return { connectedNodes: connected, isolatedCount: data.nodes.length - connected.length }
  }, [data])

  useEffect(() => {
    if (!containerRef.current || !data) return

    const chart = getOrCreateChart(containerRef.current)
    const cw = containerRef.current.clientWidth || 800
    const ch = containerRef.current.clientHeight || 600
    const cx = cw / 2
    const cy = ch / 2
    const padding = 40
    const maxR = Math.min(cx, cy) - padding

    // If all nodes are isolated, show all to avoid blank canvas
    const nodesToRender = hideIsolated && connectedNodes.length > 0 ? connectedNodes : data.nodes
    const effectiveCount = nodesToRender.length

    // Node size: aggressively shrink for large graphs
    const symbolSize =
      effectiveCount <= 10
        ? 28
        : effectiveCount <= 30
          ? 22
          : effectiveCount <= 80
            ? 16
            : effectiveCount <= 200
              ? 12
              : effectiveCount <= 500
                ? 8
                : 5

    // Sunflower phyllotaxis: optimal disk packing. sqrt(r) ∝ i for constant area density
    const phi = (1 + Math.sqrt(5)) / 2
    const goldenAngle = (2 * Math.PI) / (phi * phi)

    const positionedNodes = nodesToRender.map((node, i) => {
      const r = maxR * Math.sqrt((i + 0.5) / effectiveCount)
      const angle = i * goldenAngle
      return {
        ...node,
        symbolSize,
        x: cx + r * Math.cos(angle),
        y: cy + r * Math.sin(angle),
        fixed: true
      }
    })

    // Dynamic visual scaling based on graph size
    const labelFontSize =
      effectiveCount <= 50 ? 11 : effectiveCount <= 200 ? 9 : effectiveCount <= 500 ? 8 : 7
    const lineWidth = 1
    const neutralLabelColor = isDarkMode
      ? 'rgba(242, 242, 242, 0.82)'
      : 'rgba(17, 17, 19, 0.82)'
    const nodeBorderColor = isDarkMode ? '#141414' : '#ffffff'
    const edgeColor = isDarkMode ? 'rgba(242, 242, 242, 0.16)' : 'rgba(17, 17, 19, 0.14)'
    const edgeFocusColor = isDarkMode ? 'rgba(242, 242, 242, 0.5)' : 'rgba(17, 17, 19, 0.45)'

    // Build node id→name lookup for edge tooltips
    const nodeNameMap = new Map(data.nodes.map((n) => [n.id, n.name]))

    // Filter series data when a category is hovered (show that category + connected nodes)
    let seriesNodes = positionedNodes
    let seriesLinks = data.links.map((l) => ({
      source: l.source,
      target: l.target,
      data: { label: l.label, description: l.description }
    }))

    if (hoveredCategory) {
      const catNodeIds = new Set(
        data.nodes
          .filter((n) => {
            const c = data.categories[n.category]
            return c && c.name === hoveredCategory
          })
          .map((n) => n.id)
      )

      const visibleIds = new Set(catNodeIds)
      for (const link of data.links) {
        const s = String(link.source)
        const t = String(link.target)
        if (catNodeIds.has(s)) visibleIds.add(t)
        if (catNodeIds.has(t)) visibleIds.add(s)
      }

      seriesNodes = positionedNodes.filter((n) => visibleIds.has(n.id))
      seriesLinks = data.links
        .filter((l) => visibleIds.has(String(l.source)) && visibleIds.has(String(l.target)))
        .map((l) => ({
          source: l.source,
          target: l.target,
          data: { label: l.label, description: l.description }
        }))
    }

    const option: EChartsOption = {
      backgroundColor: 'transparent',
      tooltip: {
        confine: true,
        backgroundColor: 'transparent',
        borderWidth: 0,
        padding: 0,
        extraCssText: 'box-shadow: none;',
        formatter: (params: unknown) => {
          const p = params as {
            dataType?: string
            data?: {
              name?: string
              source?: string
              target?: string
              original?: GraphEntity
              data?: {
                label?: string
                description?: string | null
              }
            }
          }
          if (p.dataType === 'node') {
            const desc = p.data?.original?.description
            const name = escapeHtml(String(p.data?.name ?? ''))
            return `<div class="notes-graph-tip"><div class="notes-graph-tip__title">${name}</div>${desc ? `<div class="notes-graph-tip__body">${escapeHtml(t('graph.canvas.tooltipDescription', { description: desc }))}</div>` : ''}</div>`
          }
          if (p.dataType === 'edge') {
            const sourceId = String(p.data?.source ?? '')
            const targetId = String(p.data?.target ?? '')
            const sourceName = nodeNameMap.get(sourceId) || sourceId
            const targetName = nodeNameMap.get(targetId) || targetId
            const label = p.data?.data?.label || ''
            const desc = p.data?.data?.description
            const body = escapeHtml(
              t('graph.canvas.edgeTooltip', {
                source: sourceName,
                relation: label,
                target: targetName
              })
            )
            return `<div class="notes-graph-tip"><div class="notes-graph-tip__title">${body}</div>${desc ? `<div class="notes-graph-tip__body">${escapeHtml(t('graph.canvas.tooltipDescription', { description: desc }))}</div>` : ''}</div>`
          }
          return ''
        }
      },
      legend:
        data.categories.length > 0
          ? {
              show: false,
              data: data.categories.map((c) => c.name),
              selected: Object.fromEntries(
                data.categories.map((c) => [c.name, !hiddenCats[c.name]])
              )
            }
          : undefined,
      series: [
        {
          type: 'graph',
          layout: 'none',
          data: seriesNodes,
          links: seriesLinks,
          categories: data.categories,
          roam: true,
          itemStyle: {
            borderColor: nodeBorderColor,
            borderWidth: 2
          },
          label: {
            show: true,
            position: 'right',
            formatter: '{b}',
            fontSize: labelFontSize,
            color: neutralLabelColor,
            textBorderColor: nodeBorderColor,
            textBorderWidth: 2
          },
          labelLayout: {
            hideOverlap: true
          },
          scaleLimit: {
            min: 0.2,
            max: 6
          },
          lineStyle: {
            color: edgeColor,
            curveness: 0.16,
            width: lineWidth,
            opacity: 1
          },
          emphasis: {
            focus: 'adjacency',
            itemStyle: {
              borderColor: nodeBorderColor,
              borderWidth: 2
            },
            lineStyle: {
              color: edgeFocusColor,
              width: 1.6,
              opacity: 1
            },
            label: {
              show: true,
              fontSize: Math.max(labelFontSize, 11),
              fontWeight: 600
            }
          },
          blur: {
            itemStyle: { opacity: 0 },
            lineStyle: { opacity: 0 },
            label: { show: false }
          }
        }
      ]
    }

    chart.setOption(option, true)

    // Handle click
    const handleClick = (params: unknown): void => {
      const p = params as { dataType?: string; data?: { original?: GraphEntity } }
      if (p.dataType === 'node' && p.data?.original) {
        onEntityClick(p.data.original)
      }
    }
    chart.off('click')
    chart.on('click', handleClick)

    // Handle double click
    if (onEntityDblClick) {
      const handleDblClick = (params: unknown): void => {
        const p = params as { dataType?: string; data?: { original?: GraphEntity } }
        if (p.dataType === 'node' && p.data?.original) {
          onEntityDblClick(p.data.original)
        }
      }
      chart.off('dblclick')
      chart.on('dblclick', handleDblClick)
    }

    // Legend hover is handled by the custom React legend component below
  }, [
    data,
    onEntityClick,
    onEntityDblClick,
    hideIsolated,
    connectedNodes,
    isDarkMode,
    hiddenCats,
    hoveredCategory,
    t
  ])

  // Handle resize
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const ro = new ResizeObserver(() => {
      if (_chart && !_chart.isDisposed()) {
        _chart.resize()
      }
    })
    ro.observe(container)
    return () => {
      ro.disconnect()
    }
  }, [])

  return (
    <div className="notes-graph-canvas">
      <div ref={containerRef} className="notes-graph-canvas__chart" />
      {/* Custom legend — hover to highlight category entities & relationships */}
      {data.categories.length > 0 && (
        <div className="notes-graph-legend custom-scrollbar" role="group">
          {data.categories.map((cat) => {
            const isHidden = Boolean(hiddenCats[cat.name])
            return (
              <button
                key={cat.name}
                type="button"
                className={`notes-graph-legend__item${isHidden ? ' notes-graph-legend__item--muted' : ''}`}
                aria-pressed={!isHidden}
                onMouseEnter={() => {
                  if (isHidden) return
                  setHoveredCategory(cat.name)
                }}
                onMouseLeave={() => {
                  setHoveredCategory(null)
                }}
                onClick={() => {
                  setHoveredCategory(null)
                  setHiddenCats((prev) => ({ ...prev, [cat.name]: !prev[cat.name] }))
                }}
              >
                <span
                  className="notes-graph-legend__dot"
                  style={{ background: cat.itemStyle.color }}
                  aria-hidden
                />
                <span className="notes-graph-legend__label">{cat.name}</span>
              </button>
            )
          })}
        </div>
      )}

      {isolatedCount > 0 && (
        <>
          <button
            type="button"
            className="notes-graph-canvas__toggle"
            title={
              hideIsolated
                ? t('graph.canvas.showIsolated', { count: isolatedCount })
                : t('graph.canvas.hideIsolated', { count: isolatedCount })
            }
            aria-label={
              hideIsolated
                ? t('graph.canvas.showIsolated', { count: isolatedCount })
                : t('graph.canvas.hideIsolated', { count: isolatedCount })
            }
            onClick={() => setHideIsolated(!hideIsolated)}
          >
            {hideIsolated ? <RiEyeOffLine size={15} /> : <RiEyeLine size={15} />}
          </button>
          {hideIsolated && (
            <div className="notes-graph-canvas__badge">
              {t('graph.canvas.isolatedHidden', { count: isolatedCount })}
            </div>
          )}
        </>
      )}
    </div>
  )
}

export default GraphCanvas
