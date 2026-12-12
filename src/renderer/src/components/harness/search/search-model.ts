/**
 * Pure model behind the centred conversation search.
 *
 * The dialog owns presentation, per-scope topic loading and the debounced IPC calls; this module
 * decides what a query returns. The list stays flat (conversation hits, then message-body hits) and
 * every row carries the **scope label** (workspace or plugin name) so the UI can put a tag in front
 * of the title without building a tree.
 *
 * Scope rules:
 * - 0 characters: recent conversations of the current mode (each tagged with its workspace/plugin);
 * - 1 character: local conversation-title filtering only (no backend round trip);
 * - 2+ characters: local titles merged with every scope's server search (titles + message bodies);
 * - only the scopes of the **current sidebar mode** are passed in by the caller.
 */

/** Below this length only local title filtering runs. */
export const MIN_SERVER_QUERY_LENGTH = 2

/** Recent conversations per scope when the query is empty. */
export const RECENT_PER_SCOPE_LIMIT = 4

/** Hard caps for the flat list (the dialog scrolls; no virtualization needed). */
export const MAX_CONVERSATION_ROWS = 20
export const MAX_MESSAGE_ROWS = 20

export type SearchScopeKind = 'chat' | 'workspace' | 'plugin'

export interface SearchTopicSource {
  id: number
  title: string
  /** `HarnessTopicRow.updated_at` */
  updated_at?: string | null
  /** `WorkspaceSearchTopicHit.updatedAt` */
  updatedAt?: string | null
}

export interface SearchMessageHitSource {
  dialogueId: number
  topicId: number
  topicTitle: string
  snippet: string
  createdAt: string | null
}

export interface ServerSearchLike {
  query: string
  topics: Array<{ id: number; title: string; updatedAt: string | null }>
  hits: SearchMessageHitSource[]
}

export interface SearchScopeInput {
  key: string
  kind: SearchScopeKind
  title: string
  workspaceId: number | null
  topics: SearchTopicSource[]
  server: ServerSearchLike | null
}

export interface SearchConversationRow {
  kind: 'topic'
  key: string
  topicId: number
  scopeKey: string
  scopeTitle: string
  scopeWorkspaceId: number | null
  title: string
  timeValue: string | null
  snippet?: undefined
}

export interface SearchMessageRow {
  kind: 'message'
  key: string
  topicId: number
  dialogueId: number
  scopeKey: string
  scopeTitle: string
  scopeWorkspaceId: number | null
  title: string
  snippet: string
  timeValue: string | null
}

export type SearchFlatRow = SearchConversationRow | SearchMessageRow

export interface FlatSearchResults {
  conversations: SearchConversationRow[]
  messages: SearchMessageRow[]
}

export function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase()
}

/** Local conversation-title filter (case-insensitive); an empty query returns every topic. */
export function filterLocalTopics<T extends SearchTopicSource>(topics: T[], query: string): T[] {
  const needle = normalizeSearchQuery(query)
  if (!needle) return topics
  return topics.filter((topic) => topic.title.toLowerCase().includes(needle))
}

/** Plugin-draft filter: title or id (kept for the plugin mode scope list). */
export function filterDrafts<T extends { id: string; title: string }>(
  drafts: T[],
  query: string
): T[] {
  const needle = normalizeSearchQuery(query)
  if (!needle) return drafts
  return drafts.filter(
    (draft) =>
      draft.title.toLowerCase().includes(needle) || draft.id.toLowerCase().includes(needle)
  )
}

function topicTime(topic: SearchTopicSource): string | null {
  return topic.updated_at ?? topic.updatedAt ?? null
}

/**
 * Build the flat result set: conversations (title hits / recent) and messages (body hits).
 * Every row keeps `scopeTitle` so the renderer can show the workspace/plugin tag.
 */
