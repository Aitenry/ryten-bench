/**
 * Plugin hub page shell (`/plugins/:section`).
 *
 * Renders levels 1-2 of the plugin area, mirroring `pages/data/DataPage.tsx`:
 * - L1 is the system sidebar entry (AppShell), represented by the page header below;
 * - L2 is the section rail (Installed | Discover | Workshop, filtered by the edition seam);
 * - L3 is the active section content rendered through `children`.
 *
 * The sections come from `navigation/pluginNav.ts`, so this shell, the router, the AppShell window
 * title and both edition pages share a single model.
 */
import React from 'react'
import { theme } from 'antd'
import { NavLink } from 'react-router-dom'
import { useTranslation } from '@renderer/i18n'
import {
  PLUGIN_L1,
  pluginSectionHasDetail,
  pluginSectionPath,
  type PluginSectionDefinition
} from '@renderer/navigation/pluginNav'

/** One L2 rail entry: icon + label, highlighted while its section (or a detail below it) is open. */
const PluginSectionRailItem: React.FC<{ section: PluginSectionDefinition }> = ({ section }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const Icon = section.icon
  return (
    <NavLink
      to={pluginSectionPath(section.id)}
      // Sections with a detail route stay highlighted while `/plugins/<section>/<pluginId>` is open.
      end={!pluginSectionHasDetail(section.id)}
      style={({ isActive }) => ({
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        height: 34,
        padding: '0 10px',
        borderRadius: 8,
        fontSize: 12.5,
        lineHeight: 1,
        textDecoration: 'none',
        color: isActive ? token.colorText : token.colorTextSecondary,
        background: isActive ? token.colorBgContainer : 'transparent',
        fontWeight: isActive ? 600 : 400,
        boxShadow: isActive ? `0 1px 2px ${token.colorBorderSecondary}` : 'none'
      })}
    >
      {({ isActive }) => (
        <>
          <Icon
            size={15}
            style={{ color: isActive ? token.colorPrimary : token.colorTextTertiary }}
          />
          {t(section.labelKey as never)}
        </>
      )}
    </NavLink>
  )
}

export interface PluginHubPageProps {
  /** Active L2 section, validated by the edition page before rendering. */
  readonly section: PluginSectionDefinition
  /** L2 sections exposed by this edition, in rail order. */
  readonly sections: readonly PluginSectionDefinition[]
  readonly children: React.ReactNode
}

const PluginHubPage: React.FC<PluginHubPageProps> = ({ section, sections, children }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const PluginIcon = PLUGIN_L1.icon

  return (
    <div
      className="plugin-hub-page h-full flex-1 custom-scrollbar"
      data-plugin-hub="1"
      data-plugin-section={section.id}
      style={{
        height: '100%',
        overflowY: 'auto',
        background: token.colorBgContainer,
        borderTopLeftRadius: token.borderRadiusLG
      }}
    >
      <div style={{ width: '100%', padding: '18px 24px 44px', boxSizing: 'border-box' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14 }}>
          <span
            style={{
              width: 44,
              height: 44,
              flexShrink: 0,
              borderRadius: 13,
              background: token.colorFillSecondary,
              color: token.colorText,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <PluginIcon size={20} />
          </span>
          <div style={{ minWidth: 0, paddingTop: 1 }}>
            <h1
              style={{
                margin: 0,
                fontSize: 20,
                lineHeight: 1.25,
                fontWeight: 600,
                letterSpacing: '-0.015em',
                color: token.colorText
              }}
            >
              {t('plugins.page.title')}
            </h1>
            <p
              style={{
                margin: '5px 0 0',
                fontSize: 12.5,
                lineHeight: 1.6,
                color: token.colorTextSecondary,
                maxWidth: 860
              }}
            >
              {t('plugins.page.description')}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 24, marginTop: 22 }}>
          {/* L2: section rail rendered by the page, not by the system sidebar */}
          <nav
            aria-label={t('plugins.page.title')}
            style={{
              width: 188,
              flexShrink: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              padding: 6,
              borderRadius: 12,
              background: token.colorFillQuaternary,
              position: 'sticky',
              top: 0
            }}
          >
            {sections.map((item) => (
              <PluginSectionRailItem key={item.id} section={item} />
            ))}
          </nav>

          {/* L3: active section content / plugin detail */}
          <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
        </div>
      </div>
    </div>
  )
}

export default PluginHubPage
