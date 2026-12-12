import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RiSearchLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { SkeletonListRows } from '@renderer/components/system/Skeleton'
import { harnessApi, type WorkspaceSearchResult } from '@renderer/api/harness'
import type { HarnessTopicRow } from '@shared/harness/types'
import { formatRelativeTime } from './format-relative-time'
import {
  buildFlatSearchResults,
  clampActiveIndex,
  flattenFlatRows,
  MIN_SERVER_QUERY_LENGTH,
  normalizeSearchQuery,
  splitHighlight,
  type FlatSearchResults,
  type SearchFlatRow,
  type SearchScopeInput,
  type SearchTopicSource
} from './search-model'
import './harness-search.css'

/**
 * Centred conversation search.
 *
 * The overlay stays a flat list: conversation-title hits first, then message-body hits. Every row
 * starts with a **scope tag** (workspace or plugin name), so results from different workspaces are
 * still distinguishable without a tree. Only the scopes of the current sidebar mode are passed in
 * by the sidebar.
 *
 * Shortcut: Ctrl/Cmd+F is registered by the sidebar; Escape, Tab and the arrow/Enter navigation
 * are handled here because focus lives in the query input.
 */

export interface HarnessSearchScope {
  key: string
  kind: 'chat' | 'workspace' | 'plugin'
  title: string
  /** Workspace searched for this scope; null for a plugin that has no conversation yet */
  workspaceId: number | null
}

export interface HarnessSearchDialogProps {
  open: boolean
  /** Scopes of the **current sidebar mode** (work workspaces / plugins / chat root) */
  scopes: HarnessSearchScope[]
  onClose: () => void
  onOpenTopic: (
    topicId: number,
    scopeWorkspaceId: number | null,
    dialogueId?: number
  ) => void | Promise<void>
}

const SEARCH_DEBOUNCE_MS = 200
const SERVER_RESULT_LIMIT = 8

type ScopeTopics = Record<string, SearchTopicSource[]>
type ScopeServerResults = Record<string, WorkspaceSearchResult | null>

const sortRecent = (topics: SearchTopicSource[]): SearchTopicSource[] =>
  [...topics].sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))

