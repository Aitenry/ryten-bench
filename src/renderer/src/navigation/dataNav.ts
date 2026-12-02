/**
 * Section model of the "System data" settings page.
 *
 * The data platform is no longer a top-level area with its own sidebar entry (`/data/**`): the same
 * content lives inside Settings as one section (Settings -> General -> System data), with an
 * in-panel segmented control for Overview | Backups | Sync | Vault. This module keeps the section
 * ids, order and label keys in one place so the settings panel and the section views cannot drift.
 *
 * Icons are stored as components instead of elements so this stays a plain `.ts` module.
 */
import type { RemixiconComponentType } from '@remixicon/react'
import {
  RiArchiveStackLine,
  RiDashboardLine,
  RiRefreshLine,
  RiShieldKeyholeLine
} from '@remixicon/react'

/** Stable ids of the in-panel sections. */
export type DataSectionId = 'overview' | 'backups' | 'sync' | 'vault'

export interface DataSectionDefinition {
  readonly id: DataSectionId
  /** i18n key of the segmented-control label. */
  readonly labelKey: string
  /** i18n key of the longer section description (also rendered by the section view header). */
  readonly descriptionKey: string
  readonly icon: RemixiconComponentType
}

/** Sections in display order. The first entry is the default selection. */
export const DATA_SECTIONS: readonly DataSectionDefinition[] = [
  {
    id: 'overview',
    labelKey: 'data.sections.overview.label',
    descriptionKey: 'data.sections.overview.description',
    icon: RiDashboardLine
  },
  {
    id: 'backups',
    labelKey: 'data.sections.backups.label',
    descriptionKey: 'data.sections.backups.description',
    icon: RiArchiveStackLine
  },
  {
    id: 'sync',
    labelKey: 'data.sections.sync.label',
    descriptionKey: 'data.sections.sync.description',
    icon: RiRefreshLine
  },
  {
    id: 'vault',
    labelKey: 'data.sections.vault.label',
    descriptionKey: 'data.sections.vault.description',
    icon: RiShieldKeyholeLine
  }
]

/** Section shown when the settings page opens. */
export const DEFAULT_DATA_SECTION: DataSectionId = 'overview'

const SECTION_BY_ID = new Map<DataSectionId, DataSectionDefinition>(
  DATA_SECTIONS.map((section) => [section.id, section])
)

export function isDataSectionId(value: string | undefined): value is DataSectionId {
  return value !== undefined && SECTION_BY_ID.has(value as DataSectionId)
}

export function dataSectionById(id: string | undefined): DataSectionDefinition | undefined {
  return id !== undefined ? SECTION_BY_ID.get(id as DataSectionId) : undefined
}
