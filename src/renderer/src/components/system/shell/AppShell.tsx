import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dropdown, theme } from '@renderer/ui'
import type { MenuProps } from '@renderer/ui'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import {
  RiAiAgentLine,
  RiApps2Line,
  RiBellLine,
  RiBook2Line,
  RiCalendar2Line,
  RiBrain4Line,
  RiFileAi2Line,
  RiMoonLine,
  RiPlug2Line,
  RiSearchLine,
  RiSettings3Line,
  RiSunLine
} from '@remixicon/react'
import MainRoutes from '@renderer/route/MainRoutes'
import { ROUTES, moreTabPath } from '@renderer/route/paths'
import logo from '@renderer/assets/logo.png'
import { useNotification } from '@renderer/hooks/useNotification'
import { useTheme } from '@renderer/hooks/useTheme'
import { usePlugins, usePluginRoutes } from '@renderer/plugin-host/PluginHostContext'
import { PluginProviders } from '@renderer/plugin-host/PluginProviders'
import PluginQuickSwitcher from '@renderer/components/system/PluginQuickSwitcher'
import { openPluginQuickSwitcher } from '@renderer/components/system/pluginQuickSwitcherEvents'
import { setWindowTitleSource } from '@renderer/window-title'
import { rememberLoginReturn } from '@renderer/utils/login-return'
import { formatShortcut } from '@renderer/utils/platform'
import { useTranslation } from '@renderer/i18n'
import {
  markStartupContentReady,
  markStartupShellReady,
  nextPaint
} from '@renderer/startup-readiness'
import { CloudAccountDock } from '@cloud-ui'
import NotificationList from '../NotificationList'
import { openSettingsModal } from '../settings/settings-modal-state'
import AssistantSidebar from './AssistantSidebar'
import AppUpdateEntry from '../update/AppUpdateEntry'
import ShellTitleBar from './ShellTitleBar'

/**
 * The new system shell.
 *
 * Structurally three layers:
 * - Custom title bar (Windows / macOS): app menu (App / Edit) on the left, and on the right the
 *   **system-drawn** minimize/maximize/close (Window Controls Overlay, see main-window.ts);
 * - System sidebar: brand → library / plugin repository / more content → harness capsule sidebar
 *   (conversation/work/plugins) → memory (inside AssistantSidebar) → user area;
 * - Main content area: the current system page (conversation / library / plugin repository / more
 *   content).
 *
 * Linux has no WCO: the main process falls back to the native system frame and no title bar is
 * rendered here, avoiding two title strips. All colors are derived from antd theme tokens, so the
 * whole shell changes together when the light/dark setting switches. The former CustomFrame /
 * TitleBar / RightBar / BottomBar are removed. Plugin pages are not part of the left navigation;
 * Plugins have no sidebar entry: their pages open from the plugin repository or the Ctrl/Cmd+K switcher.
 */
/**
 * Sidebar bottom area.
 *
 * The notification bell, settings and appearance buttons are local shell features and stay here.
 * The account area itself comes from the edition seam (`CloudAccountDock`): the connected build
 * shows the real Lattice account, a pristine build renders nothing there (no account exists).
 */