export const HarnessSearchDialog: React.FC<HarnessSearchDialogProps> = ({
  open,
  scopes,
  onClose,
  onOpenTopic
}) => {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [scopeTopics, setScopeTopics] = useState<ScopeTopics>({})
  const [serverByScope, setServerByScope] = useState<ScopeServerResults>({})
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const trimmedQuery = query.trim()
  const normalizedQuery = normalizeSearchQuery(query)
  const serverSearchEnabled =
    open && trimmedQuery.length >= MIN_SERVER_QUERY_LENGTH && scopes.some((s) => s.workspaceId != null)

  // Reset per open and focus the query; restore focus to the trigger on close.
  useEffect(() => {
    if (!open) {
      setQuery('')
      setScopeTopics({})
      setServerByScope({})
      setLoading(false)
      setFailed(false)
      setActiveIndex(0)
      return
    }
    const previous = document.activeElement as HTMLElement | null
    setQuery('')
    setServerByScope({})
    setLoading(false)
    setFailed(false)
    setActiveIndex(0)
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus())
    return () => {
      window.cancelAnimationFrame(frame)
      previous?.focus?.()
    }
  }, [open])

  // Recent conversations of every current-mode scope (one local SQLite read per scope).
  useEffect(() => {
    if (!open || scopes.length === 0) return
    let cancelled = false
    void Promise.all(
      scopes.map(async (scope) => {
        if (scope.workspaceId == null) return [scope.key, []] as const
        try {
          const rows = await harnessApi.harness.getAllTopics(scope.workspaceId)
          const topics = rows
            .filter((row: HarnessTopicRow) => !row.archived_at)
            .map((row: HarnessTopicRow) => ({
              id: row.id,
              title: row.title,
              updated_at: row.updated_at
            }))
          return [scope.key, sortRecent(topics)] as const
        } catch {
          return [scope.key, []] as const
        }
      })
    ).then((entries) => {
      if (!cancelled) setScopeTopics(Object.fromEntries(entries) as ScopeTopics)
    })
    return () => {
      cancelled = true
    }
  }, [open, scopes])

  // Debounced search across every scope of the current mode (titles + message bodies).
  useEffect(() => {
    if (!serverSearchEnabled) {
      setServerByScope({})
      setLoading(false)
      setFailed(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setFailed(false)
    setServerByScope({})
    const searchableScopes = scopes.filter((scope) => scope.workspaceId != null)
    const timer = window.setTimeout(() => {
      void Promise.all(
        searchableScopes.map(async (scope) => {
          try {
            const result = await harnessApi.harness.searchWorkspace({
              query: trimmedQuery,
              workspaceId: scope.workspaceId ?? undefined,
              limit: SERVER_RESULT_LIMIT
            })
            return [scope.key, result] as const
          } catch {
            return [scope.key, null] as const
          }
        })
      ).then((entries) => {
        if (cancelled) return
        setServerByScope(Object.fromEntries(entries) as ScopeServerResults)
        setFailed(entries.length > 0 && entries.every(([, result]) => result === null))
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [serverSearchEnabled, trimmedQuery, scopes])

  const results = useMemo<FlatSearchResults>(
    () =>
      buildFlatSearchResults(
        scopes.map(
          (scope): SearchScopeInput => ({
            key: scope.key,
            kind: scope.kind,
            title: scope.title,
            workspaceId: scope.workspaceId,
            topics: scopeTopics[scope.key] ?? [],
            server: serverByScope[scope.key] ?? null
          })
        ),
        query
      ),
    [query, scopeTopics, scopes, serverByScope]
  )
  const rows = useMemo(() => flattenFlatRows(results), [results])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  useEffect(() => {
    setActiveIndex((index) => clampActiveIndex(index, rows.length))
  }, [rows.length])

  const openRow = useCallback(
    (row: SearchFlatRow): void => {
      void onOpenTopic(
        row.topicId,
        row.scopeWorkspaceId,
        row.kind === 'message' ? row.dialogueId : undefined
      )
    },
    [onOpenTopic]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      // Keep app-level single-key shortcuts from firing while the modal is open.
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key === 'Tab') {
        // Only the query input is tabbable; keep focus inside the dialog.
        event.preventDefault()
        inputRef.current?.focus()
        return
      }
      if (event.nativeEvent.isComposing) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (rows.length > 0) setActiveIndex((index) => (index + 1) % rows.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (rows.length > 0) setActiveIndex((index) => (index - 1 + rows.length) % rows.length)
        return
      }
      if (event.key === 'Enter') {
        const row = rows[activeIndex]
        if (!row) return
        event.preventDefault()
        openRow(row)
      }
    },
    [activeIndex, onClose, openRow, rows]
  )

  if (!open) return null

  const placeholder = t('harness.sidebar.searchDialog.placeholder')

  const renderSnippet = (snippet: string): React.ReactNode =>
    splitHighlight(snippet, query).map((part, index) =>
      part.match ? (
        <mark key={index}>{part.text}</mark>
      ) : (
        <React.Fragment key={index}>{part.text}</React.Fragment>
      )
    )

  const renderRow = (row: SearchFlatRow, index: number): React.ReactNode => {
    const active = index === activeIndex
    const time = formatRelativeTime(t, row.timeValue)
    return (
      <button
        key={row.key}
        type="button"
        id={`hs-row-${index}`}
        role="option"
        aria-selected={active}
        tabIndex={-1}
        className="hs-row"
        data-active={active ? '1' : '0'}
        data-search-topic-id={row.kind === 'topic' ? row.topicId : undefined}
        data-search-dialogue-id={row.kind === 'message' ? row.dialogueId : undefined}
        data-search-hit-topic-id={row.kind === 'message' ? row.topicId : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={() => setActiveIndex(index)}
        onClick={() => openRow(row)}
      >
        <span className="hs-row-main">
          <span className="hs-scope-label" title={row.scopeTitle}>
            {row.scopeTitle}
          </span>
          <span className="hs-row-title">
            {row.title || t('harness.sidebar.searchUntitledTopic')}
          </span>
          {time && <span className="hs-row-time">{time}</span>}
        </span>
        {row.kind === 'message' && (
          <span className="hs-row-snippet">{renderSnippet(row.snippet)}</span>
        )}
      </button>
    )
  }

  const resultContent = (() => {
    if (scopes.length === 0) {
      return <div className="hs-empty">{t('harness.sidebar.searchDialog.noScope')}</div>
    }
    if (loading && rows.length === 0) {
      return (
        <div className="hs-skeleton">
          <SkeletonListRows rows={4} />
        </div>
      )
    }
    if (failed && rows.length === 0) {
      return <div className="hs-empty">{t('harness.sidebar.searchFailed')}</div>
    }
    if (rows.length === 0) {
      if (normalizedQuery.length > 0 && normalizedQuery.length < MIN_SERVER_QUERY_LENGTH) {
        return <div className="hs-empty">{t('harness.sidebar.searchDialog.minChars')}</div>
      }
      if (normalizedQuery.length >= MIN_SERVER_QUERY_LENGTH) {
        return <div className="hs-empty">{t('harness.sidebar.searchDialog.noMatchInScope')}</div>
      }
      return <div className="hs-empty">{t('harness.sidebar.searchDialog.noRecent')}</div>
    }

    let rowIndex = -1
    return (
      <>
        {results.conversations.length > 0 && (
          <div className="hs-group">
            <div className="hs-group-title">{t('harness.sidebar.searchScopeTopics')}</div>
            {results.conversations.map((row) => {
              rowIndex += 1
              return renderRow(row, rowIndex)
            })}
          </div>
        )}
        {results.messages.length > 0 && (
          <div className="hs-group">
            <div className="hs-group-title">{t('harness.sidebar.searchScopeMessages')}</div>
            {results.messages.map((row) => {
              rowIndex += 1
              return renderRow(row, rowIndex)
            })}
          </div>
        )}
      </>
    )
  })()

  return createPortal(
    <div
      className="hs-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="hs-panel"
        role="dialog"
        aria-modal="true"
        aria-label={placeholder}
        onKeyDown={handleKeyDown}
      >
        <div className="hs-search-row">
          <RiSearchLine size={18} className="hs-search-icon" aria-hidden />
          <input
            ref={inputRef}
            className="hs-input"
            type="text"
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls="harness-search-results"
            aria-autocomplete="list"
            aria-activedescendant={rows.length > 0 ? `hs-row-${activeIndex}` : undefined}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={placeholder}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <div
          id="harness-search-results"
          className="hs-results"
          role="listbox"
          aria-label={placeholder}
          data-harness-search-results="1"
        >
          {resultContent}
        </div>
        <div className="hs-footer">
          <span>
            <kbd className="hs-kbd">↑</kbd>
            <kbd className="hs-kbd">↓</kbd>
            {t('harness.sidebar.searchDialog.navigate')}
          </span>
          <span>
            <kbd className="hs-kbd">Enter</kbd>
            {t('harness.sidebar.searchDialog.open')}
          </span>
          <span>
            <kbd className="hs-kbd">Esc</kbd>
            {t('harness.sidebar.searchDialog.close')}
          </span>
        </div>
      </div>
    </div>,
    document.body
  )
}

export default HarnessSearchDialog
