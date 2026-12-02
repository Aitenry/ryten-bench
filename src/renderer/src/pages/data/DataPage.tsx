/**
 * Data Platform page (`/data`, `/data/:section`, `/data/backups/:backupId`).
 *
 * Renders levels 1–3 of the data area:
 * - L1 is the system sidebar entry (AppShell);
 * - L2 is the section rail below the page header (Overview | Backups | Sync | Vault);
 * - L3 is the active section content, with the backup detail as the one nested route.
 *
 * The sections come from `navigation/dataNav.ts`, so this page, `MainRoutes` and the window-title
 * map share a single model. Unknown sections redirect to the first one (same behaviour as
 * `/more/:tab`), and a detail segment on a section without a detail page redirects back to it.
 */
import React from 'react'
import { theme } from 'antd'
import { Navigate, NavLink, useParams } from 'react-router-dom'
import { useTranslation } from '@renderer/i18n'
import {
  DATA_L1,
  DATA_SECTIONS,
  DEFAULT_DATA_SECTION,
  dataSectionById,
  dataSectionPath,
  isDataSectionId,
  type DataSectionDefinition
} from '@renderer/navigation/dataNav'
import BackupDetailView from './BackupDetailView'
import BackupsView from './BackupsView'
import OverviewView from './OverviewView'
import SyncView from './SyncView'
import VaultView from './VaultView'

/** One L2 rail entry: icon + label, highlighted while its section (or a detail below it) is open. */
const DataSectionRailItem: React.FC<{ section: DataSectionDefinition }> = ({ section }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const Icon = section.icon
  return (
    <NavLink
      to={dataSectionPath(section.id)}
      // Backups keeps the rail entry highlighted while `/data/backups/:backupId` is open.
      end={section.id !== 'backups'}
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
          <Icon size={15} style={{ color: isActive ? token.colorPrimary : token.colorTextTertiary }} />
          {t(section.labelKey as never)}
        </>
      )}
    </NavLink>
  )
}

const DataPage: React.FC = () => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const { section, backupId } = useParams()

  if (!isDataSectionId(section)) {
    return <Navigate to={dataSectionPath(DEFAULT_DATA_SECTION)} replace />
  }
  const active = dataSectionById(section) as DataSectionDefinition
  // Only the backups section has a third-level detail route; never leave the address bar on a
  // detail path that this section cannot render.
  if (backupId !== undefined && active.id !== 'backups') {
    return <Navigate to={dataSectionPath(active.id)} replace />
  }

  let content: React.ReactNode
  if (active.id === 'overview') content = <OverviewView />
  else if (active.id === 'backups') {
    content = backupId ? <BackupDetailView backupId={backupId} /> : <BackupsView />
  } else if (active.id === 'sync') content = <SyncView />
  else content = <VaultView />

  const DataIcon = DATA_L1.icon
  return (
    <div
      className="data-page h-full flex-1 custom-scrollbar"
      data-data-page="1"
      data-data-section={active.id}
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
            <DataIcon size={20} />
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
              {t('data.page.title')}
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
              {t('data.page.description')}
            </p>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 24,
            marginTop: 22
          }}
        >
          {/* L2: section rail rendered by the page, not by the system sidebar */}
          <nav
            aria-label={t('data.page.title')}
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
            {DATA_SECTIONS.map((item) => (
              <DataSectionRailItem key={item.id} section={item} />
            ))}
          </nav>

          {/* L3: active section content / backup detail */}
          <div style={{ flex: 1, minWidth: 0 }}>{content}</div>
        </div>
      </div>
    </div>
  )
}

export default DataPage
