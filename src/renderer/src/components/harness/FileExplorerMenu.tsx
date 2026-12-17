import React, { useCallback, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { clampPopupPosition } from '../../utils/harness/workspaceTabLayout'

export interface ExplorerMenuItem {
  key: string
  label: string
  icon?: React.ReactNode
  /** Right-aligned shortcut hint (e.g. `F2`, `Del`) */
  hint?: string
  danger?: boolean
  disabled?: boolean
  onSelect: () => void
}

export type ExplorerMenuEntry = ExplorerMenuItem | { type: 'separator'; key: string }

interface FileExplorerMenuProps {
  x: number
  y: number
  items: ExplorerMenuEntry[]
  ariaLabel: string
  onClose: () => void
}

const MENU_WIDTH = 232
const MENU_ITEM_HEIGHT = 30
const MENU_SEPARATOR_HEIGHT = 11
const MENU_PADDING = 5
const VIEWPORT_PADDING = 8

/**
 * Right-click menu of the workspace explorer.
 *
 * Rendered in a body portal with fixed positioning so the tree's scroll container never clips it;
 * keyboard users land on the first enabled item, move with Up/Down/Home/End, and close with Escape.
 * Outside clicks, page scrolling and window blur also dismiss it.
 */
const FileExplorerMenu: React.FC<FileExplorerMenuProps> = ({ x, y, items, ariaLabel, onClose }) => {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  const position = useMemo(() => {
    const contentHeight =
      MENU_PADDING * 2 +
      items.reduce(
        (total, item) =>
          total +
          ('type' in item && item.type === 'separator' ? MENU_SEPARATOR_HEIGHT : MENU_ITEM_HEIGHT),
        0
      )
    const viewportHeight = window.innerHeight
    const viewportWidth = window.innerWidth
    const height = Math.min(contentHeight, Math.max(80, viewportHeight - VIEWPORT_PADDING * 2))
    return clampPopupPosition({
      x,
      y,
      width: MENU_WIDTH,
      height,
      viewportWidth,
      viewportHeight,
      padding: VIEWPORT_PADDING
    })
  }, [items, x, y])

  const enabledItems = useCallback((): HTMLButtonElement[] => {
    return Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '.rb-explorer-menu__item:not(:disabled)'
      ) ?? []
    )
  }, [])

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const frame = requestAnimationFrame(() => {
      enabledItems()[0]?.focus({ preventScroll: true })
    })
    return () => {
      cancelAnimationFrame(frame)
      const previous = previousFocusRef.current
      if (!previous?.isConnected) return
      // Restore only when nothing else took focus (e.g. an inline input or modal opened by the action).
      if (document.activeElement && document.activeElement !== document.body) return
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) {
          previous.focus({ preventScroll: true })
        }
      })
    }
  }, [enabledItems, x, y])

  useEffect(() => {
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (target && menuRef.current?.contains(target)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    const dismiss = (): void => onClose()
    const onScroll = (event: Event): void => {
      const target = event.target as Node | null
      if (target && menuRef.current?.contains(target)) return
      dismiss()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [onClose])

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const buttons = enabledItems()
    if (buttons.length === 0) return
    const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement)
    let nextIndex: number | null = null
    switch (event.key) {
      case 'ArrowDown':
        nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % buttons.length
        break
      case 'ArrowUp':
        nextIndex =
          activeIndex < 0 ? buttons.length - 1 : (activeIndex - 1 + buttons.length) % buttons.length
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = buttons.length - 1
        break
      default:
        break
    }
    if (nextIndex === null) return
    event.preventDefault()
    event.stopPropagation()
    buttons[nextIndex]?.focus({ preventScroll: true })
  }

  return createPortal(
    <div
      ref={menuRef}
      className="rb-explorer-menu"
      role="menu"
      aria-label={ariaLabel}
      style={{
        left: position.x,
        top: position.y,
        width: MENU_WIDTH,
        maxHeight: `calc(100vh - ${VIEWPORT_PADDING * 2}px)`
      }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={handleMenuKeyDown}
    >
      {items.map((item) => {
        if ('type' in item && item.type === 'separator') {
          return <div key={item.key} className="rb-explorer-menu__separator" role="separator" />
        }
        const menuItem = item as ExplorerMenuItem
        return (
          <button
            key={menuItem.key}
            type="button"
            role="menuitem"
            data-menu-action={menuItem.key}
            className={`rb-explorer-menu__item${menuItem.danger ? ' rb-explorer-menu__item--danger' : ''}`}
            disabled={menuItem.disabled}
            onClick={() => {
              onClose()
              menuItem.onSelect()
            }}
          >
            <span className="rb-explorer-menu__icon" aria-hidden="true">
              {menuItem.icon}
            </span>
            <span className="rb-explorer-menu__label">{menuItem.label}</span>
            {menuItem.hint ? <span className="rb-explorer-menu__hint">{menuItem.hint}</span> : null}
          </button>
        )
      })}
    </div>,
    document.body
  )
}

export default FileExplorerMenu
