import React, { useCallback, useMemo, useState } from 'react'
import { App, Badge, Dropdown, Modal, theme } from 'antd'
import type { MenuProps } from 'antd'
import { useNavigate } from 'react-router-dom'
import {
  RiAccountCircleLine,
  RiApps2Line,
  RiLoader4Line,
  RiLogoutBoxRLine,
  RiRefreshLine,
  RiUserLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import SpinningIcon from '@renderer/components/SpinningIcon'
import { pluginSectionPath } from '@renderer/navigation/pluginNav'
import { useLattice } from '@renderer/lattice/useLattice'
import { LatticeUserAvatar } from '@renderer/lattice/UserAvatar'
import { formatSyncTime } from '@renderer/lattice/format'

/**
 * Display copy for known roles; unknown roles are shown as-is (do not guess "member", to avoid
 * misleading)
 */
const ROLE_LABEL_KEYS = {
  admin: 'lattice.account.roleAdmin',
  owner: 'lattice.account.roleAdmin',
  maintainer: 'lattice.account.roleMaintainer',
  ops: 'lattice.account.roleMaintainer',
  member: 'lattice.account.roleMember',
  user: 'lattice.account.roleMember'
} as const

/**
 * Sidebar account area (connected edition).
 *
 * Extracted from `AppShell.tsx` into the renderer cloud seam: it is the only shell part that reads
 * the Lattice login/sync state. The notification bell / settings / appearance buttons stay in the
 * shell (they are local features); the shell renders this component inside `.shell-user`.
 */
export const CloudAccountDock: React.FC = () => {
  const [accountOpen, setAccountOpen] = useState(false)
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const { message, modal } = App.useApp()
  const navigate = useNavigate()
  const { available, ready, status, loggedIn, user, avatar, role, syncing, sync, logout } =
    useLattice()

  /**
   * Account area display data all comes from the real login state (the former hard-coded E /
   * Eddie / local workspace is removed)
   */
  const displayName = user?.display_name?.trim() || user?.username?.trim() || ''
  const conflicts = status.sync?.conflicts ?? 0
  const syncError = status.sync?.error
  const lastSyncLabel = formatSyncTime(status.sync?.at) ?? t('sync.never')
  const connecting = available && !ready

  const roleLabel = useMemo(() => {
    const normalized = role?.trim().toLowerCase()
    if (normalized && normalized in ROLE_LABEL_KEYS) {
      return t(ROLE_LABEL_KEYS[normalized as keyof typeof ROLE_LABEL_KEYS])
    }
    return role?.trim() || t('lattice.account.connected')
  }, [role, t])

  const handleSyncNow = useCallback(async (): Promise<void> => {
    const result = await sync('both')
    if (result.error) {
      message.error(t('sync.error', { reason: result.error }))
      return
    }
    const autoInstalled = result.autoInstall?.installed.length ?? 0
    const autoFailed = result.autoInstall?.failed.length ?? 0
    if (autoFailed > 0) {
      // Some plugins were not installed: report the count, and clicking the notice goes to the
      // plugin repository's "sync details" for each failure reason (never silent)
      message.warning({
        content:
          autoInstalled > 0
            ? t('sync.autoInstall.partial', { ok: autoInstalled, fail: autoFailed })
            : t('sync.autoInstall.allFailed', { fail: autoFailed }),
        onClick: () => navigate(pluginSectionPath('discover'))
      })
      return
    }
    const base = t('sync.success', {
      pushed: result.pushed ?? 0,
      pulled: result.pulled ?? 0,
      pushedRows: result.pushedRows ?? 0,
      pulledRows: result.pulledRows ?? 0
    })
    message.success(
      autoInstalled > 0 ? `${base} · ${t('sync.autoInstall.done', { n: autoInstalled })}` : base
    )
  }, [message, navigate, sync, t])

  const handleLogout = useCallback((): void => {
    setAccountOpen(false)
    modal.confirm({
      title: t('lattice.account.logoutTitle'),
      content: t('lattice.account.logoutBody'),
      okText: t('lattice.account.logoutConfirm'),
      cancelText: t('common.action.cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        const result = await logout()
        if (result.ok) message.success(t('lattice.account.logoutSuccess'))
        else message.error(t('lattice.account.logoutFail'))
      }
    })
  }, [logout, message, modal, t])

  const userMenuItems = useMemo<MenuProps['items']>(
    () =>
      loggedIn
        ? [
            {
              key: 'account',
              icon: <RiAccountCircleLine size={15} />,
              label: t('lattice.account.accountInfo')
            },
            { key: 'hub', icon: <RiApps2Line size={15} />, label: t('lattice.account.hub') },
            {
              key: 'sync',
              icon: <RiRefreshLine size={15} />,
              label: t('lattice.account.syncNow'),
              disabled: syncing
            },
            { type: 'divider' as const },
            {
              key: 'logout',
              icon: <RiLogoutBoxRLine size={15} />,
              label: t('lattice.account.logout'),
              danger: true
            }
          ]
        : [],
    [loggedIn, syncing, t]
  )

  const handleUserMenuClick: MenuProps['onClick'] = useCallback(
    ({ key }) => {
      if (key === 'account') {
        setAccountOpen(true)
        return
      }
      if (key === 'hub') {
        navigate(pluginSectionPath('discover'))
        return
      }
      if (key === 'sync') {
        void handleSyncNow()
        return
      }
      if (key === 'logout') handleLogout()
    },
    [handleLogout, handleSyncNow, navigate]
  )

  /**
   * Field rows of the account info modal. Avatar / display_name / username / role are shown in the
   * identity card at the top of the modal; only the remaining diagnostic fields are kept here.
   */
  const accountRows: Array<[string, string]> = [
    [t('lattice.account.userId'), user?.id || '—'],
    [t('lattice.account.server'), status.baseUrl || '—'],
    [t('lattice.account.lastSync'), lastSyncLabel],
    [t('lattice.account.conflicts'), String(conflicts)]
  ]

  const guestName = !available
    ? t('lattice.account.bridgeUnavailable')
    : connecting
      ? t('lattice.account.connecting')
      : t('lattice.account.guest')

  return (
    <>
      {loggedIn ? (
        <Dropdown
          menu={{ items: userMenuItems, onClick: handleUserMenuClick }}
          trigger={['click']}
          placement="topLeft"
        >
          <button className="shell-user-trigger" type="button" title={displayName}>
            <Badge
              count={conflicts}
              size="small"
              offset={[-3, 3]}
              style={{
                boxShadow: `0 0 0 2px ${token.colorBgLayout}`,
                fontSize: 8,
                height: 14,
                minWidth: 14,
                lineHeight: '14px',
                padding: '0 3px'
              }}
            >
              <LatticeUserAvatar
                avatar={avatar}
                name={user?.display_name || user?.username}
                size={26}
              />
            </Badge>
            <span className="shell-user-copy">
              <span className="shell-user-name" title={displayName}>
                {displayName}
              </span>
              <span
                className="shell-user-sub"
                style={{
                  color: syncing
                    ? token.colorPrimary
                    : conflicts > 0
                      ? token.colorWarning
                      : token.colorTextTertiary
                }}
              >
                {syncing ? (
                  <>
                    <SpinningIcon size={9}>
                      <RiLoader4Line size={9} />
                    </SpinningIcon>
                    {t('sync.syncing')}
                  </>
                ) : (
                  <>
                    {roleLabel}
                    {conflicts > 0 ? ` · ${t('sync.conflictsShort', { n: conflicts })}` : ''}
                  </>
                )}
              </span>
            </span>
          </button>
        </Dropdown>
      ) : (
        <button
          type="button"
          className="shell-user-trigger"
          onClick={() => navigate('/login')}
          title={available ? t('lattice.account.goLogin') : t('lattice.errors.bridgeUnavailable')}
        >
          <span className="shell-avatar shell-avatar-guest">
            {connecting ? (
              <SpinningIcon size={13}>
                <RiLoader4Line size={13} />
              </SpinningIcon>
            ) : (
              <RiUserLine size={14} />
            )}
          </span>
          <span className="shell-user-copy">
            <span className="shell-user-name">{guestName}</span>
            {!available && (
              <span className="shell-user-sub">{t('lattice.account.bridgeHint')}</span>
            )}
          </span>
        </button>
      )}

      {/* Account info modal: read-only display of the real login state. */}
      <Modal
        open={accountOpen}
        onCancel={() => setAccountOpen(false)}
        width={420}
        destroyOnHidden
        title={t('lattice.account.title')}
        footer={null}
      >
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {/* Identity card: avatar + display_name + username + role */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 14,
              paddingBottom: 14,
              borderBottom: `1px solid ${token.colorBorderSecondary}`
            }}
          >
            <LatticeUserAvatar
              avatar={avatar}
              name={user?.display_name || user?.username}
              size={56}
            />
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  color: token.colorText,
                  fontSize: 16,
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap'
                }}
              >
                {displayName || '—'}
              </div>
              <div style={{ marginTop: 2, color: token.colorTextTertiary, fontSize: 12 }}>
                @{user?.username || '—'} · {roleLabel}
              </div>
            </div>
          </div>
          {accountRows.map(([label, value]) => (
            <div
              key={label}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '8px 0',
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
                fontSize: 11.5
              }}
            >
              <span style={{ color: token.colorTextTertiary, flexShrink: 0 }}>{label}</span>
              <span
                style={{
                  color: token.colorTextSecondary,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  textAlign: 'right'
                }}
              >
                {value}
              </span>
            </div>
          ))}
          {syncError && (
            <div style={{ marginTop: 10, fontSize: 10.5, color: token.colorError }}>
              {t('sync.error', { reason: syncError })}
            </div>
          )}
        </div>
      </Modal>
    </>
  )
}
