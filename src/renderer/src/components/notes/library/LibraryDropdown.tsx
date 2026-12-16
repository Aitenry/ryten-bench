import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MenuProps } from '@renderer/ui'

type LibraryMenuItems = NonNullable<MenuProps['items']>
type LibraryMenuItem = LibraryMenuItems[number]

interface MenuItemShape {
  key?: React.Key
  label?: React.ReactNode
  icon?: React.ReactNode
  danger?: boolean
  type?: string
  children?: LibraryMenuItems
  onClick?: (info: { key: string; keyPath: string[]; domEvent: React.MouseEvent }) => void
}

interface LibraryDropdownProps {
  items: LibraryMenuItems
  onClick?: MenuProps['onClick']
  placement?: 'bottomLeft' | 'bottomRight'
  minWidth?: number
  /** Match the popup width to the trigger's rendered width (used by the library switcher). */
  matchAnchorWidth?: boolean
  popupClassName?: string
  children: React.ReactElement
}

interface PopupPosition {
  top?: number
  bottom?: number
  left?: number
  right?: number
  width?: number
}

/**
 * Lightweight anchored dropdown for the library UI (no antd popup portal).
 *
 * Renders the menu in a fixed-position portal anchored to the trigger's viewport rect, matching the
 * Quiet menu surfaces and avoiding popup clipping inside the scrollable tree/panel containers.
 */
const LibraryDropdown: React.FC<LibraryDropdownProps> = ({
  items,
  onClick,
  placement = 'bottomRight',
  minWidth = 210,
  matchAnchorWidth = false,
  popupClassName,
  children
}) => {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<PopupPosition>({})
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const popupRef = useRef<HTMLDivElement | null>(null)

  const updatePosition = useCallback((): void => {
    const rect = anchorRef.current?.getBoundingClientRect()
    if (!rect) return
    const openBelow = rect.bottom + 8 < window.innerHeight - 180
    const next: PopupPosition = {}
    if (openBelow) next.top = rect.bottom + 6
    else next.bottom = Math.max(8, window.innerHeight - rect.top + 6)
    const effectiveWidth = matchAnchorWidth ? Math.max(rect.width, minWidth) : minWidth
    if (matchAnchorWidth) next.width = effectiveWidth
    if (placement === 'bottomLeft') {
      next.left = Math.max(8, Math.min(rect.left, window.innerWidth - effectiveWidth - 8))
    } else {
      next.right = Math.max(8, window.innerWidth - rect.right)
    }
    setPosition(next)
  }, [placement, minWidth, matchAnchorWidth])

  useEffect(() => {
    if (!open) return
    updatePosition()
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (!target) return
      if (anchorRef.current?.contains(target) || popupRef.current?.contains(target)) return
      setOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    const handleReflow = (): void => updatePosition()
    document.addEventListener('mousedown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', handleReflow)
    window.addEventListener('scroll', handleReflow, true)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('resize', handleReflow)
      window.removeEventListener('scroll', handleReflow, true)
    }
  }, [open, updatePosition])

  const selectItem = useCallback(
    (item: MenuItemShape, event: React.MouseEvent): void => {
      const key = String(item.key ?? '')
      const info = { key, keyPath: [key], domEvent: event }
      if (typeof item.onClick === 'function') {
        item.onClick(info)
      } else {
        onClick?.(info as never)
      }
      setOpen(false)
    },
    [onClick]
  )

  const renderLeaf = (item: LibraryMenuItem, index: number): React.ReactNode => {
    if (!item) return null
    const shape = item as MenuItemShape
    if (shape.type === 'divider') {
      return <div key={`divider-${index}`} className="notes-lib-menu-divider" role="separator" />
    }
    if (shape.type === 'group') {
      return (
        <div key={`group-${String(shape.key ?? index)}`} className="notes-lib-menu-group">
          {shape.label && <div className="notes-lib-menu-group__title">{shape.label}</div>}
          {shape.children?.map((child, childIndex) => renderLeaf(child, childIndex))}
        </div>
      )
    }
    const key = String(shape.key ?? index)
    return (
      <button
        key={key}
        type="button"
        role="menuitem"
        className={`notes-lib-menu-item${shape.danger ? ' notes-lib-menu-item--danger' : ''}`}
        onClick={(event) => selectItem(shape, event)}
      >
        {shape.icon && <span className="notes-lib-menu-item__icon">{shape.icon}</span>}
        <span className="notes-lib-menu-item__label">{shape.label}</span>
      </button>
    )
  }

  return (
    <span
      ref={anchorRef}
      className="notes-lib-menu-anchor"
      onClick={(event) => {
        event.stopPropagation()
        setOpen((value) => !value)
      }}
    >
      {children}
      {open &&
        createPortal(
          <div
            ref={popupRef}
            className={`notes-lib-menu-pop${popupClassName ? ` ${popupClassName}` : ''}`}
            style={{
              ...position,
              minWidth: matchAnchorWidth ? undefined : minWidth,
              width: matchAnchorWidth ? position.width : undefined
            }}
            role="menu"
            onClick={(event) => event.stopPropagation()}
          >
            {items.map((item, index) => renderLeaf(item, index))}
          </div>,
          document.body
        )}
    </span>
  )
}

export default LibraryDropdown
