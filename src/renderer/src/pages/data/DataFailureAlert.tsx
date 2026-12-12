/**
 * Inline error alert for a `{ ok: false, code, message }` result.
 *
 * Known codes render translated copy; an unknown code falls back to the English diagnostic from
 * the main process. The raw code is always shown, which is what the sync-scope requirement asks
 * for ("shows the error code when it fails").
 */
import React from 'react'
import { Alert, Button } from '@renderer/ui'
import { useTranslation } from '@renderer/i18n'
import type { DataPlatformFailure } from '@shared/data-platform/api'
import { errorMessageKey } from './errors'

export const DataFailureAlert: React.FC<{
  failure: DataPlatformFailure | null
  /** Optional retry handler rendered as a link inside the alert. */
  onRetry?: () => void
  /** Optional primary action (for example "Unlock" when the failure is `vault-locked`). */
  action?: React.ReactNode
}> = ({ failure, onRetry, action }) => {
  const { t } = useTranslation()
  if (!failure) return null
  const messageKey = errorMessageKey(failure.code)
  const message = messageKey ? t(messageKey as never) : failure.message
  return (
    <Alert
      type="error"
      showIcon
      style={{ marginBottom: 14 }}
      action={action}
      title={message}
      description={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontFamily: 'monospace', fontSize: 11, opacity: 0.85 }}>
            {t('data.common.errorCode')}: {failure.code}
          </span>
          {onRetry && (
            <Button size="small" type="link" style={{ padding: 0, height: 'auto' }} onClick={onRetry}>
              {t('data.common.retry')}
            </Button>
          )}
        </div>
      }
    />
  )
}
