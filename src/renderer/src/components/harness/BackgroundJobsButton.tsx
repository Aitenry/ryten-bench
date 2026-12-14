import React from 'react'
import { Button, theme } from '@renderer/ui'
import { RiTerminalBoxLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import StarLightBorder from '@renderer/components/effects/StarLightBorder'

import type { JobSnapshot } from '../../../../shared/harness/types'
import { topBarEntryAriaLabel } from '../../utils/harness/topBarEntry'
import TopBarEntryContent from './TopBarEntryContent'

/**
 * "Background jobs" entry in the top bar (execute run_in_background=true).
 *
 * Per the 2026-11-26 design: the button toggles the job tray below HarnessHeader. The actual job
 * rows expand in a floating panel instead of a Popover/Modal. Data comes from useBackgroundJobs;
 * this component only renders the entry.
 *
 * 2026-11-29: moved out of the left cluster to sit right after the subagent/collab entry, and
 * restyled as the same compact text button as that entry (icon + count, no "Background jobs ·" prefix)
 * so the two top-bar entries line up and the button no longer takes a wide box of its own.
 */
interface BackgroundJobsButtonProps {
  jobs: JobSnapshot[]
  open: boolean
  onToggle: () => void
}

/** Number of active jobs (stopping counts as still running, matching the tray's stop button) */
const activeCountOf = (jobs: JobSnapshot[]): number =>
  jobs.filter((job) => job.status === 'running' || job.status === 'stopping').length

const BackgroundJobsButton: React.FC<BackgroundJobsButtonProps> = ({ jobs, open, onToggle }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()

  if (jobs.length === 0) return null

  const activeCount = activeCountOf(jobs)
  const summary =
    activeCount > 0
      ? t('harness.backgroundJobs.runningCount', { count: activeCount })
      : t('harness.backgroundJobs.totalCount', { count: jobs.length })
  const entryLabel = topBarEntryAriaLabel(t('harness.backgroundJobs.title'), summary)

  return (
    <Button
      type="text"
      size="small"
      className="harness-topbar-entry star-light-host star-light-button"
      data-background-jobs-button
      data-background-jobs-open={open ? '1' : '0'}
      data-open={open ? '1' : '0'}
      aria-expanded={open}
      aria-label={entryLabel}
      title={entryLabel}
      onClick={onToggle}
      style={{ padding: 'var(--harness-topbar-entry-padding, 0 10px 0 4px)', flexShrink: 0 }}
    >
      {activeCount > 0 && <StarLightBorder />}
      <TopBarEntryContent
        open={open}
        icon={<RiTerminalBoxLine size={15} style={{ color: token.colorTextSecondary }} />}
        title={t('harness.backgroundJobs.title')}
        summary={summary}
      />
    </Button>
  )
}

export default BackgroundJobsButton
