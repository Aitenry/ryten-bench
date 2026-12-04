/**
 * Collect the deliverables of one assistant message from the `present` tool **cards**.
 *
 * Why not the tool input: the input is whatever the model wrote, including paths that failed
 * validation (`/`, an invented `/knowledge/...` mount, a deleted file). The main process projects a
 * `card.deliverables` list only after each entry passed validation, so trusting the card is what
 * keeps an unopenable file card out of the reply. Historical blocks written before that projection
 * have no `card.deliverables` and therefore show no card (the old raw input is never re-rendered).
 */
import type { MessageBlock, PresentedDeliverable } from '../../../../shared/harness/types'

export interface DeliverableRow extends PresentedDeliverable {
  /** Stable de-duplication key: `file:<virtual path>` or `doc:<document id>` */
  key: string
}

/** Path → comparison key (separators normalized, no trailing slash) */
function pathKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '')
}

function rowOf(item: PresentedDeliverable): DeliverableRow | null {
  const path = typeof item.path === 'string' ? item.path.trim() : ''
  const documentId =
    typeof item.documentId === 'number' && Number.isInteger(item.documentId) && item.documentId > 0
      ? item.documentId
      : undefined
  if (!path && documentId === undefined) return null
  if (path && documentId !== undefined) return null
  const description =
    typeof item.description === 'string' && item.description.trim()
      ? item.description.trim()
      : undefined
  const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : undefined
  return {
    key: path ? `file:${pathKey(path)}` : `doc:${documentId}`,
    path: path || undefined,
    documentId,
    title,
    description
  }
}

/** Validated deliverables of this message, in first-appearance order, de-duplicated by target */
export function collectDeliverables(blocks: MessageBlock[]): DeliverableRow[] {
  const out: DeliverableRow[] = []
  const seen = new Set<string>()
  for (const block of blocks) {
    if (block.type !== 'tool') continue
    const tool = block.tool
    if (!tool || tool.name !== 'present') continue
    const card = tool.card
    if (!card || card.status === 'error') continue
    if (!Array.isArray(card.deliverables)) continue
    for (const item of card.deliverables) {
      const row = rowOf(item)
      if (!row || seen.has(row.key)) continue
      seen.add(row.key)
      out.push(row)
    }
  }
  return out
}
