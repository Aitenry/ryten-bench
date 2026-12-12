import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Input, Modal, theme } from '@renderer/ui'
import { RiSearchLine } from '@remixicon/react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from '@renderer/i18n'
import PluginIcon from '@renderer/components/system/PluginIcon'
import {
  usePluginBadges,
  usePluginRoutes,
  usePlugins
} from '@renderer/plugin-host/PluginHostContext'
import { PLUGIN_QUICK_SWITCHER_OPEN_EVENT } from './pluginQuickSwitcherEvents'

/**
 * **Plugin quick switcher** (Ctrl/Cmd+K): a floating search box that lists plugins which have a
 * page, and opens the selected one.
 *
 * Why this instead of a sidebar entry: the shell navigation is a fixed list owned by core (the old
 * plugin `menu` registry had no consumer and was removed), and letting plugins insert sidebar items
 * made the shell order unpredictable. A single search surface keeps the navigation stable while
 * still giving every plugin page a keyboard-reachable entry point.
 *
 * Visual parity: plugin icons use the same `PluginIcon` as the plugin center (repository card /
 * detail page), so a plugin looks identical in both places — same `plugin://` image / brand glyph /
 * id-hashed gradient + puzzle fallback, just at list scale.
 *
 * Scope: only **enabled** plugins with a registered route appear; a plugin without a page has
 * nothing to open. The unread count a plugin set through `ctx.use('badge').set(n)` is shown next to
 * its row (the only place it is surfaced now).
 */