export function buildFlatSearchResults(
  scopes: SearchScopeInput[],
  query: string
): FlatSearchResults {
  const needle = normalizeSearchQuery(query)
  const serverEnabled = needle.length >= MIN_SERVER_QUERY_LENGTH
  const conversations: SearchConversationRow[] = []
  const messages: SearchMessageRow[] = []

  for (const scope of scopes) {
    // A plugin without a session has no conversations/messages to search; it is not a row here.
    if (scope.workspaceId == null) continue

    if (!needle) {
      for (const topic of scope.topics.slice(0, RECENT_PER_SCOPE_LIMIT)) {
        conversations.push({
          kind: 'topic',
          key: `topic-${scope.key}-${topic.id}`,
          topicId: topic.id,
          scopeKey: scope.key,
          scopeTitle: scope.title,
          scopeWorkspaceId: scope.workspaceId,
          title: topic.title,
          timeValue: topicTime(topic)
        })
      }
      continue
    }

    const seenTopics = new Set<number>()
    for (const topic of filterLocalTopics(scope.topics, needle)) {
      seenTopics.add(topic.id)
      conversations.push({
        kind: 'topic',
        key: `topic-${scope.key}-${topic.id}`,
        topicId: topic.id,
        scopeKey: scope.key,
        scopeTitle: scope.title,
        scopeWorkspaceId: scope.workspaceId,
        title: topic.title,
        timeValue: topicTime(topic)
      })
    }

    if (!serverEnabled) continue

    for (const topic of scope.server?.topics ?? []) {
      if (seenTopics.has(topic.id)) continue
      seenTopics.add(topic.id)
      conversations.push({
        kind: 'topic',
        key: `topic-${scope.key}-${topic.id}`,
        topicId: topic.id,
        scopeKey: scope.key,
        scopeTitle: scope.title,
        scopeWorkspaceId: scope.workspaceId,
        title: topic.title,
        timeValue: topic.updatedAt
      })
    }

    for (const hit of scope.server?.hits ?? []) {
      messages.push({
        kind: 'message',
        key: `message-${scope.key}-${hit.dialogueId}`,
        topicId: hit.topicId,
        dialogueId: hit.dialogueId,
        scopeKey: scope.key,
        scopeTitle: scope.title,
        scopeWorkspaceId: scope.workspaceId,
        title: hit.topicTitle,
        snippet: hit.snippet,
        timeValue: hit.createdAt
      })
    }
  }

  conversations.sort((a, b) => (b.timeValue ?? '').localeCompare(a.timeValue ?? ''))
  messages.sort((a, b) => (b.timeValue ?? '').localeCompare(a.timeValue ?? ''))
  return {
    conversations: conversations.slice(0, MAX_CONVERSATION_ROWS),
    messages: messages.slice(0, MAX_MESSAGE_ROWS)
  }
}

/** Flatten into keyboard-navigation order: conversation hits first, then message hits. */
export function flattenFlatRows(results: FlatSearchResults): SearchFlatRow[] {
  return [...results.conversations, ...results.messages]
}

export interface HighlightPart {
  text: string
  match: boolean
}

/** Split a snippet into plain/matched parts for <mark> rendering (case-insensitive). */
export function splitHighlight(text: string, needle: string): HighlightPart[] {
  const query = needle.trim()
  if (!query) return [{ text, match: false }]
  const lowerText = text.toLowerCase()
  const lowerQuery = query.toLowerCase()
  const parts: HighlightPart[] = []
  let from = 0
  let at = lowerText.indexOf(lowerQuery)
  while (at >= 0) {
    if (at > from) parts.push({ text: text.slice(from, at), match: false })
    parts.push({ text: text.slice(at, at + query.length), match: true })
    from = at + query.length
    at = lowerText.indexOf(lowerQuery, from)
  }
  if (from < text.length) parts.push({ text: text.slice(from), match: false })
  return parts
}

/** Keep the active row inside bounds when the result set shrinks. */
export function clampActiveIndex(index: number, total: number): number {
  if (total <= 0) return 0
  return Math.min(Math.max(index, 0), total - 1)
}
