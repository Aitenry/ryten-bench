/**
 * ant-design adaptor surface (temporary engine layer).
 *
 * Every component in this file is still rendered by ant-design; the design-system layer re-skins
 * them through `ui/tokens.ts` (seed + component tokens) and `ui/styles/ui.css` (structural rules).
 * Call sites never import from `antd` directly — they go through `@renderer/ui`.
 *
 * Why adaptors instead of a full rewrite in the first batch:
 * - behaviour parity is the hard requirement (Modal focus/scroll lock, Select keyboard/multi
 *   select, Form validation, Table rendering, DatePicker calendar). Rebuilding those in one step
 *   would risk silent regressions across ~130 files with no renderer test suite.
 * - the visual identity lives in tokens + CSS, so the redesign is complete without touching the
 *   behaviour engine.
 *
 * The native replacements land batch by batch behind the same exports (see
 * `docs/ui/02-architecture-and-batches.md`); when a component moves to `components/native/*`, only
 * this file and the barrel change.
 */

import React from 'react'
import { App as AntApp, Modal as AntModal, Popconfirm as AntPopconfirm } from 'antd'
import type { ModalFuncProps, ModalProps, PopconfirmProps } from 'antd'
import { RiErrorWarningLine } from '@remixicon/react'
import { CONFIRM_DIALOG_WIDTH } from '../tokens'

/**
 * Risk-confirm defaults for imperative dialogs (`Modal.confirm`, `Modal.useModal`,
 * `App.useApp().modal`).
 *
 * Every confirmation in the app must share the same card geometry, amber outline alert icon,
 * close button, and initial focus on Cancel. Applying the defaults centrally here keeps call
 * sites declarative while the design-system layer owns the confirm language.
 */
type ConfirmKind = 'info' | 'success' | 'error' | 'warning' | 'confirm'
type ModalHookApi = ReturnType<typeof AntModal.useModal>[0]

const confirmWarningIcon = React.createElement(
  'span',
  { className: 'rb-confirm-icon', 'aria-hidden': true },
  React.createElement(RiErrorWarningLine, { size: 16 })
)

function withConfirmDefaults(kind: ConfirmKind, config: ModalFuncProps): ModalFuncProps {
  const isRiskConfirm = kind === 'confirm' || kind === 'warning'
  const defaults: ModalFuncProps = {
    width: CONFIRM_DIALOG_WIDTH,
    closable: true,
    ...(isRiskConfirm ? { icon: confirmWarningIcon } : {})
  }
  return {
    ...defaults,
    ...config,
    ...(isRiskConfirm
      ? { focusable: { autoFocusButton: 'cancel' as const, ...(config.focusable ?? {}) } }
      : {})
  }
}

function wrapHookApi(api: ModalHookApi): ModalHookApi {
  return {
    info: (config) => api.info(withConfirmDefaults('info', config)),
    success: (config) => api.success(withConfirmDefaults('success', config)),
    error: (config) => api.error(withConfirmDefaults('error', config)),
    warning: (config) => api.warning(withConfirmDefaults('warning', config)),
    confirm: (config) => api.confirm(withConfirmDefaults('confirm', config))
  } as ModalHookApi
}

function useWrappedModal(): ReturnType<typeof AntModal.useModal> {
  const [api, contextHolder] = AntModal.useModal()
  const wrappedApi = React.useMemo(() => wrapHookApi(api), [api])
  return [wrappedApi, contextHolder]
}

function useWrappedApp(): ReturnType<typeof AntApp.useApp> {
  const context = AntApp.useApp()
  const modal = React.useMemo(() => wrapHookApi(context.modal), [context.modal])
  return React.useMemo(() => ({ ...context, modal }), [context, modal])
}

const wrapStaticConfirm =
  (kind: ConfirmKind) =>
  (config: ModalFuncProps): ReturnType<typeof AntModal.confirm> => {
    const fn = AntModal[kind] as (props: ModalFuncProps) => ReturnType<typeof AntModal.confirm>
    return fn(withConfirmDefaults(kind, config))
  }

const ModalComponent = (props: ModalProps): React.ReactElement =>
  React.createElement(AntModal, props)
ModalComponent.displayName = 'Modal'

export const Modal = Object.assign(ModalComponent, {
  confirm: wrapStaticConfirm('confirm'),
  info: wrapStaticConfirm('info'),
  success: wrapStaticConfirm('success'),
  error: wrapStaticConfirm('error'),
  warning: wrapStaticConfirm('warning'),
  useModal: useWrappedModal,
  destroyAll: AntModal.destroyAll,
  config: AntModal.config,
  _InternalPanelDoNotUseOrYouWillBeFired: AntModal._InternalPanelDoNotUseOrYouWillBeFired
}) as typeof AntModal

const AppComponent = (props: React.ComponentProps<typeof AntApp>): React.ReactElement =>
  React.createElement(AntApp, props)
AppComponent.displayName = 'App'

export const App = Object.assign(AppComponent, { useApp: useWrappedApp }) as typeof AntApp

const popconfirmWarningIcon = React.createElement(RiErrorWarningLine, { size: 16 })
const PopconfirmComponent = (props: PopconfirmProps): React.ReactElement =>
  React.createElement(AntPopconfirm, { icon: popconfirmWarningIcon, ...props })
PopconfirmComponent.displayName = 'Popconfirm'

/** Popconfirm uses the same amber outline alert icon as the modal confirmations. */
export const Popconfirm = Object.assign(PopconfirmComponent, {
  _InternalPanelDoNotUseOrYouWillBeFired: AntPopconfirm._InternalPanelDoNotUseOrYouWillBeFired
}) as typeof AntPopconfirm

// Layout
export { Flex, Row, Col, Space } from 'antd'
export { Card } from 'antd'
export { Typography } from 'antd'
export { Descriptions } from 'antd'
export { Avatar } from 'antd'
export { Badge } from 'antd'

// Data entry
export { Button } from 'antd'
export { Input } from 'antd'
export { InputNumber } from 'antd'
export { Select } from 'antd'
export { Checkbox } from 'antd'
export { Radio } from 'antd'
export { Switch } from 'antd'
export { Segmented } from 'antd'
export { Slider } from 'antd'
export { DatePicker } from 'antd'
export { TimePicker } from 'antd'
export { Form } from 'antd'
export { Tree } from 'antd'

// Overlays
export { Drawer } from 'antd'
export { Dropdown } from 'antd'
export { Tooltip } from 'antd'
export { Popover } from 'antd'

// Data display / feedback
export { Table } from 'antd'
export { Tabs } from 'antd'
export { Collapse } from 'antd'
export { Tag } from 'antd'
export { Empty } from 'antd'
export { Spin } from 'antd'
export { Alert } from 'antd'
export { Progress } from 'antd'
export { Skeleton } from 'antd'
export { Pagination } from 'antd'
export { Image } from 'antd'

// Application-level services
export { message } from 'antd'
