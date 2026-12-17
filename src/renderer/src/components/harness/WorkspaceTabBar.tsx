import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RiArrowDownSLine, RiCloseLine, RiFolderOpenLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { getFileIcon } from '../../utils/harness/fileIcons'
import type { FileChangeView } from '../../types/harness/file-change'
import { WORKSPACE_EXPLORER_TAB } from '../../utils/harness/workspaceTabs'
import {
  WORKSPACE_TAB_GAP,
  WORKSPACE_TAB_MAX_WIDTH,
  WORKSPACE_TAB_MIN_WIDTH,
  adjacentTabKey,
  clampPopupPosition,
  clampTabScroll,
  computeWorkspaceTabLayout,
  edgeTabKey,
  pathsToRight,
  scrollTabIndexIntoView,
  tabWheelDelta,
  type WorkspaceTabFile
} from '../../utils/harness/workspaceTabLayout'
import { HARNESS_TOP_BAR_HEIGHT } from '../../utils/harness/topBarLayout'

/**
 * Browser-style workspace tab strip — intentionally hand-built, with no component-library
 * tab/dropdown/tooltip pieces.
 *
 * What "browser-like" means here:
 * - tabs are uniform, shrink down to a readable minimum, then the strip scrolls horizontally
 *   (mouse wheel over the strip scrolls it, like Chrome);
 * - the pinned explorer tab sits left of the scroll area and never scrolls away;
 * - the active tab is connected to the content pane (rounded top corners, no bottom border);
 * - close is offered on the active/hovered tab; middle click closes; right click opens a
 *   browser-style tab menu (close / close others / close to the right / close all);
 * - tabs can be dragged to reorder, keyboard navigation wraps (Left/Right, Home/End, Delete);
 * - an all-tabs button lists every open file when the strip overflows.
 */
export interface WorkspaceTabBarExplorer {
  label: string
  active: boolean
  closable: boolean
  onSelect: () => void
  onClose: () => void
}

interface WorkspaceTabBarProps {
  files: WorkspaceTabFile[]
  activeFilePath: string | null
  explorerTab?: WorkspaceTabBarExplorer
  pendingByPath: Map<string, FileChangeView[]>
  isDarkMode: boolean
  colorBgContainer: string
  colorText: string
  colorTextSecondary: string
  colorTextTertiary: string
  colorBorderSecondary: string
  colorPrimary: string
  onSelectFile: (path: string) => void
  onCloseFile: (path: string) => void
  onCloseOtherFiles?: (keepPath: string) => void
  onCloseFilesToRight?: (path: string) => void
  onCloseAllFiles?: () => void
  onReorderFiles?: (fromPath: string, beforePath: string | null) => void
}

interface ContextMenuState {
  x: number
  y: number
  path: string
}

interface DragState {
  fromPath: string
  overPath: string | null
  edge: 'before' | 'after'
}

const ALL_TABS_MENU_WIDTH = 288
const CONTEXT_MENU_WIDTH = 204
const CONTEXT_MENU_ITEM_HEIGHT = 30
/** Close / close others / close right / separator / close all */
const CONTEXT_MENU_HEIGHT = CONTEXT_MENU_ITEM_HEIGHT * 4 + 24

const pendingCountOf = (pendingByPath: Map<string, FileChangeView[]>, path: string): number =>
  pendingByPath.get(path)?.filter((change) => change.status === 'pending').length ?? 0

