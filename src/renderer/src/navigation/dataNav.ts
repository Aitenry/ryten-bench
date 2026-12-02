/**
 * Navigation model of the Data Platform area (`/data/**`, RFC §10.1).
 *
 * One module declares the three levels of the area so the shell sidebar, the router and the
 * window-title mapping cannot drift:
 *
 * - L1: the "Data" sidebar entry (`/data`);
 * - L2: the in-page section rail (Overview | Backups | Sync | Vault);
 * - L3: the section content, with `/data/backups/:backupId` as the one dedicated detail route.
 *
 * Icons are stored as components instead of elements so this stays a plain `.ts` module.
 */
import type { RemixiconComponentType } from '@remixicon/react'
import {
  RiArchiveStackLine,
  RiDashboardLine,
  RiDatabase2Line,
  RiRefreshLine,
  RiShieldKeyholeLine
} from '@remixicon/react'

/** Route prefix of the whole area. */
export const DATA_BASE_PATH = '/data'

/** Stable ids of the L2 sections; they are also the `:section` route parameter. */
export type DataSectionId = 'overview' | 'backups' | 'sync' | 'vault'

export interface DataSectionDefinition {
  readonly id: DataSectionId
  /** i18n key of the rail label and the window-title fragment. */
  readonly labelKey: string
  /** i18n key of the longer section description shown in the page header. */
  readonly descriptionKey: string
  readonly icon: RemixiconComponentType
}

/**
 * The L1 entry ("Data" in the system sidebar).
 *
 * The sidebar label and the fallback window title are declared in `shell.ts` with every other
 * navigation string; this object only records which keys and route belong to the entry.
 */
export const DATA_L1 = {
  id: 'data',
  path: DATA_BASE_PATH,
  labelKey: 'shell.nav.data',
  /** Window-title fragment used when only the area root (`/data`) is open. */
  windowTitleKey: 'shell.windowTitle.data',
  icon: RiDatabase2Line
} as const

/** L2 sections, in rail order. The first entry is the default route target. */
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

/** Section rendered when the URL only names the area (`/data`). */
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

/** Absolute L2 path of a section (`/data/backups`). */
export function dataSectionPath(id: DataSectionId): string {
  return `${DATA_BASE_PATH}/${id}`
}

/**
 * Resolve the L2 section from a pathname (`/data`, `/data/backups`, `/data/backups/<id>`).
 *
 * Returns `undefined` when the pathname is outside the area or only names the area itself, so the
 * callers can redirect (`/data/unknown` → default section) or fall back to the L1 title.
 */
export function dataSectionFromPathname(pathname: string): DataSectionDefinition | undefined {
  const segments = pathname.split('/').filter((segment) => segment.length > 0)
  if (segments[0] !== 'data') return undefined
  return dataSectionById(segments[1])
}

/**
 * i18n key of the native window title for a pathname.
 *
 * The title names the active L2 section (matching how `/more/:tab` titles name the selected page);
 * the area itself and unknown paths fall back to the L1 label.
 */
export function dataWindowTitleKey(pathname: string): string {
  return dataSectionFromPathname(pathname)?.labelKey ?? DATA_L1.windowTitleKey
}
