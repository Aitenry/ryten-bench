import React, { useState } from 'react'
import { RiArrowRightSLine, RiTerminalBoxLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { ShinyIcon, ShinyText } from '@renderer/components/effects/ShinyText'
import { useWorkspaceBridge } from '../../../contexts/harness/workspace-bridge'
import { harnessApi } from '../../../api/harness'
import { TruncatedTooltipText, MONO_FONT } from './TruncatedTooltipText'
import type { ToolCardStyle } from './ToolResultCard'
import type { ToolCall } from '../../../../../shared/harness/types'

/**
 * Dedicated single-line card for the model-side persistent terminal tools
 * (`terminal_open` / `terminal_send` / `terminal_read` / `terminal_close` / `terminal_list`).
 *
 * One row only, matching the rest of the chat tool cards: icon + usage content (command /
 * session / cwd) + compact session id + status metadata + click-through. Clicking opens the live
 * session in the AI terminal monitor tab (or the stored call output when the session is gone).
 */
type TerminalOperation = 'open' | 'send' | 'read' | 'close' | 'list'

const OPERATION_LABEL_KEYS = {
  open: 'harness.terminalCard.open',
  send: 'harness.terminalCard.running',
  read: 'harness.terminalCard.read',
  close: 'harness.terminalCard.close',
  list: 'harness.terminalCard.list'
} as const satisfies Record<TerminalOperation, string>

const operationOf = (tool: ToolCall): TerminalOperation => {
  const fromCard = tool.card?.terminalOperation
  if (fromCard) return fromCard
  if (tool.name.startsWith('terminal_')) {
    const op = tool.name.slice('terminal_'.length)
    if (op in OPERATION_LABEL_KEYS) return op as TerminalOperation
  }
  return 'send'
}

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

export interface TerminalToolCardProps {
  tool: ToolCall
  topicId: number | null
  phase?: 'preparing' | 'executing'
  isNested?: boolean
  style: ToolCardStyle
}

export const TerminalToolCard: React.FC<TerminalToolCardProps> = ({
  tool,
  topicId,
  phase,
  isNested = false,
  style
}) => {
  const { t } = useTranslation()
  const bridge = useWorkspaceBridge()
  const [hover, setHover] = useState(false)
  const [busy, setBusy] = useState(false)

  const card = tool.card
  const input = (tool.input ?? {}) as Record<string, unknown>
  const op = operationOf(tool)
  const sessionId = card?.sessionId ?? textOf(input.session_id)
  const command = card?.command ?? textOf(input.command)
  const shell = card?.shell ?? textOf(input.shell)
  const cwd = card?.cwd ?? textOf(input.cwd)
  const errorMessage = card?.status === 'error' ? card.message : undefined
  const isError = Boolean(errorMessage)
  const alive = card?.alive
  const timedOut = Boolean(card?.timedOut)
  const binary = Boolean(card?.binary)
  const truncated = Boolean(card?.truncated)
  const unreadChars = card?.unreadChars ?? 0
  const sessionCount = card?.sessionCount
  const chars = card?.chars ?? (typeof tool.output === 'string' ? tool.output.length : 0)

  const size = isNested ? 14 : 16
  const fontSize = isNested ? 12 : 13
  const metaSize = isNested ? 11 : 12
  const bg = style.isDarkMode ? 'rgba(255,255,255,0.04)' : '#f9fafb'
  const hoverBg = style.isDarkMode ? 'rgba(255,255,255,0.08)' : '#f1f2f4'

  const label = t(OPERATION_LABEL_KEYS[op])
  const primaryTitle =
    op === 'send'
      ? (command ?? label)
      : op === 'open'
        ? [label, shell, cwd].filter(Boolean).join(' · ')
        : op === 'read' || op === 'close'
          ? sessionId
            ? `${label} · ${sessionId}`
            : label
          : label

  const canDetail = Boolean(card?.detail && tool.id && topicId != null)
  const canOpenSession = Boolean(sessionId && topicId != null && bridge?.openTerminal)
  const clickable = !phase && !isError && (canOpenSession || canDetail)
  const actionTitle = canOpenSession
    ? t('harness.terminalCard.openSession')
    : t('harness.terminalCard.viewOutput')

  const handleClick = async (): Promise<void> => {
    if (!clickable || busy) return
    if (canOpenSession && topicId != null && sessionId) {
      setBusy(true)
      try {
        const listed = await harnessApi.terminal.list(topicId).catch(() => null)
        if (listed?.sessions?.some((session) => session.sessionId === sessionId)) {
          bridge?.openTerminal?.(sessionId)
          return
        }
      } finally {
        setBusy(false)
      }
      if (!canDetail) {
        bridge?.openTerminal?.(sessionId)
        return
      }
    }
    if (canDetail && topicId != null && tool.id && bridge) {
      bridge.openToolDetail({
        topicId,
        callId: tool.id,
        kind: 'terminal',
        title: primaryTitle
      })
    }
  }

  let meta: React.ReactNode = null
  if (phase) {
    meta = (
      <ShinyText baseColor={style.colorTextSecondary}>
        {phase === 'preparing'
          ? t('harness.assistantMessage.toolPreparing')
          : t('harness.terminalCard.running')}
      </ShinyText>
    )
  } else if (isError) {
    meta = (
      <span
        data-terminal-error
        title={errorMessage}
        style={{
          flex: '0 1 auto',
          minWidth: 0,
          height: 18,
          display: 'inline-flex',
          alignItems: 'center',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          lineHeight: '18px',
          color: '#ef4444'
        }}
      >
        {errorMessage}
      </span>
    )
  } else if (op === 'send') {
    if (timedOut) {
      meta = <span style={{ color: '#c98a2b' }}>{t('harness.terminalCard.timedOut')}</span>
    } else if (chars > 0) {
      meta = (
        <span style={{ fontFamily: MONO_FONT }}>
          {t('harness.terminalCard.chars', { count: chars })}
        </span>
      )
    }
  } else if (op === 'read') {
    const parts: string[] = []
    if (chars > 0) parts.push(t('harness.terminalCard.chars', { count: chars }))
    if (truncated) parts.push(t('harness.terminalCard.truncated'))
    if (parts.length > 0) meta = parts.join(' · ')
  } else if (op === 'open') {
    meta = (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <span
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: alive === false ? '#b9bec7' : '#49aa19',
            flexShrink: 0
          }}
        />
        {alive === false ? t('harness.terminalCard.closed') : t('harness.terminalCard.alive')}
      </span>
    )
  } else if (op === 'close') {
    meta = t('harness.terminalCard.closed')
  } else if (op === 'list' && typeof sessionCount === 'number') {
    meta = t('harness.terminalCard.sessionCount', { count: sessionCount })
  }

  const showSessionChip = Boolean(sessionId && !isError && op !== 'read' && op !== 'close')
  const sessionShort = sessionId?.replace(/^term-/, '')
  const primaryColor = style.colorText
  const primaryFont = op === 'send' ? MONO_FONT : undefined

  return (
    <div
      data-terminal-card={op}
      data-tool-card={tool.name}
      data-tool-progress={phase ? '1' : undefined}
      data-terminal-session={sessionId || undefined}
      data-terminal-single-line="1"
      onClick={() => void handleClick()}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title={clickable ? actionTitle : undefined}
      style={{
        background: hover && clickable ? hoverBg : bg,
        border: 'var(--ant-line-width) var(--ant-line-type) var(--ant-color-border)',
        marginBottom: isNested ? '4px' : '6px',
        borderRadius: '8px',
        padding: '9px 12px',
        display: 'flex',
        alignItems: 'center',
        alignContent: 'center',
        flexWrap: 'nowrap',
        gap: 8,
        minWidth: 0,
        lineHeight: '18px',
        cursor: clickable ? 'pointer' : 'default',
        transition: 'background 0.15s',
        opacity: busy ? 0.7 : 1
      }}
    >
      {phase ? (
        <ShinyIcon icon={RiTerminalBoxLine} size={size} baseColor={style.colorTextSecondary} />
      ) : (
        <RiTerminalBoxLine
          size={size}
          style={{
            color: isError ? '#ef4444' : style.colorTextSecondary,
            flexShrink: 0,
            display: 'block'
          }}
        />
      )}
      {op === 'send' && command ? (
        <>
          <span
            style={{
              flex: '0 0 auto',
              fontFamily: MONO_FONT,
              fontSize,
              lineHeight: '18px',
              color: style.colorTextTertiary
            }}
          >
            $
          </span>
          <TruncatedTooltipText
            text={command}
            shinyBaseColor={phase ? style.colorTextSecondary : undefined}
            style={{
              fontFamily: MONO_FONT,
              fontSize,
              lineHeight: '18px',
              color: primaryColor
            }}
          />
        </>
      ) : (
        <TruncatedTooltipText
          text={primaryTitle}
          shinyBaseColor={phase ? style.colorTextSecondary : undefined}
          style={{
            fontFamily: primaryFont,
            fontSize,
            lineHeight: '18px',
            color: primaryColor
          }}
        />
      )}
      {showSessionChip && sessionShort ? (
        <span
          data-terminal-session-chip
          title={sessionId}
          style={{
            flex: '0 0 auto',
            fontSize: metaSize,
            lineHeight: '18px',
            height: 18,
            display: 'inline-flex',
            alignItems: 'center',
            opacity: 0.7,
            color: style.colorTextTertiary,
            whiteSpace: 'nowrap'
          }}
        >
          {sessionShort}
        </span>
      ) : null}
      {meta ? (
        <span
          style={{
            flex: isError ? '0 1 auto' : '0 0 auto',
            minWidth: 0,
            height: 18,
            display: 'inline-flex',
            alignItems: 'center',
            fontSize: metaSize,
            lineHeight: '18px',
            color: phase ? style.colorTextSecondary : style.colorTextTertiary,
            whiteSpace: 'nowrap',
            overflow: isError ? 'hidden' : undefined
          }}
        >
          {meta}
        </span>
      ) : unreadChars > 0 && op === 'send' && !isError ? (
        <span
          style={{
            flex: '0 0 auto',
            fontSize: metaSize,
            height: 18,
            lineHeight: '18px',
            display: 'inline-flex',
            alignItems: 'center',
            color: style.colorTextTertiary,
            whiteSpace: 'nowrap'
          }}
        >
          {t('harness.terminalCard.unread', { count: unreadChars })}
        </span>
      ) : binary ? (
        <span
          style={{
            flex: '0 0 auto',
            fontSize: metaSize,
            height: 18,
            lineHeight: '18px',
            display: 'inline-flex',
            alignItems: 'center',
            color: style.colorTextTertiary
          }}
        >
          {t('harness.terminalCard.binary')}
        </span>
      ) : null}
      {clickable ? (
        <RiArrowRightSLine
          size={isNested ? 14 : 16}
          style={{
            color: style.colorTextTertiary,
            opacity: hover ? 1 : 0,
            transition: 'opacity 0.15s',
            flexShrink: 0,
            display: 'block'
          }}
        />
      ) : null}
    </div>
  )
}

export default TerminalToolCard