const ShellUserArea: React.FC = () => {
  const [notifOpen, setNotifOpen] = useState(false)
  const { unreadCount } = useNotification()
  const { effectiveTheme, setThemeMode } = useTheme()
  const { token } = theme.useToken()
  const { t } = useTranslation()
  /**
   * Bell + notification panel share one positioning container: the panel floats above the user
   * area, left-aligned, width = sidebar width
   */
  const dockRef = useRef<HTMLDivElement>(null)
  const handleSettings = useCallback(() => {
    setNotifOpen(false)
    openSettingsModal()
  }, [])

  /**
   * Quick light/dark toggle to the right of the settings button: one button flips between moon /
   * sun (auto mode is still selectable in settings)
   */
  const isDark = effectiveTheme === 'dark'
  const toggleTheme = useCallback(() => {
    // Clicking once in auto mode → land on the explicit opposite theme
    void setThemeMode(isDark ? 'light' : 'dark')
  }, [isDark, setThemeMode])

  // When the panel is open: clicking anywhere outside the panel/bell, or pressing Esc, closes it
  useEffect(() => {
    if (!notifOpen) return
    const onPointerDown = (e: MouseEvent): void => {
      if (!dockRef.current?.contains(e.target as Node)) setNotifOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setNotifOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [notifOpen])

  return (
    <div className="shell-user-dock" ref={dockRef}>
      {notifOpen && (
        <div
          className="shell-notif-panel"
          role="dialog"
          aria-label={t('shell.notificationList.title')}
          style={{
            background: token.colorBgElevated,
            borderColor: token.colorBorderSecondary,
            boxShadow: '0 14px 36px rgba(0, 0, 0, 0.38), 0 2px 8px rgba(0, 0, 0, 0.24)'
          }}
        >
          <NotificationList onClose={() => setNotifOpen(false)} />
        </div>
      )}
      <div className="shell-user">
        <CloudAccountDock />
        <div className="shell-user-actions">
          <button
            className="shell-icon-btn shell-icon-btn-bell"
            title={t('shell.notificationList.title')}
            aria-expanded={notifOpen}
            onClick={() => setNotifOpen((v) => !v)}
          >
            <RiBellLine size={16} />
            {unreadCount > 0 && <span className="shell-unread-dot" />}
          </button>
          <button
            className="shell-icon-btn"
            onClick={handleSettings}
            title={t('shell.titleBar.settings')}
          >
            <RiSettings3Line size={16} />
          </button>
          <button
            className="shell-icon-btn"
            onClick={toggleTheme}
            title={t(isDark ? 'shell.appearance.toLight' : 'shell.appearance.toDark')}
            aria-label={t(isDark ? 'shell.appearance.toLight' : 'shell.appearance.toDark')}
          >
            {isDark ? <RiSunLine size={16} /> : <RiMoonLine size={16} />}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Make the **system-drawn native title bar / window frame** follow the app theme.
 *
 * Windows now uses the native system title bar (user 2026-11-20: drop the custom title bar + WCO).
 * Its light/dark appearance is determined by the system's per-window dark mode property: on the
 * Electron side only nativeTheme.themeSource is honored. Syncing in a layout effect (before paint)
 * means the title bar already has the target appearance when the UI repaints.
 */
const NativeThemeSync: React.FC = () => {
  const { effectiveTheme } = useTheme()
  useLayoutEffect(() => {
    try {
      window.api.window.setNativeTheme(effectiveTheme)
    } catch {
      // Ignore when the platform does not support it (Linux etc.)
    }
  }, [effectiveTheme])
  return null
}

const AppShell: React.FC = () => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const pluginRoutes = usePluginRoutes()
  const plugins = usePlugins()

  /**
   * Startup readiness: tell the splash that the shell's first frame (title bar, sidebar, router)
   * has painted. The splash waits for this plus the sidebar's restored selection before fading out,
   * so the window never changes content right after the loading screen disappears.
   */
  useEffect(() => {
    let disposed = false
    void nextPaint().then(() => {
      if (!disposed) markStartupShellReady()
    })
    return () => {
      disposed = true
    }
  }, [])

  /**
   * The login page is a standalone layout without the assistant sidebar, so there is no restored
   * workspace/session to wait for: satisfy the content marker as soon as that route is visible.
   */
  useEffect(() => {
    if (location.pathname === ROUTES.login) markStartupContentReady()
  }, [location.pathname])

  /**
   * The version number comes from the real version in the main process (`app-version` IPC), no
   * longer hard-coded. The text is not rendered before it is read, to avoid flashing a wrong
   * version first.
   */
  const [appVersion, setAppVersion] = useState('')
  useEffect(() => {
    let cancelled = false
    const loading = window.loading
    if (!loading) return
    void loading
      .getAppVersion()
      .then((version) => {
        if (!cancelled) setAppVersion(version)
      })
      .catch(() => {
        // If it cannot be read, do not show a version number: better absent than wrong
      })
    return () => {
      cancelled = true
    }
  }, [])

  /**
   * Native window title: computed as `xxx - RytenBench` from the current page/plugin/mode.
   *
   * - Library / plugin repository / more content: fixed page names;
   * - Conversation page (/harness): written by the harness sidebar according to the
   *   "conversation/work/plugins" mode;
   * - Third-party plugin routes: the name from the plugin manifest.
   */
  useEffect(() => {
    const path = location.pathname
    // Login page: `Login - RytenBench` (window title mechanism same as other system pages)
    if (path === ROUTES.login) {
      setWindowTitleSource('route', t('login.windowTitle'))
      return
    }
    if (path === ROUTES.harness || path.startsWith(`${ROUTES.harness}/`)) {
      setWindowTitleSource('route', '')
      return
    }
    if (path === ROUTES.notes || path.startsWith(`${ROUTES.notes}/`)) {
      setWindowTitleSource('route', t('shell.windowTitle.library'))
      return
    }
    if (path === ROUTES.plugins || path.startsWith(`${ROUTES.plugins}/`)) {
      setWindowTitleSource('route', t('shell.windowTitle.pluginRepo'))
      return
    }
    if (path === ROUTES.more || path.startsWith(`${ROUTES.more}/`)) {
      // "More" is the container for assistant settings: the window title uses the specific page
      // name (agents / skills / …), falling back to the container name when there is no tab or it
      // is unknown.
      const tab = path.split('/')[2]
      const label =
        tab && ['agents', 'skills', 'memory', 'mcp'].includes(tab)
          ? t(`settings.nav.${tab}` as never)
          : t('shell.windowTitle.more')
      setWindowTitleSource('route', label)
      return
    }
    const matched = pluginRoutes
      .filter((r) => path === r.path || path.startsWith(`${r.path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0]
    if (matched) {
      const name = plugins.find((p) => p.manifest.id === matched.pluginId)?.manifest.name
      setWindowTitleSource('route', name || t('shell.windowTitle.pluginRepo'))
      return
    }
    setWindowTitleSource('route', '')
  }, [location.pathname, pluginRoutes, plugins, t])

  /**
   * Remember the page the login page should return to (see utils/login-return.ts).
   *
   * The login page is a full-window standalone layout, but it is still an ordinary route in the
   * same run: whichever page login was entered from, returning goes back to that page (coming back
   * to the conversation page still shows that session, coming back to the plugin repository still
   * shows the plugin repository). The login page itself does not record this, otherwise "back to
   * workspace" would stop at the login page again.
   */
  useEffect(() => {
    if (location.pathname === ROUTES.login) return
    rememberLoginReturn(`${location.pathname}${location.search}${location.hash}`)
  }, [location.pathname, location.search, location.hash])

  /**
   * Global "open settings" event:
   * - assistant settings with `scope=assistant` go to the standalone "more" page;
   * - everything else (title bar app menu, "configure model" on the conversation page, etc.) still
   *   opens the settings modal.
   */
  useEffect(() => {
    /**
     * The four items supported by the standalone "more" page; other tabs (e.g. the plugin workshop)
     * still belong to the settings modal.
     */
    const MORE_TABS = ['agents', 'skills', 'memory', 'mcp']
    const handler = (e: Event): void => {
      const detail = (e as CustomEvent).detail as { tab?: string; scope?: string } | undefined
      if (detail?.scope === 'assistant') {
        // Only these four are real "more content" pages; an unknown tab opens the corresponding
        // tab of the settings modal directly, rather than sending the user to /more/<unknown>
        // (which would fall back to the agents page and get the address bar stuck).
        if (!detail.tab || MORE_TABS.includes(detail.tab)) {
          navigate(detail.tab ? moreTabPath(detail.tab) : ROUTES.more)
        } else {
          openSettingsModal(detail.tab)
        }
        return
      }
      openSettingsModal(detail?.tab)
    }
    window.addEventListener('open-system-settings', handler)
    return () => window.removeEventListener('open-system-settings', handler)
  }, [navigate])

  /**
   * Sidebar "More" dropdown: the plugin quick switcher (visible entry point for Ctrl/Cmd+K — the
   * shortcut alone is not discoverable, and plugins have no sidebar slot) + assistant settings.
   */
  const platform = window.api.platform
  const MORE_QUICK_SWITCH_KEY = '__plugin-quick-switcher__'
  const moreMenuItems: MenuProps['items'] = [
    {
      key: MORE_QUICK_SWITCH_KEY,
      icon: <RiSearchLine size={15} />,
      label: t('shell.quickSwitcher.menuItem'),
      extra: formatShortcut('K', { mod: true }, platform)
    },
    { type: 'divider' },
    { key: 'agents', icon: <RiAiAgentLine size={15} />, label: t('settings.nav.agents') },
    { key: 'skills', icon: <RiFileAi2Line size={15} />, label: t('settings.nav.skills') },
    { key: 'memory', icon: <RiBrain4Line size={15} />, label: t('settings.nav.memory') },
    { key: 'mcp', icon: <RiPlug2Line size={15} />, label: t('settings.nav.mcp') }
  ]
  const isMoreActive =
    location.pathname === ROUTES.more || location.pathname.startsWith(`${ROUTES.more}/`)

  const shellVars = {
    '--shell-bg': token.colorBgLayout,
    '--shell-titlebar-bg': token.colorBgLayout,
    '--shell-sidebar-bg': token.colorBgLayout,
    '--shell-border': token.colorBorderSecondary,
    '--shell-text': token.colorText,
    '--shell-text-secondary': token.colorTextSecondary,
    '--shell-text-tertiary': token.colorTextTertiary,
    '--shell-hover': token.colorFillQuaternary,
    '--shell-active': token.colorFillTertiary,
    /* The "click to log in" link in the account area keeps the blue marker so it reads as a link */
    '--shell-primary': 'var(--rb-accent-blue)'
  } as React.CSSProperties

  // Windows uses the native system title bar (the custom title strip is no longer rendered);
  // macOS still keeps the custom strip + traffic-light spacing
  const showTitleBar = platform === 'darwin'

  /**
   * The login page is a **full-window standalone layout**: no sidebar, user area or title strip is
   * rendered; only theme sync and the route content remain. Thus `/login` is still an ordinary
   * route in MainRoutes, but visually not wrapped by the shell (a two-column split filling the
   * window).
   */
  if (location.pathname === ROUTES.login) {
    return (
      <div className="shell-standalone">
        <NativeThemeSync />
        <PluginProviders>
          <MainRoutes />
        </PluginProviders>
      </div>
    )
  }

  return (
    <div className="shell-root" style={shellVars}>
      <NativeThemeSync />
      {showTitleBar && <ShellTitleBar />}

      <div className="shell-body">
        <aside className="shell-sidebar">
          <div className="shell-brand">
            <img className="shell-brand-logo" src={logo} alt="RytenBench" />
            <span className="shell-brand-text">
              <span className="shell-brand-name">RytenBench</span>
              {appVersion && <span className="shell-brand-ver">{appVersion}</span>}
            </span>
            <AppUpdateEntry currentVersion={appVersion} />
          </div>

          <nav className="shell-nav">
            <NavLink
              to="/notes"
              className={({ isActive }) => `shell-nav-item${isActive ? ' active' : ''}`}
            >
              <RiBook2Line size={16} />
              {t('shell.nav.library')}
            </NavLink>
            <NavLink
              to="/plugins"
              className={({ isActive }) => `shell-nav-item${isActive ? ' active' : ''}`}
            >
              <RiApps2Line size={16} />
              {t('shell.nav.pluginRepo')}
            </NavLink>
            <NavLink
              to="/schedules"
              className={({ isActive }) => `shell-nav-item${isActive ? ' active' : ''}`}
            >
              <RiCalendar2Line size={16} />
              {t('shell.nav.schedules')}
            </NavLink>
            {/* Assistant settings are collected in the "More" dropdown (below the plugin
                repository): pick one → the whole page shows its content */}
            <Dropdown
              menu={{
                items: moreMenuItems,
                onClick: ({ key }) => {
                  if (key === MORE_QUICK_SWITCH_KEY) {
                    openPluginQuickSwitcher()
                    return
                  }
                  navigate(moreTabPath(key))
                }
              }}
              trigger={['click']}
              placement="rightTop"
            >
              <button type="button" className={`shell-nav-item${isMoreActive ? ' active' : ''}`}>
                <RiSettings3Line size={16} />
                {t('shell.nav.more')}
              </button>
            </Dropdown>
          </nav>

          <div className="shell-assistant">
            <AssistantSidebar />
          </div>

          <ShellUserArea />
        </aside>

        <main className="shell-main">
          <div className="shell-content">
            {/*
              Plugin `appProvider` chain: mounted inside the shell (not over AppContent) so a
              plugin reload updates providers without remounting the sidebar/top bar/window
              background — the whole-page flash on every reinstall (2026-11-30). The shell itself
              consumes no plugin provider.
            */}
            <PluginProviders>
              <MainRoutes />
            </PluginProviders>
          </div>
        </main>
      </div>

      {/* Ctrl/Cmd+K plugin search: the only keyboard entry point to a plugin page (no sidebar slot) */}
      <PluginQuickSwitcher />
    </div>
  )
}

export default AppShell
