/**
 * Plugin hub -> Workshop section (`/plugins/workshop`).
 *
 * The workshop used to be a modal on the plugin repository page; it is now the L3 content of its
 * own L2 section. The embedded `WorkshopSettings` view is imported unchanged (drafts / build /
 * verify / install / export / open folder).
 *
 * The assistant sidebar lives under `/harness`, so clicking a plugin row there writes a
 * cross-route request first and then navigates here; this view takes the pending request and opens
 * the requested draft once the workshop has mounted.
 */
import React, { useEffect, useState } from 'react'
import { useTranslation } from '@renderer/i18n'
import WorkshopSettings from '@renderer/components/harness/settings/WorkshopSettings'
import {
  subscribeWorkshopModalRequest,
  takeWorkshopModalRequest
} from '@renderer/components/harness/workshop/workshop-modal-request'
import { SettingsPageHeader } from '@renderer/components/system/settings/SettingsUI'
import type { PluginSectionDefinition } from '@renderer/navigation/pluginNav'

export interface WorkshopViewProps {
  /** Active section definition (label/description come from the shared nav model). */
  readonly section: PluginSectionDefinition
}

const WorkshopView: React.FC<WorkshopViewProps> = ({ section }) => {
  const { t } = useTranslation()
  const [draftPending, setDraftPending] = useState<string | null>(null)

  /**
   * Pick up the pending "open this draft" request, whether it was staged before navigation or while
   * the section was already mounted.
   */
  useEffect(() => {
    const apply = (request: { draftId?: string } | null): void => {
      if (!request) return
      if (request.draftId) setDraftPending(request.draftId)
    }
    apply(takeWorkshopModalRequest())
    return subscribeWorkshopModalRequest(() => apply(takeWorkshopModalRequest()))
  }, [])

  /**
   * `WorkshopSettings` subscribes to `workshop-open-draft` after it mounts, so the expand request is
   * dispatched on the next tick rather than in the same commit.
   */
  useEffect(() => {
    if (!draftPending) return
    const id = draftPending
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('workshop-open-draft', { detail: { id } }))
      setDraftPending(null)
    }, 80)
    return () => window.clearTimeout(timer)
  }, [draftPending])

  return (
    <div data-plugin-view="workshop">
      <SettingsPageHeader
        title={t(section.labelKey as never)}
        description={t(section.descriptionKey as never)}
      />
      <WorkshopSettings embedded />
    </div>
  )
}

export default WorkshopView
