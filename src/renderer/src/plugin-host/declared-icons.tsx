import { type ReactNode } from 'react'
import {
  RiCalendar2Line,
  RiChatAiLine,
  RiDashboardLine,
  RiDiscLine,
  RiFileCopy2Line,
  RiPlugLine,
  RiTiktokFill,
  RiWalletLine
} from '@remixicon/react'
import type { RemixiconComponentType } from '@remixicon/react'

/**
 * Manifest icon **names** → glyph nodes for plugin cards and the detail-page header.
 *
 * Why a table: plugin manifests are JSON (from disk or the plugin hub), so an icon is a name
 * string rather than a component. Only names listed here resolve; anything else returns `null`
 * and the caller falls back to the puzzle piece — never throw, because a bad icon must not blank
 * a card.
 *
 * Legacy note: the `menu` field was removed from the plugin contract (plugins have no sidebar
 * entry), but already-published manifests and locally installed plugins still carry `menu.icon`,
 * so this lookup stays for brand rendering.
 */
const DECLARED_ICON_COMPONENTS: Record<string, RemixiconComponentType> = {
  RiPlugLine,
  RiDashboardLine,
  RiCalendar2Line,
  RiDiscLine,
  RiChatAiLine,
  RiFileCopy2Line,
  // Brand icons that appear in real manifests but are not workshop icon-picker candidates
  RiTiktokFill,
  RiWalletLine
}

/**
 * Name → icon node (adjustable size): `null` when the name is unknown, so the caller decides the
 * fallback (the plugin panel uses a puzzle piece with an id-derived gradient).
 */
export function declaredIconGlyph(name: string | undefined, size = 16): ReactNode {
  if (!name) return null
  const Icon = DECLARED_ICON_COMPONENTS[name]
  return Icon ? <Icon size={size} /> : null
}