export const PluginQuickSwitcher: React.FC = () => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { token } = theme.useToken()
  const plugins = usePlugins()
  const routes = usePluginRoutes()
  const badges = usePluginBadges()

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const activeRowRef = useRef<HTMLButtonElement | null>(null)

  /** First registered route per plugin (a plugin may register several; the switcher opens the first) */
  const routeByPlugin = useMemo(() => {
    const map = new Map<string, string>()
    for (const route of routes) {
      if (!map.has(route.pluginId)) map.set(route.pluginId, route.path)
    }
    return map
  }, [routes])

  const items = useMemo(() => {
    const q = query.trim().toLowerCase()
    return plugins
      .filter((descriptor) => descriptor.enabled && routeByPlugin.has(descriptor.manifest.id))
      .map((descriptor) => {
        const manifest = descriptor.manifest
        return {
          id: manifest.id,
          name: manifest.name || manifest.id,
          description: manifest.description ?? '',
          icon: manifest.icon,
          iconName: manifest.iconName,
          badge: badges[manifest.id] ?? 0,
          path: routeByPlugin.get(manifest.id) as string
        }
      })
      .filter(
        (item) =>
          q === '' || `${item.name} ${item.id} ${item.description}`.toLowerCase().includes(q)
      )
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [plugins, routeByPlugin, badges, query])

  // Reset the interaction state each time the switcher opens
  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(0)
  }, [open])

  // Keep the highlight inside the (shrinking) result list
  useEffect(() => {
    setActive((current) => (items.length === 0 ? 0 : Math.min(current, items.length - 1)))
  }, [items.length])

  // Keep the highlighted row visible while arrowing through a longer list
  useEffect(() => {
    if (!open) return
    activeRowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [active, open, items.length])

  // Ctrl/Cmd+K toggles the switcher from anywhere in the shell
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.ctrlKey || event.metaKey
      if (!mod || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() !== 'k') return
      // Do not hijack Ctrl/Cmd+K inside editors/inputs: TipTap uses it for "insert link", and a
      // rich-text editor losing that shortcut is worse than the switcher being one Esc away.
      const target = event.target as HTMLElement | null
      const inEditable =
        !!target &&
        (target.isContentEditable ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      if (inEditable && !open) return
      event.preventDefault()
      setOpen((value) => !value)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  // Visible entry point ("More" menu → plugin search): the shortcut alone was not discoverable
  useEffect(() => {
    const onOpenRequest = (): void => setOpen(true)
    window.addEventListener(PLUGIN_QUICK_SWITCHER_OPEN_EVENT, onOpenRequest)
    return () => window.removeEventListener(PLUGIN_QUICK_SWITCHER_OPEN_EVENT, onOpenRequest)
  }, [])

  const choose = useCallback(
    (index: number): void => {
      const item = items[index]
      if (!item) return
      setOpen(false)
      navigate(item.path)
    },
    [items, navigate]
  )

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (items.length > 0) setActive((current) => (current + 1) % items.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (items.length > 0) setActive((current) => (current - 1 + items.length) % items.length)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      choose(active)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    }
  }

  /** Highlight the matched part of a name (plain text, so no HTML escaping concerns) */
  const highlight = (text: string): React.ReactNode => {
    const q = query.trim()
    if (!q) return text
    const index = text.toLowerCase().indexOf(q.toLowerCase())
    if (index < 0) return text
    return (
      <>
        {text.slice(0, index)}
        <span style={{ color: token.colorPrimary }}>{text.slice(index, index + q.length)}</span>
        {text.slice(index + q.length)}
      </>
    )
  }

  return (
    <Modal
      open={open}
      onCancel={() => setOpen(false)}
      footer={null}
      closable={false}
      width={580}
      destroyOnHidden
      styles={{ body: { padding: 0 } }}
      title={null}
    >
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div
          style={{ padding: '12px 14px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        >
          <Input
            autoFocus
            size="large"
            aria-label={t('shell.quickSwitcher.title')}
            placeholder={t('shell.quickSwitcher.placeholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            prefix={
              <RiSearchLine size={16} style={{ color: token.colorTextTertiary, marginRight: 2 }} />
            }
          />
        </div>
        <div style={{ maxHeight: 400, overflowY: 'auto', padding: '6px 8px' }}>
          {items.length === 0 ? (
            <div
              style={{
                padding: '22px 12px 24px',
                fontSize: 12.5,
                lineHeight: '18px',
                color: token.colorTextTertiary,
                textAlign: 'center'
              }}
            >
              {t('shell.quickSwitcher.empty')}
            </div>
          ) : (
            items.map((item, index) => {
              const highlighted = index === active
              return (
                <button
                  key={item.id}
                  ref={highlighted ? activeRowRef : undefined}
                  type="button"
                  onMouseEnter={() => setActive(index)}
                  onClick={() => choose(index)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    width: '100%',
                    padding: '8px 10px',
                    border: 'none',
                    borderRadius: token.borderRadius,
                    background: highlighted ? token.colorFillTertiary : 'transparent',
                    cursor: 'pointer',
                    textAlign: 'left',
                    color: token.colorText,
                    outline: 'none'
                  }}
                >
                  {/* Same component + size relationship as the plugin center card, so the icon
                      (image / brand glyph / gradient + puzzle) is identical in both places */}
                  <PluginIcon id={item.id} icon={item.icon} iconName={item.iconName} size={40} />
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span
                      style={{
                        display: 'block',
                        fontSize: 13.5,
                        fontWeight: highlighted ? 600 : 500,
                        lineHeight: '18px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {highlight(item.name)}
                    </span>
                    {item.description ? (
                      <span
                        style={{
                          display: 'block',
                          marginTop: 2,
                          fontSize: 11.5,
                          lineHeight: '17px',
                          color: token.colorTextTertiary,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        {item.description}
                      </span>
                    ) : null}
                  </span>
                  {item.badge > 0 ? (
                    <span
                      style={{
                        flexShrink: 0,
                        minWidth: 18,
                        height: 18,
                        padding: '0 5px',
                        borderRadius: 9,
                        background: token.colorError,
                        color: '#fff',
                        fontSize: 11,
                        lineHeight: '18px',
                        textAlign: 'center',
                        fontVariantNumeric: 'tabular-nums'
                      }}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  ) : null}
                </button>
              )
            })
          )}
        </div>
        <div
          style={{
            padding: '8px 16px',
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            fontSize: 11.5,
            color: token.colorTextTertiary,
            display: 'flex',
            justifyContent: 'space-between',
            gap: 12
          }}
        >
          <span>{t('shell.quickSwitcher.hint')}</span>
          <span>{t('shell.quickSwitcher.shortcut')}</span>
        </div>
      </div>
    </Modal>
  )
}

export default PluginQuickSwitcher