const WorkspaceTabBar: React.FC<WorkspaceTabBarProps> = ({
  files,
  activeFilePath,
  explorerTab,
  pendingByPath,
  isDarkMode,
  colorBgContainer,
  colorText,
  colorTextSecondary,
  colorTextTertiary,
  colorBorderSecondary,
  colorPrimary,
  onSelectFile,
  onCloseFile,
  onCloseOtherFiles,
  onCloseFilesToRight,
  onCloseAllFiles,
  onReorderFiles
}) => {
  const { t } = useTranslation()
  const barRef = useRef<HTMLDivElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const explorerRef = useRef<HTMLDivElement | null>(null)
  const allButtonRef = useRef<HTMLButtonElement | null>(null)
  const tabRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const allMenuRef = useRef<HTMLDivElement | null>(null)
  const contextMenuRef = useRef<HTMLDivElement | null>(null)

  const [layout, setLayout] = useState(() =>
    computeWorkspaceTabLayout({ viewportWidth: 0, tabCount: files.length })
  )
  const [scrollLeft, setScrollLeft] = useState(0)
  const [maxScrollLeft, setMaxScrollLeft] = useState(0)
  const [overflowing, setOverflowing] = useState(false)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [allMenuOpen, setAllMenuOpen] = useState(false)
  const [allMenuPos, setAllMenuPos] = useState({ x: 0, y: 0 })
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)

  const activeKey = activeFilePath ?? (explorerTab ? WORKSPACE_EXPLORER_TAB : null)
  const keys = useMemo(
    () => [...(explorerTab ? [WORKSPACE_EXPLORER_TAB] : []), ...files.map((file) => file.path)],
    [explorerTab, files]
  )

  const themeVars = {
    '--ws-tabbar-bg': isDarkMode ? '#202124' : '#e8eaee',
    '--ws-tab-bg': colorBgContainer,
    '--ws-tab-text': colorText,
    '--ws-tab-muted': colorTextSecondary,
    '--ws-tab-faint': colorTextTertiary,
    '--ws-tab-border': colorBorderSecondary,
    '--ws-tab-accent': colorPrimary,
    '--ws-tab-inactive-bg': isDarkMode ? '#26282b' : 'rgba(255,255,255,0.66)',
    '--ws-tab-hover': isDarkMode ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.055)',
    '--ws-tab-divider': isDarkMode ? 'rgba(255,255,255,0.11)' : 'rgba(0,0,0,0.11)',
    '--ws-tab-shadow': isDarkMode ? 'rgba(0,0,0,0.55)' : 'rgba(0,0,0,0.18)'
  } as unknown as React.CSSProperties

  /** Recompute the uniform tab width and the real scroll range after a resize / tab change */
  const measure = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const next = computeWorkspaceTabLayout({
      viewportWidth: viewport.clientWidth,
      tabCount: files.length,
      minWidth: WORKSPACE_TAB_MIN_WIDTH,
      maxWidth: WORKSPACE_TAB_MAX_WIDTH,
      gap: WORKSPACE_TAB_GAP
    })
    setLayout(next)
    const realMax = Math.max(0, viewport.scrollWidth - viewport.clientWidth)
    const maxScrollLeft = Math.max(next.maxScrollLeft, realMax)
    setMaxScrollLeft(maxScrollLeft)
    const nextScroll = clampTabScroll(viewport.scrollLeft, maxScrollLeft)
    if (Math.abs(viewport.scrollLeft - nextScroll) > 0.5) viewport.scrollLeft = nextScroll
    setScrollLeft(nextScroll)
    setOverflowing(realMax > 0 || next.overflows)
  }, [files.length])

  useLayoutEffect(() => {
    measure()
    const bar = barRef.current
    const viewport = viewportRef.current
    const explorer = explorerRef.current
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure())
    if (bar) observer.observe(bar)
    if (viewport) observer.observe(viewport)
    if (explorer) observer.observe(explorer)
    return () => observer.disconnect()
  }, [measure, explorerTab?.label, explorerTab?.closable])

  // Keep the active file tab fully visible when the selection changes (browser behaviour)
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || !activeFilePath) return
    const index = files.findIndex((file) => file.path === activeFilePath)
    if (index < 0) return
    const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth)
    const next = scrollTabIndexIntoView({
      index,
      tabWidth: layout.tabWidth,
      viewportWidth: viewport.clientWidth,
      scrollLeft: viewport.scrollLeft,
      maxScrollLeft,
      gap: WORKSPACE_TAB_GAP
    })
    if (Math.abs(next - viewport.scrollLeft) > 0.5) viewport.scrollLeft = next
    setScrollLeft(next)
  }, [activeFilePath, files, layout.tabWidth])

  useEffect(() => {
    setFocusKey(activeKey)
  }, [activeKey])

  // Chrome translates a vertical wheel over the tab strip into horizontal scrolling.
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const onWheel = (event: WheelEvent): void => {
      if (viewport.scrollWidth <= viewport.clientWidth + 1) return
      const delta = tabWheelDelta(event.deltaY, event.deltaX)
      if (delta === 0) return
      event.preventDefault()
      viewport.scrollLeft += delta
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', onWheel)
  }, [])

  const onViewportScroll = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    setScrollLeft(viewport.scrollLeft)
    setOverflowing(viewport.scrollWidth > viewport.clientWidth + 1)
    setMaxScrollLeft(Math.max(0, viewport.scrollWidth - viewport.clientWidth))
  }, [])

  const focusTab = useCallback((key: string) => {
    setFocusKey(key)
    requestAnimationFrame(() => {
      if (key === WORKSPACE_EXPLORER_TAB) explorerRef.current?.focus()
      else tabRefs.current.get(key)?.focus()
    })
  }, [])

  const selectKey = useCallback(
    (key: string) => {
      if (key === WORKSPACE_EXPLORER_TAB) explorerTab?.onSelect()
      else onSelectFile(key)
      setFocusKey(key)
    },
    [explorerTab, onSelectFile]
  )

  const closeKey = useCallback(
    (key: string) => {
      if (key === WORKSPACE_EXPLORER_TAB) {
        if (explorerTab?.closable) explorerTab.onClose()
        return
      }
      onCloseFile(key)
    },
    [explorerTab, onCloseFile]
  )

  const handleTabKeyDown = useCallback(
    (event: React.KeyboardEvent, key: string) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const next = adjacentTabKey(keys, key, event.key === 'ArrowRight' ? 1 : -1)
        if (next) {
          selectKey(next)
          focusTab(next)
        }
        return
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        const next = edgeTabKey(keys, event.key === 'Home' ? 'first' : 'last')
        if (next) {
          selectKey(next)
          focusTab(next)
        }
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        closeKey(key)
        return
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        selectKey(key)
      }
    },
    [closeKey, focusTab, keys, selectKey]
  )

  const openAllMenu = useCallback(() => {
    const button = allButtonRef.current
    if (!button) return
    if (allMenuOpen) {
      setAllMenuOpen(false)
      return
    }
    setContextMenu(null)
    const rect = button.getBoundingClientRect()
    const height = Math.min(420, 40 + files.length * 32 + 8)
    const pos = clampPopupPosition({
      x: rect.right - ALL_TABS_MENU_WIDTH,
      y: rect.bottom + 6,
      width: ALL_TABS_MENU_WIDTH,
      height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    })
    setAllMenuPos(pos)
    setAllMenuOpen(true)
  }, [allMenuOpen, files.length])

  const openContextMenu = useCallback(
    (event: React.MouseEvent, path: string) => {
      event.preventDefault()
      event.stopPropagation()
      const pos = clampPopupPosition({
        x: event.clientX,
        y: event.clientY,
        width: CONTEXT_MENU_WIDTH,
        height: CONTEXT_MENU_HEIGHT,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      })
      setAllMenuOpen(false)
      setContextMenu({ x: pos.x, y: pos.y, path })
    },
    [files, onCloseAllFiles, onCloseFilesToRight, onCloseOtherFiles]
  )

  // Dismiss popups: outside click / Escape
  useEffect(() => {
    if (!allMenuOpen && !contextMenu) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (!target) return
      if (allMenuRef.current?.contains(target)) return
      if (contextMenuRef.current?.contains(target)) return
      if (allButtonRef.current?.contains(target)) return
      setAllMenuOpen(false)
      setContextMenu(null)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setAllMenuOpen(false)
      setContextMenu(null)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [allMenuOpen, contextMenu])

  // Popups are rendered in a body portal; move focus into them so keyboard users are not stranded
  // on the trigger while Tab walks unrelated page content.
  useEffect(() => {
    if (!allMenuOpen) return
    const frame = requestAnimationFrame(() => {
      allMenuRef.current?.querySelector<HTMLButtonElement>('.ws-tab-all-row')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [allMenuOpen])

  useEffect(() => {
    if (!contextMenu) return
    const frame = requestAnimationFrame(() => {
      contextMenuRef.current
        ?.querySelector<HTMLButtonElement>('.ws-tab-context__item:not(:disabled)')
        ?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [contextMenu])

  const runContextAction = useCallback((action: () => void) => {
    setContextMenu(null)
    action()
  }, [])

  const contextPath = contextMenu?.path ?? null
  const canCloseOthers = Boolean(onCloseOtherFiles && files.length > 1)
  const canCloseRight = Boolean(
    onCloseFilesToRight && contextPath && pathsToRight(files, contextPath).length > 0
  )

  const renderAllMenu = (): React.ReactNode => {
    if (!allMenuOpen) return null
    return createPortal(
      <div
        ref={allMenuRef}
        className="ws-tab-popover ws-tab-popover--all"
        style={{
          ...themeVars,
          position: 'fixed',
          left: allMenuPos.x,
          top: allMenuPos.y,
          width: ALL_TABS_MENU_WIDTH,
          maxHeight: 'min(420px, calc(100vh - 24px))'
        }}
        role="dialog"
        aria-label={t('harness.fileTabs.all')}
      >
        <div className="ws-tab-popover__head">
          <span>{t('harness.fileTabs.all')}</span>
          <span className="ws-tab-popover__count">{files.length}</span>
        </div>
        <div className="ws-tab-popover__list">
          {files.map((file) => {
            const isActive = file.path === activeFilePath
            const pending = pendingCountOf(pendingByPath, file.path)
            const { Icon, color } = getFileIcon(file.path, isDarkMode)
            return (
              <button
                key={file.path}
                type="button"
                className="ws-tab-all-row"
                data-active={isActive ? '1' : '0'}
                onClick={() => {
                  setAllMenuOpen(false)
                  onSelectFile(file.path)
                }}
                title={file.path}
              >
                <span className="ws-tab-all-row__icon">
                  <Icon size={14} style={{ color }} />
                  {file.isDirty ? <span className="ws-tab-dirty" /> : null}
                </span>
                <span className="ws-tab-all-row__name">{file.name}</span>
                {pending > 0 ? <span className="ws-tab-pending">{pending}</span> : null}
              </button>
            )
          })}
        </div>
      </div>,
      document.body
    )
  }

  const renderContextMenu = (): React.ReactNode => {
    if (!contextMenu || !contextPath) return null
    const file = files.find((item) => item.path === contextPath)
    if (!file) return null
    return createPortal(
      <div
        ref={contextMenuRef}
        className="ws-tab-popover ws-tab-context"
        style={{
          ...themeVars,
          position: 'fixed',
          left: contextMenu.x,
          top: contextMenu.y,
          width: CONTEXT_MENU_WIDTH,
          height: CONTEXT_MENU_HEIGHT
        }}
        role="menu"
      >
        <button
          type="button"
          role="menuitem"
          className="ws-tab-context__item"
          onClick={() => runContextAction(() => onCloseFile(file.path))}
        >
          {t('harness.fileTabs.close')}
          <span className="ws-tab-context__hint">{file.name}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className="ws-tab-context__item"
          disabled={!canCloseOthers}
          onClick={() => runContextAction(() => onCloseOtherFiles?.(file.path))}
        >
          {t('harness.fileTabs.closeOthers')}
        </button>
        <button
          type="button"
          role="menuitem"
          className="ws-tab-context__item"
          disabled={!canCloseRight}
          onClick={() => runContextAction(() => onCloseFilesToRight?.(file.path))}
        >
          {t('harness.fileTabs.closeRight')}
        </button>
        <div className="ws-tab-context__separator" aria-hidden="true" />
        <button
          type="button"
          role="menuitem"
          className="ws-tab-context__item"
          disabled={!onCloseAllFiles}
          onClick={() => runContextAction(() => onCloseAllFiles?.())}
        >
          {t('harness.fileTabs.closeAll')}
        </button>
      </div>,
      document.body
    )
  }

  const fileTabs = files.map((file, index) => {
    const isActive = file.path === activeFilePath
    const pending = pendingCountOf(pendingByPath, file.path)
    const { Icon, color } = getFileIcon(file.path, isDarkMode)
    const compact = layout.tabWidth > 0 && layout.tabWidth < 130
    const dropEdge = drag?.overPath === file.path ? drag.edge : undefined
    return (
      <div
        key={file.path}
        ref={(element) => {
          if (element) tabRefs.current.set(file.path, element)
          else tabRefs.current.delete(file.path)
        }}
        className="ws-tab file-tab"
        data-tab-active={isActive ? '1' : '0'}
        data-active={isActive ? '1' : '0'}
        data-compact={compact ? '1' : '0'}
        data-drop={dropEdge}
        role="tab"
        aria-selected={isActive}
        tabIndex={focusKey === file.path ? 0 : -1}
        title={file.path}
        draggable={Boolean(onReorderFiles)}
        style={{ width: layout.tabWidth > 0 ? layout.tabWidth : undefined }}
        onClick={() => {
          setFocusKey(file.path)
          onSelectFile(file.path)
        }}
        onMouseDown={() => setFocusKey(file.path)}
        onFocus={() => setFocusKey(file.path)}
        onKeyDown={(event) => handleTabKeyDown(event, file.path)}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault()
            onCloseFile(file.path)
          }
        }}
        onContextMenu={(event) => openContextMenu(event, file.path)}
        onDragStart={(event) => {
          if (!onReorderFiles) return
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', file.path)
          setDrag({ fromPath: file.path, overPath: null, edge: 'before' })
        }}
        onDragEnd={() => setDrag(null)}
        onDragOver={(event) => {
          if (!onReorderFiles || !drag) return
          event.preventDefault()
          event.stopPropagation()
          event.dataTransfer.dropEffect = 'move'
          const rect = event.currentTarget.getBoundingClientRect()
          const edge = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
          setDrag((current) => (current ? { ...current, overPath: file.path, edge } : current))
        }}
        onDrop={(event) => {
          if (!onReorderFiles || !drag) return
          event.preventDefault()
          event.stopPropagation()
          const edge = drag.edge
          const beforePath = edge === 'before' ? file.path : (files[index + 1]?.path ?? null)
          onReorderFiles(drag.fromPath, beforePath)
          setDrag(null)
        }}
      >
        <span className="ws-tab-icon">
          <Icon size={14} style={{ color }} />
          {file.isDirty ? <span className="ws-tab-dirty" aria-hidden="true" /> : null}
        </span>
        <span className="ws-tab-label">{file.name}</span>
        {pending > 0 && compact ? <span className="ws-tab-pending-dot" aria-hidden="true" /> : null}
        {pending > 0 && !compact ? <span className="ws-tab-pending">{pending}</span> : null}
        <button
          type="button"
          className="ws-tab-close file-tab-close"
          draggable={false}
          title={t('harness.fileTabs.closeTab', { name: file.name })}
          aria-label={t('harness.fileTabs.closeTab', { name: file.name })}
          onClick={(event) => {
            event.stopPropagation()
            onCloseFile(file.path)
          }}
        >
          <RiCloseLine size={14} />
        </button>
      </div>
    )
  })

  return (
    <div
      ref={barRef}
      data-testid="file-tabbar"
      className="ws-tabbar"
      style={{
        ...themeVars,
        /* Same height as the conversation header (shared top-bar metric), so the message area and
           the explorer/editor body start on one horizontal line */
        height: HARNESS_TOP_BAR_HEIGHT
      }}
      role="tablist"
      aria-orientation="horizontal"
      aria-label={t('harness.fileTabs.label')}
      onDragOver={(event) => {
        if (!onReorderFiles || !drag) return
        // Empty strip area: dropping past the last tab moves to the end.
        event.preventDefault()
        setDrag((current) => (current ? { ...current, overPath: null } : current))
      }}
      onDrop={(event) => {
        if (!onReorderFiles || !drag) return
        event.preventDefault()
        onReorderFiles(drag.fromPath, null)
        setDrag(null)
      }}
    >
      <style>{tabBarStyles}</style>
      {explorerTab ? (
        <div
          ref={explorerRef}
          className="ws-tab ws-tab--pinned file-tab"
          data-workspace-explorer-tab="1"
          data-tab-active={explorerTab.active ? '1' : '0'}
          data-active={explorerTab.active ? '1' : '0'}
          role="tab"
          aria-selected={explorerTab.active}
          tabIndex={focusKey === WORKSPACE_EXPLORER_TAB ? 0 : -1}
          title={explorerTab.label}
          onClick={() => {
            setFocusKey(WORKSPACE_EXPLORER_TAB)
            explorerTab.onSelect()
          }}
          onMouseDown={() => setFocusKey(WORKSPACE_EXPLORER_TAB)}
          onFocus={() => setFocusKey(WORKSPACE_EXPLORER_TAB)}
          onKeyDown={(event) => handleTabKeyDown(event, WORKSPACE_EXPLORER_TAB)}
          onAuxClick={(event) => {
            if (event.button === 1 && explorerTab.closable) explorerTab.onClose()
          }}
        >
          <span className="ws-tab-icon">
            <RiFolderOpenLine size={15} style={{ color: '#dcb67a' }} />
          </span>
          <span className="ws-tab-label">{explorerTab.label}</span>
          {explorerTab.closable ? (
            <button
              type="button"
              className="ws-tab-close ws-tab-close--always file-tab-close"
              data-workspace-explorer-close="1"
              title={t('harness.fileExplorer.closeTabTip')}
              aria-label={t('harness.fileExplorer.closeTabTip')}
              onClick={(event) => {
                event.stopPropagation()
                explorerTab.onClose()
              }}
            >
              <RiCloseLine size={14} />
            </button>
          ) : null}
        </div>
      ) : null}

      <div
        ref={viewportRef}
        className="ws-tabbar-viewport"
        onScroll={onViewportScroll}
        data-overflowing={overflowing ? '1' : '0'}
        data-scroll-left={scrollLeft > 1 ? '1' : '0'}
        data-scroll-right={overflowing && scrollLeft < maxScrollLeft - 1 ? '1' : '0'}
      >
        <div className="ws-tabbar-track">{fileTabs}</div>
      </div>

      {files.length > 0 ? (
        <button
          ref={allButtonRef}
          type="button"
          className="ws-tabbar-all"
          data-open={allMenuOpen ? '1' : '0'}
          title={t('harness.fileTabs.allTip')}
          aria-label={t('harness.fileTabs.allTip')}
          aria-haspopup="dialog"
          aria-expanded={allMenuOpen}
          onClick={openAllMenu}
        >
          <RiArrowDownSLine size={16} />
        </button>
      ) : null}

      {renderAllMenu()}
      {renderContextMenu()}
    </div>
  )
}

const tabBarStyles = `
.ws-tabbar {
  display: flex;
  align-items: center;
  position: relative;
  flex-shrink: 0;
  padding: 0 6px;
  background: var(--ws-tabbar-bg);
  box-shadow: inset 0 -1px 0 var(--ws-tab-border);
  user-select: none;
  font-family: inherit;
}
.ws-tabbar-viewport {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
}
.ws-tabbar-viewport::-webkit-scrollbar { display: none; }
.ws-tabbar-viewport[data-scroll-left='1'] { box-shadow: inset 14px 0 14px -14px var(--ws-tab-shadow); }
.ws-tabbar-viewport[data-scroll-right='1'] { box-shadow: inset -14px 0 14px -14px var(--ws-tab-shadow); }
.ws-tabbar-viewport[data-scroll-left='1'][data-scroll-right='1'] {
  box-shadow: inset 14px 0 14px -14px var(--ws-tab-shadow), inset -14px 0 14px -14px var(--ws-tab-shadow);
}
.ws-tabbar-track { display: flex; align-items: center; height: 100%; gap: 4px; }
.ws-tab {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  margin: 0;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: var(--ws-tab-inactive-bg);
  color: var(--ws-tab-muted);
  font: inherit;
  font-size: 12.5px;
  line-height: 1;
  text-align: left;
  cursor: default;
  flex: 0 0 auto;
  min-width: 0;
  box-sizing: border-box;
  outline: none;
}
.ws-tab:hover {
  background: var(--ws-tab-hover);
  border-color: var(--ws-tab-divider);
  color: var(--ws-tab-text);
}
.ws-tab:focus-visible { box-shadow: inset 0 0 0 2px var(--ws-tab-accent); }
.ws-tab[data-active='1'] {
  background: var(--ws-tab-bg);
  color: var(--ws-tab-text);
  border-color: var(--ws-tab-border);
  box-shadow: 0 1px 3px var(--ws-tab-shadow);
  font-weight: 500;
  z-index: 2;
}
.ws-tab[data-active='1']:focus-visible {
  box-shadow: 0 1px 3px var(--ws-tab-shadow), inset 0 0 0 2px var(--ws-tab-accent);
}
.ws-tab[data-drop='before'] { box-shadow: inset 2px 0 0 var(--ws-tab-accent); }
.ws-tab[data-drop='after'] { box-shadow: inset -2px 0 0 var(--ws-tab-accent); }
.ws-tab--pinned {
  margin-right: 4px;
  background: var(--ws-tab-inactive-bg);
  border-color: var(--ws-tab-divider);
  color: var(--ws-tab-text);
  max-width: 190px;
}
.ws-tab--pinned[data-active='1'] { background: var(--ws-tab-bg); }
.ws-tab-icon {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
}
.ws-tab-dirty {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #e3a008;
  border: 1px solid var(--ws-tab-bg);
}
.ws-tab-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-tab-pending {
  flex: 0 0 auto;
  height: 15px;
  min-width: 15px;
  padding: 0 4px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 9.5px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: #2f6b4f;
  background: rgba(70,150,100,.16);
}
.ws-tab[data-compact='1'] { gap: 5px; padding: 0 6px 0 8px; }
.ws-tab-pending-dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #4a9f6b;
}
.ws-tab-close {
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ws-tab-faint);
  display: grid;
  place-items: center;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity .12s ease, background .12s ease;
}
.ws-tab:hover .ws-tab-close,
.ws-tab[data-active='1'] .ws-tab-close,
.ws-tab:focus-visible .ws-tab-close { opacity: 1; pointer-events: auto; }
.ws-tab-close--always { opacity: 1; pointer-events: auto; }
.ws-tab-close:hover { background: var(--ws-tab-hover); color: var(--ws-tab-text); }
.ws-tabbar-all {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  margin: 0 0 0 2px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ws-tab-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.ws-tabbar-all:hover,
.ws-tabbar-all[data-open='1'] { background: var(--ws-tab-hover); color: var(--ws-tab-text); }
.ws-tab-popover {
  z-index: 80;
  border: 1px solid var(--rb-confirm-border, var(--ws-tab-border));
  border-radius: 14px;
  background: var(--rb-popup-bg, var(--ws-tab-bg));
  color: var(--ws-tab-text);
  box-shadow: var(--rb-shadow-secondary, 0 14px 38px var(--ws-tab-shadow));
  padding: 6px;
  overflow: hidden;
  font-size: 13px;
}
.ws-tab-popover--all { display: flex; flex-direction: column; }
.ws-tab-popover__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px 8px;
  color: var(--ws-tab-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: .02em;
}
.ws-tab-popover__count {
  min-width: 18px;
  height: 16px;
  padding: 0 5px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--ws-tab-hover);
  font-variant-numeric: tabular-nums;
}
.ws-tab-popover__list { min-height: 0; overflow-y: auto; }
.ws-tab-all-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 7px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ws-tab-muted);
  text-align: left;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.ws-tab-all-row:hover,
.ws-tab-all-row:focus-visible { background: var(--ws-tab-hover); color: var(--ws-tab-text); outline: none; }
.ws-tab-all-row[data-active='1'] { background: var(--ws-tab-hover); color: var(--ws-tab-text); }
.ws-tab-all-row__icon { position: relative; display: flex; flex: 0 0 auto; }
.ws-tab-all-row__name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-tab-context { padding: 6px; display: flex; flex-direction: column; }
.ws-tab-context__item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ws-tab-muted);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}
.ws-tab-context__item:hover:not(:disabled),
.ws-tab-context__item:focus-visible:not(:disabled) { background: var(--ws-tab-hover); color: var(--ws-tab-text); outline: none; }
.ws-tab-context__item:disabled { opacity: .42; cursor: default; }
.ws-tab-context__hint { margin-left: auto; max-width: 96px; overflow: hidden; text-overflow: ellipsis; color: var(--ws-tab-faint); font-size: 10.5px; }
.ws-tab-context__separator { height: 1px; margin: 5px 6px; background: var(--ws-tab-divider); }
`

export default WorkspaceTabBar
