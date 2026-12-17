import React from 'react'
import { RiErrorWarningLine } from '@remixicon/react'
import { CONFIRM_DIALOG_WIDTH } from '../tokens'
import { Button, Modal } from './antd-adapters'

export interface RiskConfirmDialogProps {
  /** Whether the dialog is open */
  open: boolean
  /** Header title shown next to the amber outline alert icon */
  title: React.ReactNode
  /** Body copy and optional confirm options (use `.rb-confirm-options` / `.rb-confirm-option`) */
  children?: React.ReactNode
  okText: React.ReactNode
  cancelText: React.ReactNode
  /** Use the danger (error) hue for the primary action */
  danger?: boolean
  /** Show a loading spinner on the primary action and block closing while an action runs */
  loading?: boolean
  /** Defaults to the shared confirm dialog width (440px) */
  width?: number
  onOk: () => void | Promise<void>
  onCancel: () => void
}

/**
 * Controlled risk-confirmation dialog (the stateful counterpart of `Modal.confirm`).
 *
 * Use it instead of a plain `<Modal>` when a confirmation needs local state or async loading.
 * It shares the confirm dialog tokens and CSS rules (`ui.css`: `.rb-confirm-modal` and
 * `.ant-modal-confirm`): 440px card, 20px radius, amber outline alert icon, 16px/600 title,
 * 14px body copy, 36px action buttons, close button in the corner, and initial focus on Cancel.
 */
export const RiskConfirmDialog: React.FC<RiskConfirmDialogProps> = ({
  open,
  title,
  children,
  okText,
  cancelText,
  danger = false,
  loading = false,
  width = CONFIRM_DIALOG_WIDTH,
  onOk,
  onCancel
}) => {
  const handleCancel = (): void => {
    if (!loading) onCancel()
  }

  return (
    <Modal
      open={open}
      width={width}
      className="rb-confirm-modal"
      title={
        <span className="rb-confirm-heading">
          <span className="rb-confirm-icon" aria-hidden="true">
            <RiErrorWarningLine size={16} />
          </span>
          <span>{title}</span>
        </span>
      }
      footer={null}
      closable={loading ? { disabled: true } : true}
      mask={{ closable: false }}
      destroyOnHidden
      onCancel={handleCancel}
    >
      <div className="rb-confirm-content">{children}</div>
      <div className="rb-confirm-actions">
        <Button autoFocus disabled={loading} onClick={handleCancel}>
          {cancelText}
        </Button>
        <Button type="primary" danger={danger} loading={loading} onClick={() => void onOk()}>
          {okText}
        </Button>
      </div>
    </Modal>
  )
}
