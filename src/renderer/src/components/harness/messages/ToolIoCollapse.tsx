import React, { useState } from 'react'
import { Collapse, theme } from '@renderer/ui'
import { RiArrowLeftRightLine } from '@remixicon/react'
import { ShinyText, ShinyIcon } from '@renderer/components/effects/ShinyText'
import { useTranslation } from '@renderer/i18n'
import FoldBody from './FoldBody'
import ToolTextPreview from './ToolTextPreview'
import { getToolStatusLabel } from '../../../utils/harness/harnessHelpers'
import { toolIconFor } from '../../../utils/harness/toolIcons'
import type { ToolCall } from '../../../../../shared/harness/types'

/** Center every collapse header vertically (same rule as the other folds in the message list) */
const COLLAPSE_HEADER_CENTERED = { header: { alignItems: 'center' } } as const

interface ToolIoCollapseProps {
  tool: ToolCall
  /** Running phase only: preparing / executing shows the glossy status label and blocks folding */
  phase?: 'preparing' | 'executing'
  /** Nested inside a subagent fold: smaller type, tighter spacing and a shorter content window */
  nested?: boolean
  codeBg: string
  collapseBg: string
  colorTextSecondary: string
  /** The message is still streaming: the content box follows the bottom while the user stays there */
  streamingFollow: boolean
  /** Per-chunk follow trigger (message.lastChunkAt) */
  followSignal?: number
}

/**
 * Generic tool card (tools without a dedicated result card).
 *
 * The card used to lay out both "Input:" and "Output:" one under the other. User (2026-12-10):
 * "do not show the input any more, and do not label the content as input or output — just show the
 * output. Put an icon at the right of the fold header; clicking it switches between input and
 * output, with output as the default." So the body shows the output only, with no section labels,
 * and the header's right-hand icon flips to the input JSON on demand.
 *
 * The view state lives here, not in AssistantMessage: a message can hold hundreds of tool calls,
 * and the parent's block render cache is keyed per block / message state. A per-card toggle kept
 * local re-renders one card instead of rebuilding that table.
 */
const ToolIoCollapse: React.FC<ToolIoCollapseProps> = ({
  tool,
  phase,
  nested = false,
  codeBg,
  collapseBg,
  colorTextSecondary,
  streamingFollow,
  followSignal
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [showInput, setShowInput] = useState(false)
  const inProgress = Boolean(phase)
  const toolName = tool.name || t('harness.assistantMessage.toolCallFallback')
  const toolLabel = getToolStatusLabel(t, toolName, phase)
  // The in-progress header keeps the same icon as the tool's completed custom card; unrecognised
  // tools (MCP / mnemon without a prefix) fall back to no icon
  const InProgressIcon = inProgress ? toolIconFor(toolName) : undefined
  const switchLabel = showInput
    ? t('harness.assistantMessage.toolViewOutput')
    : t('harness.assistantMessage.toolViewInput')
  // Historical blocks are typed as `output: string` but older persisted data may carry a missing
  // or non-string value; normalize once so ToolTextPreview never receives undefined
  const outputText =
    typeof tool.output === 'string'
      ? tool.output
      : tool.output == null
        ? ''
        : JSON.stringify(tool.output, null, 2)

  /**
   * Header view switch.
   *
   * It sits in antd's `extra` slot (the right end of the fold header) and therefore inside the
   * header's click area: stop both the click and the key event, otherwise switching the view also
   * folds / unfolds the card. Hidden while the call is running — the body is not reachable then
   * (`collapsible: disabled`), so the switch would have nothing to reveal.
   */
  const viewSwitch = (
    <button
      type="button"
      data-tool-io-toggle={showInput ? 'input' : 'output'}
      onClick={(event) => {
        event.stopPropagation()
        setShowInput((prev) => !prev)
      }}
      onKeyDown={(event) => event.stopPropagation()}
      title={switchLabel}
      aria-label={switchLabel}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: '0 0 auto',
        padding: 0,
        border: 'none',
        background: 'transparent',
        // Primary marks "the input is showing"; otherwise the control stays as quiet as the
        // other secondary icons in the message list
        color: showInput ? token.colorPrimary : colorTextSecondary,
        cursor: 'pointer',
        lineHeight: 0
      }}
    >
      <RiArrowLeftRightLine size={nested ? 12 : 14} />
    </button>
  )

  return (
    <Collapse
      styles={COLLAPSE_HEADER_CENTERED}
      items={[
        {
          key: 'tool-io',
          label: nested ? (
            <span style={{ color: colorTextSecondary }} className="text-xs">
              {inProgress ? (
                <ShinyText baseColor={colorTextSecondary}>{toolLabel}</ShinyText>
              ) : (
                toolLabel
              )}
            </span>
          ) : inProgress ? (
            <ShinyText baseColor={colorTextSecondary}>{toolLabel}</ShinyText>
          ) : (
            toolLabel
          ),
          collapsible: inProgress ? 'disabled' : undefined,
          extra: inProgress ? undefined : viewSwitch,
          children: (
            /* Fixed height + interruptible bottom-follow, like the other tool content boxes.
               `key` changes with the view so each side starts at its own top instead of inheriting
               the other side's scroll offset; FoldBody also re-measures its overflow on mount. */
            <FoldBody
              key={showInput ? 'input' : 'output'}
              maxHeight={nested ? 192 : 256}
              expandable={false}
              streaming={streamingFollow}
              followSignal={followSignal}
              className={nested ? 'ml-2 px-1.5' : 'px-1.5'}
              kind={nested ? 'tool-nested' : 'tool'}
            >
              {showInput ? (
                /* No heading: the user reads the arguments as the card's content, not as a
                   separate "input" section */
                <pre
                  style={{ background: codeBg }}
                  className={`p-2 rounded overflow-x-auto ${nested ? 'text-xs' : 'text-sm'}`}
                >
                  {JSON.stringify(tool.input, null, 2)}
                </pre>
              ) : outputText ? (
                /* Plain-text output goes through ToolTextPreview: when very long (read_file is
                   capped at 2,000,000 characters) only the leading part is rendered, so the
                   renderer is not OOM-ed by text nodes */
                <ToolTextPreview text={outputText} codeBg={codeBg} />
              ) : null}
            </FoldBody>
          )
        }
      ]}
      expandIcon={
        InProgressIcon
          ? () => (
              <ShinyIcon
                icon={InProgressIcon}
                size={nested ? 12 : 14}
                baseColor={colorTextSecondary}
              />
            )
          : undefined
      }
      defaultActiveKey={[]}
      size="small"
      style={{ marginBottom: nested ? '4px' : '6px', background: collapseBg }}
      className="rounded-lg border-0"
    />
  )
}

export default ToolIoCollapse
