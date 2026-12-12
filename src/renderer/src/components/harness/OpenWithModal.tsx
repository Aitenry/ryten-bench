/**
 * "Choose an app" dialog for a workspace file whose extension has no default program.
 *
 * Flow (user 2026-12-01: "if there is none, let the user choose"): the explorer opens a binary file with the system
 * default app; when the registry says there is no association, `openExternal` returns
 * `no-association` and this dialog appears instead of a dead-end error. It lists the apps
 * registered for that extension (Windows `OpenWithList` / `OpenWithProgids`, icons included) and
 * offers "browse for another app…" for anything that is not registered at all.
 *
 * The system-default row is intentionally not shown: this dialog only opens when there is no
 * default, so the row could not do anything.
 */
import React, { useCallback, useEffect, useState } from 'react'
import { App, Modal, Spin, theme } from '@renderer/ui'
import { useTranslation } from '@renderer/i18n'
import { harnessApi, type FileOpenTargetView } from '../../api/harness'

interface Props {
  open: boolean
  /** Real absolute path of the file to open */
  filePath: string | null
  onClose: () => void
}

/** File name only (handles both separators) */
function baseName(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] || filePath
}

const OpenWithModal: React.FC<Props> = ({ open, filePath, onClose }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { message } = App.useApp()
  const [targets, setTargets] = useState<FileOpenTargetView[] | null>(null)
  const [busy, setBusy] = useState(false)

  // Load the app list on each open (the registry scan is cached in the main process for 60s)
  useEffect(() => {
    if (!open || !filePath) return
    let cancelled = false
    setTargets(null)
    setBusy(false)
    harnessApi.workspace
      .fileOpenTargets(filePath)
      .then((rows) => {
        if (!cancelled) setTargets(rows.filter((row) => row.kind === 'app'))
      })
      .catch(() => {
        if (!cancelled) setTargets([])
      })
    return () => {
      cancelled = true
    }
  }, [open, filePath])

  const launch = useCallback(
    async (targetId: string): Promise<void> => {
      if (!filePath || busy) return
      setBusy(true)
      try {
        const result = await harnessApi.workspace.openExternalWith(filePath, targetId)
        if (result.ok) {
          onClose()
          return
        }
        message.error(t('harness.fileExplorer.openWithFailed', { reason: result.error ?? '' }))
      } catch (error) {
        message.error(
          t('harness.fileExplorer.openWithFailed', { reason: (error as Error).message })
        )
      } finally {
        setBusy(false)
      }
    },
    [busy, filePath, message, onClose, t]
  )

  const browse = useCallback(async (): Promise<void> => {
    if (!filePath || busy) return
    setBusy(true)
    try {
      const exe = await harnessApi.workspace.chooseOpenApp()
      if (!exe) return
      const result = await harnessApi.workspace.openExternalWith(filePath, `app:${exe}`)
      if (result.ok) {
        onClose()
        return
      }
      message.error(t('harness.fileExplorer.openWithFailed', { reason: result.error ?? '' }))
    } catch (error) {
      message.error(t('harness.fileExplorer.openWithFailed', { reason: (error as Error).message }))
    } finally {
      setBusy(false)
    }
  }, [busy, filePath, message, onClose, t])

  const rowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    width: '100%',
    boxSizing: 'border-box',
    padding: '7px 10px',
    borderRadius: 8,
    border: `1px solid ${token.colorBorderSecondary}`,
    background: token.colorFillQuaternary,
    color: token.colorText,
    fontSize: 13,
    textAlign: 'left',
    cursor: busy ? 'default' : 'pointer',
    opacity: busy ? 0.6 : 1
  }

  return (
    <Modal
      open={open}
      title={t('harness.fileExplorer.openWithTitle')}
      onCancel={onClose}
      footer={null}
      width={430}
      centered
    >
      <p
        style={{
          margin: '2px 0 12px',
          fontSize: 12,
          lineHeight: 1.6,
          color: token.colorTextSecondary,
          overflowWrap: 'anywhere'
        }}
      >
        {t('harness.fileExplorer.openWithHint', {
          name: filePath ? baseName(filePath) : ''
        })}
      </p>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          maxHeight: 280,
          overflowY: 'auto'
        }}
      >
        {targets === null ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '18px 0' }}>
            <Spin size="small" />
          </div>
        ) : targets.length === 0 ? (
          <p style={{ margin: 0, fontSize: 12, color: token.colorTextTertiary }}>
            {t('harness.fileExplorer.openWithEmpty')}
          </p>
        ) : (
          targets.map((row) => (
            <button
              key={row.id}
              type="button"
              disabled={busy}
              onClick={() => void launch(row.id)}
              style={rowStyle}
            >
              <span
                style={{
                  width: 18,
                  height: 18,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flex: '0 0 auto'
                }}
              >
                {row.icon ? <img src={row.icon} alt="" width={18} height={18} /> : null}
              </span>
              <span
                style={{
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap'
                }}
              >
                {row.label}
              </span>
            </button>
          ))
        )}
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: 16
        }}
      >
        <button
          type="button"
          disabled={busy}
          onClick={() => void browse()}
          style={{
            padding: '5px 12px',
            borderRadius: 7,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorFillTertiary,
            color: token.colorTextSecondary,
            fontSize: 12,
            cursor: busy ? 'default' : 'pointer'
          }}
        >
          {t('harness.fileExplorer.openWithBrowse')}
        </button>
        <button
          type="button"
          onClick={onClose}
          style={{
            padding: '5px 12px',
            borderRadius: 7,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: 'transparent',
            color: token.colorTextSecondary,
            fontSize: 12,
            cursor: 'pointer'
          }}
        >
          {t('harness.fileExplorer.openWithCancel')}
        </button>
      </div>
    </Modal>
  )
}

export default OpenWithModal
