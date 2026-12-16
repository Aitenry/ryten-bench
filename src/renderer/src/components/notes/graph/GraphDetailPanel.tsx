import React from 'react'
import { RiShareLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import NotesSidePanel from '../NotesSidePanel'

interface GraphDetailPanelProps {
  /** Panel width (adjustable by dragging the resizer to its left). */
  width: number
  /** Portal host for the graph view's EntityDetail content. */
  bodyRef?: React.Ref<HTMLDivElement>
}

/**
 * Shell-level right-hand panel for the knowledge graph. Mirrors the document outline panel
 * (`NotesSidePanel` + resizer in NotesView); the graph view portals its selected-entity detail
 * into `bodyRef` so graph state stays inside GraphView while the panel owns the column layout.
 */
const GraphDetailPanel: React.FC<GraphDetailPanelProps> = ({ width, bodyRef }) => {
  const { t } = useTranslation()
  return (
    <NotesSidePanel
      width={width}
      title={t('graph.detail.panelTitle')}
      icon={<RiShareLine size={14} />}
    >
      <div ref={bodyRef} className="notes-graph-panel__body custom-scrollbar" />
    </NotesSidePanel>
  )
}

export default GraphDetailPanel
