/**
 * Navigation model of the Plugin hub area (`/plugins/**`).
 *
 * One module declares the three levels of the area so the shell sidebar, the router, the hub page
 * and the window-title mapping cannot drift:
 *
 * - L1: the "Plugins" sidebar entry (`/plugins`);
 * - L2: the in-page section rail (Installed | Discover | Workshop);
 * - L3: the section content, with `/plugins/<section>/<pluginId>` as the plugin detail route and
 *   `/plugins/workshop` itself acting as the workshop editor.
 *
 * The Discover section only exists in editions whose cloud seam exposes a platform catalog. The
 * model does not inspect the edition: callers pass the capability flag from the seam
 * (`pluginHubCapabilities`) to `availablePluginSections`, so a pristine build simply never receives
 * that section.
 *
 * Icons are stored as components instead of elements so this stays a plain `.ts` module.
 */
import type { RemixiconComponentType } from '@remixicon/react'
import { RiApps2Line, RiCompass3Line, RiHammerLine, RiPlug2Line } from '@remixicon/react'

/** Route prefix of the whole area. */
export const PLUGIN_BASE_PATH = '/plugins'

/** Stable ids of the L2 sections; they are also the `:section` route segment. */
export type PluginSectionId = 'installed' | 'discover' | 'workshop'

export interface PluginSectionDefinition {
  readonly id: PluginSectionId
  /** i18n key of the rail label, the window-title fragment and the section header title. */
  readonly labelKey: string
  /** i18n key of the longer section description shown in the page header. */
  readonly descriptionKey: string
  readonly icon: RemixiconComponentType
  /** Only present when the cloud seam exposes the platform-backed catalog (connected edition). */
  readonly requiresCloud?: boolean
}

/**
 * Capabilities the edition seam contributes to the navigation model.
 *
 * The shared navigation code reads this instead of the edition constant: a pristine build passes
 * `{ discover: false }` and the platform section never appears in the rail or the router.
 */
export interface PluginNavCapabilities {
  /** Whether the connected platform catalog (Discover) is available in this edition. */
  readonly discover: boolean
}

/**
 * The L1 entry ("Plugins" in the system sidebar).
 *
 * The sidebar label and the fallback window title are declared in `shell.ts` with every other
 * navigation string; this object only records which keys and route belong to the entry.
 */
export const PLUGIN_L1 = {
  id: 'plugins',
  path: PLUGIN_BASE_PATH,
  labelKey: 'shell.nav.plugins',
  /** Window-title fragment used when only the area root (`/plugins`) is open. */
  windowTitleKey: 'shell.windowTitle.plugins',
  icon: RiApps2Line
} as const

/** L2 sections, in rail order. The first entry is the default route target. */
export const PLUGIN_SECTIONS: readonly PluginSectionDefinition[] = [
  {
    id: 'installed',
    labelKey: 'plugins.sections.installed.label',
    descriptionKey: 'plugins.sections.installed.description',
    icon: RiPlug2Line
  },
  {
    id: 'discover',
    labelKey: 'plugins.sections.discover.label',
    descriptionKey: 'plugins.sections.discover.description',
    icon: RiCompass3Line,
    requiresCloud: true
  },
  {
    id: 'workshop',
    labelKey: 'plugins.sections.workshop.label',
    descriptionKey: 'plugins.sections.workshop.description',
    icon: RiHammerLine
  }
]

/** Section rendered when the URL only names the area (`/plugins`). */
export const DEFAULT_PLUGIN_SECTION: PluginSectionId = 'installed'

const SECTION_BY_ID = new Map<PluginSectionId, PluginSectionDefinition>(
  PLUGIN_SECTIONS.map((section) => [section.id, section])
)

export function isPluginSectionId(value: string | undefined): value is PluginSectionId {
  return value !== undefined && SECTION_BY_ID.has(value as PluginSectionId)
}

export function pluginSectionById(id: string | undefined): PluginSectionDefinition | undefined {
  return id !== undefined ? SECTION_BY_ID.get(id as PluginSectionId) : undefined
}

/**
 * Sections exposed by an edition, in rail order.
 *
 * Sections marked `requiresCloud` are filtered out unless the seam reports that capability, so a
 * pristine build never shows or routes Discover.
 */
export function availablePluginSections(
  capabilities: PluginNavCapabilities
): readonly PluginSectionDefinition[] {
  return PLUGIN_SECTIONS.filter((section) => !section.requiresCloud || capabilities.discover)
}

/** Whether the given section id exists in this edition. */
export function isPluginSectionAvailable(
  id: string | undefined,
  capabilities: PluginNavCapabilities
): boolean {
  return availablePluginSections(capabilities).some((section) => section.id === id)
}

/** Absolute L2 path of a section (`/plugins/installed`). */
export function pluginSectionPath(id: PluginSectionId): string {
  return `${PLUGIN_BASE_PATH}/${id}`
}

/** Whether a section has an L3 plugin detail route below it. The workshop is itself level 3. */
export function pluginSectionHasDetail(id: PluginSectionId): boolean {
  return id === 'installed' || id === 'discover'
}

/** Absolute L3 detail path (`/plugins/installed/<pluginId>`). */
export function pluginDetailPath(section: PluginSectionId, pluginId: string): string {
  return `${pluginSectionPath(section)}/${pluginId}`
}

/**
 * Target of the legacy `/plugins/:pluginId` URL.
 *
 * Before the three-level split every plugin detail lived at `/plugins/:pluginId`; those links still
 * exist in conversations, docs and the login return address, so they redirect to the detail route
 * below the Installed section.
 */
export function legacyPluginDetailPath(pluginId: string): string {
  return pluginDetailPath(DEFAULT_PLUGIN_SECTION, pluginId)
}

/**
 * Resolve the L2 section from a pathname (`/plugins`, `/plugins/installed`,
 * `/plugins/discover/<id>`).
 *
 * Returns `undefined` when the pathname is outside the area or only names the area itself, so the
 * callers can redirect (`/plugins` → default section) or fall back to the L1 title.
 */
export function pluginSectionFromPathname(pathname: string): PluginSectionDefinition | undefined {
  const segments = pathname.split('/').filter((segment) => segment.length > 0)
  if (segments[0] !== 'plugins') return undefined
  return pluginSectionById(segments[1])
}

/**
 * i18n key of the native window title for a pathname.
 *
 * The title names the active L2 section (matching the Data area); the area itself, plugin detail
 * routes before their own component takes over the title, and unknown paths fall back to the L1
 * label.
 */
export function pluginWindowTitleKey(pathname: string): string {
  return pluginSectionFromPathname(pathname)?.labelKey ?? PLUGIN_L1.windowTitleKey
}
