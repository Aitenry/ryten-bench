/**
 * Capability catalog formatting (pure logic, no electron / no fs).
 *
 * Backs the `list_capabilities` tool: it turns the app's tools / skills / MCP servers / models into
 * the short "value — description" list a model copies into a subagent's or a scheduled task's
 * form fields.
 *
 * Rules (user requirement):
 * - only the **name and description** are shown — no source, no enabled/connected state;
 * - the value is the exact identifier to fill in (`name` / skill `id` / `mcp@<namespace>`);
 * - list mode truncates descriptions to keep the output small (model rows are exempt: their
 *   capability summary and default marker must survive); detail mode (exact `query`) keeps the
 *   full description;
 * - identifiers are never truncated.
 */

export type CapabilityKind = 'tools' | 'skills' | 'mcp' | 'models'

/** One row of the catalog: the exact value plus its human readable description */
export interface CapabilityEntry {
  /** Exact identifier to copy (tool name / skill id / mcp@namespace) */
  value: string
  /** Human name when it differs from the value (skill name, MCP server name) */
  name?: string
  description: string
}

/** Localized copy for the catalog (labels, titles, empty/footer texts) */
export interface CapabilityTexts {
  labels: Record<CapabilityKind, string>
  titles: Record<CapabilityKind, string>
  none: string
  noDescription: string
  footer: string
}

/** Description cap in list mode (detail mode is never truncated) */
export const DESCRIPTION_LIMIT = 80

/** Capability summary of one model route (`list_capabilities` kind:"models") */
export interface ModelCapabilitySummary {
  image?: boolean
  tools?: boolean
  reasoning?: boolean
  /** Marks the provider row the app uses by default */
  isDefault?: boolean
}

/** Localized labels of the model capability summary */
export interface ModelCapabilityTexts {
  image: string
  tools: string
  reasoning: string
  unknown: string
  default: string
}

/**
 * Description of one model row: `<model> · <capabilities> · [default]`.
 *
 * `list_capabilities(kind:"models")` replaced the former `list_subagent_models` tool, so this row
 * must carry everything that tool showed: the model id, its capability summary and the default
 * marker. Pure, so the row shape stays covered by the offline catalog test.
 */
export function formatModelDescription(
  model: string,
  capabilities: ModelCapabilitySummary | undefined,
  texts: ModelCapabilityTexts
): string {
  const labels: string[] = []
  if (capabilities?.image) labels.push(texts.image)
  if (capabilities?.tools) labels.push(texts.tools)
  if (capabilities?.reasoning) labels.push(texts.reasoning)
  const summary = labels.length > 0 ? labels.join(' · ') : texts.unknown
  return `${model} · ${summary}${capabilities?.isDefault ? ` · ${texts.default}` : ''}`
}

/** Collapse whitespace and trim (tool descriptions occasionally carry newlines) */
function normalize(text: string): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Truncate a description to the list-mode cap */
export function truncateDescription(text: string, limit = DESCRIPTION_LIMIT): string {
  const clean = normalize(text)
  if (!clean) return ''
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean
}

/** Render one row: `- <value>（<name>）— <description>` */
export function formatEntry(
  entry: CapabilityEntry,
  texts: Pick<CapabilityTexts, 'noDescription'>,
  full = false
): string {
  const label =
    entry.name && entry.name !== entry.value ? `${entry.value}（${entry.name}）` : entry.value
  const description = full ? normalize(entry.description) : truncateDescription(entry.description)
  return `- ${label} — ${description || texts.noDescription}`
}

/** Full list for one kind, followed by the one-line agentConfig note */
export function formatCapabilityList(
  kind: CapabilityKind,
  entries: CapabilityEntry[],
  texts: CapabilityTexts
): string {
  const lines = [`## ${texts.titles[kind]}`]
  if (entries.length === 0) {
    lines.push(texts.none)
  } else {
    // Model rows are never truncated: the capability summary and the default marker sit after the
    // model id, and cutting them off would silently lose the information agent_create needs.
    const full = kind === 'models'
    for (const entry of entries) lines.push(formatEntry(entry, texts, full))
  }
  lines.push('', texts.footer)
  return lines.join('\n')
}

/** One entry with its full (untruncated) description */
export function formatCapabilityDetail(
  kind: CapabilityKind,
  entry: CapabilityEntry,
  texts: CapabilityTexts
): string {
  return [`## ${texts.titles[kind]}`, formatEntry(entry, texts, true)].join('\n')
}

/** Exact identifier lookup (case-sensitive: the form values are case-sensitive) */
export function findCapability(
  entries: CapabilityEntry[],
  query: string | undefined
): CapabilityEntry | undefined {
  const needle = String(query ?? '').trim()
  if (!needle) return undefined
  return entries.find((entry) => entry.value === needle)
}

/** All identifiers of a kind, for the "not found" hint */
export function listCapabilityIds(entries: CapabilityEntry[]): string {
  return entries.map((entry) => entry.value).join(', ')
}
