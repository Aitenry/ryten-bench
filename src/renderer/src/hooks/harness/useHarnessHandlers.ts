import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { useLocation } from 'react-router-dom'

import { useMessage } from '@renderer/hooks/useMessage'
import { useTranslation } from '@renderer/i18n'
import { coalesceChunks, answerTailIndices } from '../../utils/harness/harnessHelpers'
import {
  getCapabilities,
  getProviderDisplayName,
  isEmbeddingProvider,
  sortReasoningEfforts,
  supportsCapability,
  supportsReasoningEffort
} from '@renderer/utils/providerMeta'
import { createTurnGuard } from '@renderer/utils/harness/turn-guard'
import { applyChunkToMessages } from '../../utils/harness/applyChunk'
import {
  composeQuotedMessage,
  messageTitleText,
  normalizeQuoteText,
  type QuoteDraft,
  type QuoteItem
} from '../../utils/harness/quote'
import { mergeLoadedHistory } from '../../utils/harness/history-merge'
import {
  TURN_RECONCILE_POLL_MS,
  nextTurnReconcile,
  pickPersistedTurn
} from '../../utils/harness/turn-reconcile'
import {
  applySettledDialogue,
  attachTurnDialogueIds,
  ensureStreamTarget,
  isEmptyAssistantCard
} from '../../utils/harness/stream-target'
import type {
  HarnessTopicRow,
  PermissionMode,
  QueuedMessageView,
  StreamChunk
} from '../../../../shared/harness/types'
import type { TurnIntent } from '../../../../shared/harness/interaction/types'
import { closeInProgressToolBlocks } from '../../../../shared/harness/tool-closeout'
import { modelSpecOf, resolveModelSpecProviderId } from '../../../../shared/harness/model-spec'
import type { Attachment, HarnessToolInfo, Message } from '../../types/harness/types'
import type { LlmProviderConfig } from '../../../../main/database/mapper/provider'
import { harnessApi, type AgentSelectionView } from '../../api/harness'
import { getMemoryScope, setMemoryScope } from '../../utils/harness/memory-scope'
import { isChatScope } from '../../../../shared/harness/memory-scope'
import { useTopicRunStatus } from './useTopicRunStatus'

const TOPICS_PAGE_SIZE = 20
const MESSAGES_PAGE_SIZE = 20 // 10 message pairs

// ── Streaming chunk batching parameters (renderer OOM fix) ──────────────
// See startStreamListener below: high-frequency chunks are queued, then coalesced into one
// React commit per adaptive interval. The longer the message text, the more expensive each
// full markdown render, so the interval grows linearly with text length (capped at MAX below).
const CHUNK_FLUSH_BASE_INTERVAL_MS = 33 // regular flush interval (<= ~30 commits/s)
const CHUNK_FLUSH_MAX_INTERVAL_MS = 300 // adaptive cap for very long text
const CHUNK_FLUSH_INTERVAL_PER_CHAR_MS = 1 / 2000 // +1ms interval per 2k characters

const INPUT_HISTORY_STORAGE_KEY = 'rytenbench.harness.inputHistory'
const INPUT_HISTORY_MAX = 100
/**
 * Global input history cache (localStorage-backed module singleton, so storage is not
 * re-parsed on every render).
 */
let inputHistoryCache: string[] | null = null
const loadInputHistory = (): string[] => {
  if (inputHistoryCache) return inputHistoryCache
  try {
    const raw = localStorage.getItem(INPUT_HISTORY_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    inputHistoryCache = Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string').slice(-INPUT_HISTORY_MAX)
      : []
  } catch {
    inputHistoryCache = []
  }
  return inputHistoryCache
}

/** Session cache state for each topic */
interface SessionState {
  messages: Message[]
  inputValue: string
  attachments: Attachment[]
  sessionId: string | null
  /**
   * true = this cache started from an empty base because a **background** turn mounted into a topic
   * that was not on screen and had no cache. It holds only the live tail of that turn, so restoring
   * it alone would hide the conversation's earlier history; opening the topic must load the
   * database page and merge this tail into it.
   */
  partial?: boolean
}

export interface UseHarnessHandlersReturn {
  messages: Message[]
  inputValue: string
  setInputValue: React.Dispatch<React.SetStateAction<string>>
  /**
   * Quote attached to the next message, shown as a chip inside the composer and sent as a Markdown
   * blockquote (file quotes also carry their address + line range). null = no pending quote.
   */
  pendingQuote: QuoteItem | null
  /** Attach a quote (conversation selection, or a file-editor selection with source metadata). */
  handleQuoteSelection: (quote: string | QuoteDraft) => void
  /** Remove the pending quote without sending. */
  handleClearQuote: () => void
  /** Focus the composer (called after quoting so the user can type immediately). */
  focusComposer: () => void
  availableTools: HarnessToolInfo[]
  copiedId: string | null
  currentTopicId: number | null
  topics: HarnessTopicRow[]
  /** Workspace id the topics belong to (null = not loaded yet) */
  topicsWorkspaceId: number | null
  sidebarOpen: boolean
  setSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>
  providers: LlmProviderConfig[]
  selectedProviderId: number | null
  /** Select the model for this session (a blank session keeps it as a draft for the INSERT) */
  handleSelectProvider: (providerId: number) => void
  attachments: Attachment[]
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>
  isLoading: boolean
  messagesEndRef: React.RefObject<HTMLDivElement | null>
  textareaRef: React.RefObject<HTMLDivElement | null>
  /** Global input history (browse with Up/Down, recorded by handleSend, persisted in localStorage, max 100) */
  inputHistoryRef: { current: string[] }
  currentSessionIdRef: React.RefObject<string | null>
  currentTopicIdRef: React.RefObject<number | null>
  /** Whether the current session is archived (read-only: input hidden, sending rejected) */
  currentTopicArchived: boolean
  loadingTopicIds: Set<number>
  /**
   * Sessions currently blocked on a question / approval waiting for user confirmation (yellow
   * pulsing dot at the start of the sidebar row). It coexists with loadingTopicIds: when an
   * in-flight session suspends for confirmation, the yellow dot takes precedence.
   */
  awaitingTopicIds: Set<number>
  /**
   * Sessions that just finished naturally and have not been opened by the user yet (green
   * pulsing dot at the start of the sidebar row). The one displayed in the chat window when it
   * finishes is excluded (removed on completion); opening a session clears its dot, and the
   * state is never persisted.
   */
  completedTopicIds: Set<number>
  selectedProvider: LlmProviderConfig | null
  modelSupportsTools: boolean
  modelSupportsVision: boolean
  groupedProviderOptions: {
    label: string
    options: {
      value: number
      label: string
      providerType: string
      /** Reasoning effort of the current model (null = not set) */
      reasoningEffort: string | null
      /** Selectable effort levels declared by this model profile (empty array = not covered) */
      effortLevels: string[]
      /** Whether the current protocol actually sends the effort parameter (UI notes "record only" when unsupported) */
      effortControllable: boolean
    }[]
  }[]
  /** Topic pagination */
  topicsHasMore: boolean
  /** Non-archived conversations in the active workspace (the sidebar's "show N more" row) */
  topicsTotal: number
  topicsLoading: boolean
  /** Full-table refresh in progress (not scroll pagination) */
  topicsRefreshing: boolean
  /** Message pagination (current topic) */
  messagesHasMore: boolean
  messagesLoadingMore: boolean
  handleSelectTopic: (
    topic: HarnessTopicRow,
    options?: { focusDialogueId?: number }
  ) => Promise<void>
  handleDeleteTopic: (topicId: number, e?: React.MouseEvent) => Promise<void>
  handleCopy: (text: string, id: string) => Promise<void>
  handleSend: () => Promise<void>
  /** Goal Enter: start an LLM turn from the goal text (reuses the normal send pipeline) */
  handleStartGoal: (objective: string) => Promise<void>
  /**
   * Materialize the blank session on demand: `/goal` and `/plan` must work before the first
   * message, but a new session has no topic row yet. The first caller creates the topic with the
   * given title (and optionally turns plan mode on), switches the UI to it, and returns its id.
   */
  handleEnsureTopic: (title: string, options?: { planMode?: boolean }) => Promise<number | null>
  handleNewHarness: () => void
  /** Incremented on every external "focus the input" request (see the harness-focus-input listener); the input uses it to place the caret */
  focusInputToken: number
  handleDeleteMessagePair: (msgIndex: number) => Promise<void>
  /** Enter **in-bubble** editing for an orphan question */
  handleStartEditMessage: (msgIndex: number) => void
  /** Submit in-bubble with Enter: replace the question in place and resend (no extra user bubble) */
  handleSubmitEditMessage: (msgIndex: number, content: string) => Promise<void>
  /** Cancel in-bubble editing (Esc) */
  handleCancelEditMessage: () => void
  /** Id of the question being edited in its bubble (used to render it in editable mode) */
  editingMessageId: string | null
  /** Branch: copy the messages up to upToIndex in the current topic into a new topic, then switch both the list and the view */
  handleBranchConversation: (upToIndex: number) => Promise<void>
  handleKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void
  handleStop: () => void
  handleLoadMoreTopics: () => Promise<void>
  handleLoadMoreMessages: () => Promise<void>
  refreshTopics: () => Promise<void>
  /** Steering queue while generating (current topic) */
  queuedMessages: QueuedMessageView[]
  /** Steering text just merged into the current turn (transient feedback, disappears after 2.6s) */
  steeredNotice: string | null
  /** Delete one queued message */
  handleRemoveQueued: (itemId: string) => Promise<void>
  /** Rewrite the text of a queued message */
  handleUpdateQueued: (itemId: string, text: string) => Promise<void>
  /** Steer now: inject this queued message into the running turn */
  handleSteerQueued: (itemId: string) => Promise<void>
  /**
   * The current session's "run selection" for this turn (tools / skills / MCP, picked below the
   * input). Sent with startMessageStream on send and written back to the session by the main
   * process; null = use defaults.
   */
  agentSelection: AgentSelectionView | null
  setAgentSelection: React.Dispatch<React.SetStateAction<AgentSelectionView | null>>
  /**
   * **Draft value** for team collaboration in a blank session (no topic yet).
   *
   * Team collaboration is a topic-level switch (`harness_topic.team_mode`), while "new session"
   * starts blank and only calls `createTopic` on the first message (see `handleNewHarness` and
   * `startTurn`). So a toggle flipped in a blank session is recorded here first and persisted with
   * the INSERT when the topic is created; once a topic exists, the UI reads the topic's own value.
   */
  pendingTeamMode: boolean
  setPendingTeamMode: React.Dispatch<React.SetStateAction<boolean>>
  /**
   * The model this conversation uses, as a portable `provider:model` spec (`harness_topic.model`);
   * null = no choice yet.
   *
   * Same lifecycle as the team switch: an existing session reads it from its topic row and writes
   * a new choice immediately, while a blank session keeps the choice here as a draft and persists
   * it with the INSERT on the first message. `null` therefore means "follow the default model",
   * which is what a new conversation starts from.
   */
  sessionModel: string | null
  /**
   * **Draft permission mode** for a blank session (null = follow the new-session default).
   *
   * The selector in a blank conversation must not change the global "new session default": the
   * choice belongs to the conversation that is about to be created, so it is held here and
   * written onto the topic once the first message creates it.
   */
  pendingPermissionMode: PermissionMode | null
  setPendingPermissionMode: React.Dispatch<React.SetStateAction<PermissionMode | null>>
  /**
   * Dialogue row id to jump to for a session-search hit (sidebar search → open the session and
   * scroll to that message with a highlight). HarnessMessageArea clears it via
   * `clearPendingJumpDialogueId` after consuming it, so switching topics again does not re-jump.
   */
  pendingJumpDialogueId: number | null
  setPendingJumpDialogueId: React.Dispatch<React.SetStateAction<number | null>>
  clearPendingJumpDialogueId: () => void
}

/**
 * Resolve a message's dialogue row id in the database.
 *
 * Messages during streaming use temporary ids (user messages `Date.now().toString()`, assistant
 * messages `timestamp_topic_random`); they are **not** harness_dialogue row ids, so deleting or
 * linking usage with them would hit nonexistent rows. Therefore: prefer the dialogueId returned
 * by the main process; otherwise accept only ids shaped like a small auto-increment integer
 * (timestamps are around 1.7e12 and are always treated as temporary ids).
 */
function resolveDialogueId(message: Message | undefined): number | null {
  if (!message) return null
  if (typeof message.dialogueId === 'number') return message.dialogueId
  const numeric = Number(message.id)
  return Number.isInteger(numeric) && numeric > 0 && numeric < 1e10 ? numeric : null
}

/**
 * Wait (bounded) until the main process reports that the topic has no running turn.
 *
 * Used by "delete this exchange" when a bubble still has its temporary id and the settled-turn
 * index has no entry for it yet: stopping a turn aborts the stream first, and the main process
 * persists the partial answer a moment later (populating that index). Deleting in between would
 * remove the bubbles while their rows are still about to be written, and they would reappear on the
 * next load — exactly the behaviour this fix removes.
 */
async function waitForTurnSettle(topicId: number, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const state = await harnessApi.harness.getTurnState(topicId).catch(() => null)
    if (!state?.active) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

/**
 * User steering **does not alter the conversation flow**: it is a pure injection — the main
 * process merges it into the running turn without persisting it or splitting the assistant
 * message (there is an explicit requirement not to create new conversation content or DB rows).
 *
 * So on the renderer side steering chunks are only receipts and get filtered out: they carry
 * notice text rather than content / reasoning / tool data, and applying them one by one would
 * only trigger useless updates. (The "steered" transient feedback is handled by the queue bar.)
 */
function isSteerChunk(chunk: StreamChunk): boolean {
  return Boolean(chunk.steered)
}

export const useHarnessHandlers = (): UseHarnessHandlersReturn => {
  const { viewMessage } = useMessage()
  const { t } = useTranslation()
  const [messages, setMessages] = useState<Message[]>([])
  const [inputValue, setInputValue] = useState('')
  /**
   * Counter for "put the focus in the input" requests (see the harness-focus-input listener
   * below). The input focuses based on it — content is untouched, so the user can type right
   * after clicking +.
   */
  const [focusInputToken, setFocusInputToken] = useState(0)
  // Session-level run selection (tools/skills/MCP): maintained by the selector row below the input and sent with each message
  const [agentSelection, setAgentSelection] = useState<AgentSelectionView | null>(null)
  /**
   * The same selection, mirrored into a ref so the **send path reads the value as of the click**.
   *
   * Why a ref: `startTurn` is a `useCallback`, so reading `agentSelection` directly freezes the
   * value at the last render in which one of its dependencies changed. In a **blank session** the
   * input does not persist the selection at all (there is no topic yet — see `persistSelection` in
   * HarnessInput), so the closure was the only carrier: after ticking tools and sending, the turn
   * still went out with `agentConfig: undefined` and the main process logged
   * `Tools for this turn: count=0 []`. The model then only had the always-mounted tools (goal /
   * memory) and, for a "summarize my spending every day" request, created a goal instead of a
   * scheduled task. A ref is assigned on every render, so it cannot go stale; the callback itself
   * keeps a stable identity (no extra re-renders, no dependency churn).
   */
  const agentSelectionRef = useRef<AgentSelectionView | null>(agentSelection)
  agentSelectionRef.current = agentSelection
  /**
   * Team collaboration draft value in a blank session (see `UseHarnessHandlersReturn.pendingTeamMode`).
   * Only meaningful while there is no topic: it is written into `team_mode` when the first
   * message creates the topic, then discarded.
   */
  const [pendingTeamMode, setPendingTeamMode] = useState(false)
  /**
   * Permission-mode draft value in a blank session (see
   * `UseHarnessHandlersReturn.pendingPermissionMode`): the selector in a blank conversation must
   * not rewrite the global "new session default", so the choice lives here until the topic is
   * created and is then written to that topic.
   */
  const [pendingPermissionMode, setPendingPermissionMode] = useState<PermissionMode | null>(null)
  const pendingPermissionModeRef = useRef<PermissionMode | null>(pendingPermissionMode)
  pendingPermissionModeRef.current = pendingPermissionMode
  /**
   * Memory scope for the next **new topic** (`plugin:<id>` passed in from a plugin row's "+",
   * `chat` passed in from "chat" mode).
   *
   * Per the user's requirement on 2026-09-28, plugin memory must be independent: previously a
   * plugin conversation used the memory context selected in the workspace, which caused problems.
   * So when a plugin session creates a topic it writes `plugin:<id>` into
   * `harness_topic.memory_scope`, and afterwards (including after a restart) the main process
   * follows the scope stored on the topic (see main/memory-scope.ts); "chat" mode likewise writes
   * `chat` (that mode has no workspace, and its memory should not hang off a workspace).
   *
   * The three values mean different things — do not mix them up:
   * - `undefined` = **nobody is waiting**: use the scope stored on the current topic (the path for
   *   sending a second message into an existing session);
   * - `null` = explicitly want the **workspace** scope (written by a plain "new session" when
   *   clearing a previous pending value);
   * - string = this new topic wants `plugin:<id>` / `chat`.
   *
   * Only needed during the short window with no topic; it is cleared once the topic is created.
   */
  const pendingMemoryScopeRef = useRef<string | null | undefined>(undefined)
  const [availableTools, setAvailableTools] = useState<HarnessToolInfo[]>([])
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLDivElement>(null)
  /** Global input history (browse with Up/Down, recorded by handleSend, persisted in localStorage, max 100) */
  const inputHistoryRef = useRef<string[]>(loadInputHistory())
  const currentSessionIdRef = useRef<string | null>(null)

  /** Id of the currently active workspace */
  const activeWorkspaceIdRef = useRef<number>(0)
  const getActiveWorkspaceId = useCallback(async (): Promise<number> => {
    try {
      const settings = await window.api.systemSettings.getAll()
      const id = settings.harness.activeWorkspaceId ?? 0
      activeWorkspaceIdRef.current = id
      return id
    } catch {
      return activeWorkspaceIdRef.current
    }
  }, [])

  /**
   * After creating a topic in "chat" mode, make the UI follow the **new active working directory**.
   *
   * The main process already switched the active workspace to `<userData>/chat/<topic id>/` in
   * `harness-topic-create` (see ipc/harness-topic.ts), but that is the main process's setting; the
   * renderer's workspace path (explorer root, tool card → real path mapping) and the sidebar
   * active state re-read it from this event. Without it, files written by the first message would
   * open in the panel against the **previous** directory (reporting "file not found").
   */
  const notifyChatTopicActivated = useCallback((workspaceId: number): void => {
    if (!workspaceId) return
    window.dispatchEvent(new CustomEvent('workspace-changed', { detail: { workspaceId } }))
  }, [])

  /** Active agent causeId sets: routes agent events to the correct block */
  const activeSubAgentCauseIdsRef = useRef<Map<number, Set<string>>>(new Map())
  /** Get (or create) a topic's set of running subagent causeIds (used when merging task subagent blocks from chunks) */
  const activeCauseIdsFor = useCallback((topicId: number): Set<string> => {
    let activeCauseIds = activeSubAgentCauseIdsRef.current.get(topicId)
    if (!activeCauseIds) {
      activeCauseIds = new Set()
      activeSubAgentCauseIdsRef.current.set(topicId, activeCauseIds)
    }
    return activeCauseIds
  }, [])
  const [currentTopicId, setCurrentTopicId] = useState<number | null>(null)
  const currentTopicIdRef = useRef<number | null>(null)
  /**
   * Quote attached to the next message (rendered as an inline chip inside the composer).
   *
   * It is prepended to the next message as a Markdown blockquote (see utils/harness/quote); a file
   * quote also carries its address + selected line range on the block's first line, so the model
   * receives the source together with the text. Held here rather than in the composer because two
   * components own different halves of the flow: the message area / file editor capture the
   * selection, the composer displays and sends it. It is intentionally transient — dropped after
   * sending and on session switch.
   */
  const [pendingQuote, setPendingQuote] = useState<QuoteItem | null>(null)
  /** Monotonic id source for the composer chip (transient; never persisted or sent) */
  const quoteIdRef = useRef(0)
  /**
   * Whether the current session is **archived** (read-only): the input is hidden and sending is
   * rejected once opened (user requirement, 2026-11-25: archived content is view-only). The state
   * feeds rendering; the ref feeds callbacks (avoiding stale closure values).
   */
  const [currentTopicArchived, setCurrentTopicArchived] = useState(false)
  const currentTopicArchivedRef = useRef(false)
  /** Write both state and ref together: they must always change in sync */
  const markTopicArchived = useCallback((archived: boolean): void => {
    currentTopicArchivedRef.current = archived
    setCurrentTopicArchived(archived)
    // Archiving removes the composer; a pending quote must not reappear if the conversation is
    // later unarchived.
    if (archived) setPendingQuote(null)
  }, [])
  /**
   * A pending quote belongs to the conversation it was taken from. Switching sessions (or opening
   * a blank one) must not carry it over: the composer would show a quote the new conversation
   * never contained, and the next send would silently attach it there.
   */
  useEffect(() => {
    setPendingQuote(null)
  }, [currentTopicId])
  /**
   * The sidebar notifies this hook when the archive state changes (archive / unarchive): if the
   * change targets the current session, sync the read-only state. Otherwise the input would not
   * come back after unarchiving, or an archived session could still keep sending.
   */
  useEffect(() => {
    const onArchiveChanged = (e: Event): void => {
      const detail = (e as CustomEvent<{ topicId?: number; archived?: boolean }>).detail
      if (detail?.topicId == null || detail.archived == null) return
      if (detail.topicId === currentTopicIdRef.current) markTopicArchived(detail.archived)
    }
    window.addEventListener('harness-topic-archive-changed', onArchiveChanged)
    return () => window.removeEventListener('harness-topic-archive-changed', onArchiveChanged)
  }, [markTopicArchived])
  /**
   * Whether the chat page (`/harness`) is currently shown in the main content area.
   *
   * The green dot must depend on "is this session on screen right now", not just
   * currentTopicId: when the user switches to the library / plugin store, the chat window is not
   * on screen, so a finished session should still notify. It is read when a completion event
   * arrives (see conversationVisibleRef below), hence the ref holds the latest value.
   */
  const location = useLocation()
  const conversationVisible =
    location.pathname === '/harness' || location.pathname.startsWith('/harness/')
  const conversationVisibleRef = useRef(conversationVisible)
  conversationVisibleRef.current = conversationVisible
  /** Which topic the messages React state actually belongs to — detects cross-topic pollution during handleSelectTopic's async gap */
  const messagesBelongToTopicRef = useRef<number | null>(null)
  // Hold the latest message snapshot in a ref (fix: handleDeleteMessagePair used to depend on
  // [messages]; during streaming each chunk rebuilt the callback, breaking React.memo for every
  // message component via onDelete → full re-render of the history on every chunk).
  // Declared early: mounting main-process-initiated turns (mountExternalTurn) also reads it as a
  // fallback for the session cache.
  const messagesSnapshotRef = useRef<Message[]>([])
  messagesSnapshotRef.current = messages
  const [topics, setTopics] = useState<HarnessTopicRow[]>([])
  /** Message to jump to after a session-search hit (dialogueId); MessageArea clears it once scrolled into place */
  const [pendingJumpDialogueId, setPendingJumpDialogueId] = useState<number | null>(null)
  const clearPendingJumpDialogueId = useCallback((): void => {
    setPendingJumpDialogueId(null)
  }, [])
  /** Which workspace the topics currently belong to (keeps an old list from being attached to a new workspace when switching) */
  const [topicsWorkspaceId, setTopicsWorkspaceId] = useState<number | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [providers, setProviders] = useState<LlmProviderConfig[]>([])
  const [selectedProviderId, setSelectedProviderId] = useState<number | null>(null)
  /** Default model of a new conversation (Settings → Models); resolved whenever providers reload */
  const [defaultProviderId, setDefaultProviderId] = useState<number | null>(null)
  const defaultProviderIdRef = useRef<number | null>(defaultProviderId)
  defaultProviderIdRef.current = defaultProviderId
  /**
   * The model the open conversation uses, as a portable `provider:model` spec
   * (`harness_topic.model`). null = no saved choice yet (a blank session follows the default).
   */
  const [sessionModel, setSessionModel] = useState<string | null>(null)
  /** Mirrors for callbacks that must keep a stable identity while reading the latest value */
  const sessionModelRef = useRef<string | null>(sessionModel)
  sessionModelRef.current = sessionModel
  const providersRef = useRef<LlmProviderConfig[]>(providers)
  providersRef.current = providers
  const selectedProviderIdRef = useRef<number | null>(selectedProviderId)
  selectedProviderIdRef.current = selectedProviderId
  const [attachments, setAttachments] = useState<Attachment[]>([])
  /**
   * Latest composer draft / attachments, readable from callbacks that must keep a **stable
   * identity**.
   *
   * Why refs: `saveSessionToCache` used to depend on `[messages, inputValue, attachments]`, so it
   * was recreated on every keystroke; `handleNewHarness` (which calls it) was recreated too, and
   * any effect listing `onNewHarness` in its dependencies re-ran while the user typed. One of
   * those effects resets a broken plugin workspace by calling `onNewHarness()` — with the draft in
   * the dependency graph that reset ran on every keystroke and **deleted whatever was typed**.
   * Keeping the cache writer stable (reading the latest state from refs) removes that churn at the
   * source.
   */
  const inputValueRef = useRef('')
  inputValueRef.current = inputValue
  const attachmentsRef = useRef<Attachment[]>([])
  attachmentsRef.current = attachments
  const [isLoading, setIsLoading] = useState(false)
  const [loadingTopicIds, setLoadingTopicIds] = useState<Set<number>>(new Set())
  /**
   * The other two ends of the sidebar row indicator: waiting for user confirmation (yellow) /
   * just completed (green). "In progress" is not here (see loadingTopicIds); the transition rules
   * for all three live in useTopicRunStatus.
   *
   * `isTopicActive` implements "do not light the green dot when the current chat window
   * finishes" (user requirement, 2026-11-23: remove it automatically if this is the current
   * session window). When a completion event arrives it reads "current topic + is the chat page
   * visible" from refs, so a result the user is already watching needs no green dot; if the user
   * is on another page such as the library / plugin store, the chat window is not in sight and
   * the green dot still shows.
   */
  const { awaitingTopicIds, completedTopicIds, beginTopicTurn, acknowledgeTopic, forgetTopic } =
    useTopicRunStatus({
      isTopicActive: (topicId) =>
        currentTopicIdRef.current === topicId && conversationVisibleRef.current
    })
  /** Id of the question being edited in its bubble (used to render the bubble in editable mode) */
  const [editingOrphanId, setEditingOrphanId] = useState<string | null>(null)

  // ── Steering queue while generating (main process is the single source of truth; only a mirror of the current topic is kept here) ──
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessageView[]>([])
  /** Steering text just merged into the current turn (2.6s transient feedback only; not persisted, not added to the conversation flow) */
  const [steeredNotice, setSteeredNotice] = useState<string | null>(null)
  const steeredNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** topicId → id of the assistant segment currently streaming for that topic (steering splits
   *  segments, and this locates the one to finalize). Bucketed by topic: several topics may
   *  stream at once, and a shared ref would finalize the wrong bubble. */
  const assistantIdByTopicRef = useRef<Map<number, string>>(new Map())

  // ── Pagination state ──
  const [topicsPage, setTopicsPage] = useState(0)
  const [topicsHasMore, setTopicsHasMore] = useState(true)
  const [topicsTotal, setTopicsTotal] = useState(0)
  const [topicsLoading, setTopicsLoading] = useState(false)
  /** "Full-table refresh" in progress (distinct from scroll pagination, so the bottom paging spinner does not flash when switching workspaces) */
  const [topicsRefreshing, setTopicsRefreshing] = useState(false)
  const [messagesPage, setMessagesPage] = useState(0)
  const [messagesHasMore, setMessagesHasMore] = useState(true)
  const [messagesLoadingMore, setMessagesLoadingMore] = useState(false)
  /**
   * Sequence number for session-list refreshes: only the **last initiated** request may write its
   * result back to `topics`.
   *
   * On startup restore / rapid workspace clicks, several "switch workspace" flows run almost
   * simultaneously (each refetches the list) and their IPC round-trip order is not guaranteed:
   * an earlier request can return last and write `topicsWorkspaceId` back to the **previous**
   * workspace. The sidebar then renders by "active workspace" and waits forever for that
   * workspace's list, stuck on the loading skeleton (the 5 grey rows under the plugin row in the
   * user's 2026-11-22 screenshot).
   */
  const topicsRefreshSeqRef = useRef(0)

  // ── Multi-session support ──
  const sessionsRef = useRef<Map<number, SessionState>>(new Map())
  /** Loading state per topicId */
  const isLoadingMapRef = useRef<Map<number, boolean>>(new Map())
  /** Stream chunk cleanup function per topicId */
  const chunkCleanupsRef = useRef<Map<number, () => void>>(new Map())
  /** Stream done cleanup function per topicId */
  const doneCleanupsRef = useRef<Map<number, () => void>>(new Map())
  /** Stream error cleanup function per topicId */
  const errorCleanupsRef = useRef<Map<number, () => void>>(new Map())

  // ── Steering queue sync ──
  // The main process is the single source of truth for the queue: subscribe to broadcasts here
  // and fetch once when switching topics. No optimistic local add/remove, which would duplicate
  // queue rows (added locally on enqueue, then added again when the broadcast arrives).
  const applyQueue = useCallback((topicId: number, queue: QueuedMessageView[]): void => {
    if (currentTopicIdRef.current !== topicId) return
    setQueuedMessages(queue)
  }, [])

  useEffect(() => {
    const api = harnessApi.harness
    const offUpdated = api.onQueueUpdated(({ topicId, queue }) => applyQueue(topicId, queue))
    const offSteered = api.onQueueSteered(({ topicId, itemId, text }) => {
      // Steering is a pure injection: no conversation-flow bubble is produced. Here we only drop
      // that row from the queue mirror and show a transient "steered" notice proving it was
      // merged into the current turn
      if (currentTopicIdRef.current !== topicId) return
      setQueuedMessages((prev) => prev.filter((item) => item.id !== itemId))
      setSteeredNotice(text)
      if (steeredNoticeTimerRef.current != null) clearTimeout(steeredNoticeTimerRef.current)
      steeredNoticeTimerRef.current = setTimeout(() => setSteeredNotice(null), 2600)
    })
    return () => {
      offUpdated()
      offSteered()
      if (steeredNoticeTimerRef.current != null) clearTimeout(steeredNoticeTimerRef.current)
    }
  }, [applyQueue])

  /** Fetch the topic's queue after switching (broadcasts cover changes, not switches) */
  useEffect(() => {
    if (currentTopicId == null) {
      setQueuedMessages([])
      return
    }
    void harnessApi.harness
      .listQueuedMessages(currentTopicId)
      .then((queue) => applyQueue(currentTopicId, queue))
      .catch(console.error)
  }, [currentTopicId, applyQueue])

  /** Sync isLoadingMapRef into the loadingTopicIds state */
  const syncLoadingTopics = useCallback((): void => {
    setLoadingTopicIds(new Set(isLoadingMapRef.current.keys()))
  }, [])

  // Welcome typewriter: see components/WelcomeIntro.tsx (high-frequency / infinite animations are
  // not placed here, otherwise the whole chat view would re-render ~25 times per second)

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) ?? null,
    [providers, selectedProviderId]
  )
  const modelSupportsTools = supportsCapability(
    selectedProvider?.metadata,
    'supports_function_calling'
  )
  const modelSupportsVision = supportsCapability(selectedProvider?.metadata, 'supports_image_input')

  useEffect(() => {
    harnessApi.harness.getTools().then(setAvailableTools).catch(console.error)
  }, [])

  useEffect(() => {
    const loadProviders = async (): Promise<void> => {
      try {
        const list = await window.api.providers.getEnabled()
        const chatModels = list.filter((p) => !isEmbeddingProvider(p))
        setProviders(chatModels)

        // Default model of a new conversation: the provider marked default, else the first one.
        // The open conversation's own model is applied by the resolution effect below once the
        // list is known (a session may have a saved model that is not the default).
        const defaultProvider = await window.api.providers.getDefault()
        const defaultChat =
          defaultProvider && !isEmbeddingProvider(defaultProvider) ? defaultProvider : null
        setDefaultProviderId(defaultChat?.id ?? chatModels[0]?.id ?? null)
      } catch (err) {
        console.error('Failed to load providers:', err)
      }
    }
    loadProviders().then()
    const unsubscribe = window.api.providers.onChanged(() => {
      loadProviders().then()
    })
    return unsubscribe
  }, [])

  /**
   * Apply the open conversation's model to the picker.
   *
   * The session stores a portable `provider:model` spec while the picker works on the local
   * provider row id, so the spec is re-resolved whenever the session, the saved value or the
   * provider list changes. A spec whose provider was deleted or disabled falls back to the default
   * model for this run; the stored value is kept, so the session recovers if the provider returns.
   */
  useEffect(() => {
    setSelectedProviderId((current) => {
      const currentProvider = providers.find((item) => item.id === current) ?? null
      // Keep an explicit choice that still matches the session's spec: two provider rows may share
      // the same protocol + model (e.g. two accounts), and re-resolving would silently switch to
      // the first one.
      if (currentProvider && modelSpecOf(currentProvider) === sessionModel) return current
      return resolveModelSpecProviderId(providers, sessionModel) ?? defaultProviderId
    })
  }, [providers, sessionModel, defaultProviderId])

  /**
   * Select the model for this conversation.
   *
   * A blank session keeps the choice as a draft (it is persisted with the topic INSERT on the
   * first message); an existing session writes `harness_topic.model` immediately, so switching
   * away and back restores it. The write goes through a model-only channel that does not refresh
   * the session's activity time.
   */
  const handleSelectProvider = useCallback(
    (providerId: number): void => {
      const provider = providersRef.current.find((item) => item.id === providerId) ?? null
      const spec = modelSpecOf(provider)
      const previous = sessionModelRef.current
      setSelectedProviderId(providerId)
      selectedProviderIdRef.current = providerId
      setSessionModel(spec)
      sessionModelRef.current = spec
      const topicId = currentTopicIdRef.current
      if (topicId == null || !spec || previous === spec) return
      // Keep the in-memory row in sync: the sidebar hands this row back on reselect, so without
      // this an immediate switch away and back would restore the previous model.
      setTopics((prev) => prev.map((t) => (t.id === topicId ? { ...t, model: spec } : t)))
      void harnessApi.harness
        .setTopicModel(topicId, spec)
        .catch(() =>
          viewMessage('harness-model', 'error', t('harness.input.pickerSaveFailed'), 3)
        )
    },
    [t, viewMessage]
  )

  const refreshTopics = useCallback(async (): Promise<void> => {
    const seq = ++topicsRefreshSeqRef.current
    try {
      setTopicsRefreshing(true)
      setTopicsLoading(true)
      setTopicsPage(0)
      const workspaceId = await getActiveWorkspaceId()
      const result = await harnessApi.harness.getAllTopicsPaginated(
        workspaceId,
        0,
        TOPICS_PAGE_SIZE
      )
      // A newer refresh was started meanwhile: this result is stale and must not overwrite it
      // (otherwise `topicsWorkspaceId` would be written back to the old workspace and the sidebar
      // would never receive the active workspace's list)
      if (seq !== topicsRefreshSeqRef.current) return
      setTopics(result.items)
      // Tag which workspace these topics belong to: when switching workspaces, the old list must not be attached under the new workspace row
      setTopicsWorkspaceId(workspaceId)
      setTopicsHasMore(result.hasMore)
      setTopicsTotal(result.total)
    } catch (err) {
      console.error('Failed to load topics:', err)
    } finally {
      setTopicsLoading(false)
      setTopicsRefreshing(false)
    }
  }, [getActiveWorkspaceId])

  const handleLoadMoreTopics = useCallback(async (): Promise<void> => {
    if (topicsLoading || !topicsHasMore) return
    try {
      setTopicsLoading(true)
      const nextPage = topicsPage + 1
      const workspaceId = await getActiveWorkspaceId()
      const result = await harnessApi.harness.getAllTopicsPaginated(
        workspaceId,
        nextPage,
        TOPICS_PAGE_SIZE
      )
      setTopicsPage(nextPage)
      setTopics((prev) => [...prev, ...result.items])
      setTopicsWorkspaceId(workspaceId)
      setTopicsHasMore(result.hasMore)
      setTopicsTotal(result.total)
    } catch (err) {
      console.error('Failed to load more topics:', err)
    } finally {
      setTopicsLoading(false)
    }
  }, [topicsPage, topicsHasMore, topicsLoading, getActiveWorkspaceId])

  useEffect(() => {
    refreshTopics().then()
  }, [])

  /**
   * Workspace switch (including plugin rows / "modify in chat" / "chat" mode) → refetch the
   * session list.
   *
   * The subscription must live in the Provider (always mounted with the app), not in the chat
   * page: almost all workspace-switch entry points are in `/plugins` (plugin store / plugin
   * detail) or the persistent sidebar, where the user is not on `/harness`. This subscription
   * used to live in `pages/Harness.tsx`, so leaving the chat page meant nobody handled the event
   * ⇒ `topics` stayed stuck on the previous workspace, and the "expanded active workspace" in the
   * sidebar never received its own session list, remaining on the skeleton (this is what the user
   * reported on 2026-11-22: the 5 grey rows under the plugin row never moved).
   *
   * `refreshTopics` reads the active workspace from the **settings** itself, so it does not
   * depend on the event detail; concurrency / out-of-order responses are handled by
   * `topicsRefreshSeqRef`.
   */
  useEffect(() => {
    const onWorkspaceChanged = (): void => {
      refreshTopics().then()
    }
    window.addEventListener('workspace-changed', onWorkspaceChanged)
    return () => window.removeEventListener('workspace-changed', onWorkspaceChanged)
  }, [refreshTopics])

  /**
   * The main process creates conversations on its own for scheduled "new conversation per run"
   * tasks. Without this push the sidebar had no reason to re-read its list, so the conversation
   * stayed invisible for the entire run and appeared only when the turn's `done` event triggered a
   * refresh — exactly the "no new conversation, then suddenly one appears at the end" report
   * (production 2026-11-29 02:39). Refresh immediately; the user can then open it and watch the
   * stream live.
   */
  useEffect(() => {
    return harnessApi.harness.onTopicCreated(() => {
      refreshTopics().then()
    })
  }, [refreshTopics])

  // Clean up all stream listeners on unmount
  useEffect(() => {
    const chunkCleanups = chunkCleanupsRef.current
    const doneCleanups = doneCleanupsRef.current
    const errorCleanups = errorCleanupsRef.current
    return () => {
      for (const cleanup of chunkCleanups.values()) cleanup()
      for (const cleanup of doneCleanups.values()) cleanup()
      for (const cleanup of errorCleanups.values()) cleanup()
    }
  }, [])

  // ── Session cache management ──

  /** Save the current chat window state to the cache (stable identity: reads live state from refs) */
  const saveSessionToCache = useCallback((): void => {
    const topicId = currentTopicIdRef.current
    if (topicId == null) return
    sessionsRef.current.set(topicId, {
      messages: [...messagesSnapshotRef.current],
      inputValue: inputValueRef.current,
      attachments: [...attachmentsRef.current],
      sessionId: currentSessionIdRef.current,
      partial: false
    })
  }, [])

  /** Restore a session from the cache into the current chat window */
  const restoreSessionFromCache = useCallback((topicId: number): boolean => {
    const cached = sessionsRef.current.get(topicId)
    if (!cached) return false
    // A partial cache only holds a live background turn's tail: fall through to the database load,
    // which merges this tail with the earlier history (see the merge in handleSelectTopic).
    if (cached.partial) return false
    setMessages(cached.messages)
    setInputValue(cached.inputValue)
    setAttachments(cached.attachments)
    currentSessionIdRef.current = cached.sessionId
    return true
  }, [])

  // ── Start stream listeners (independent per topic) ──

  /**
   * @param expectedTurnId turn id for this listener (sent by the main process). When provided,
   *   only its events are handled; when omitted (locally initiated turns do not know the id at
   *   registration time), the listener locks onto the turn of the **first arriving chunk** and
   *   drops chunks / done / error from other turns — two overlapping turns on one topic would
   *   scramble the output.
   */
  const startStreamListener = useCallback(
    (topicId: number, aiMessageId: string, expectedTurnId?: number): void => {
      // Clean up old listeners
      chunkCleanupsRef.current.get(topicId)?.()
      doneCleanupsRef.current.get(topicId)?.()
      errorCleanupsRef.current.get(topicId)?.()

      /** Turn guard: drop chunks / done / error that do not belong to this turn (see utils/harness/turn-guard) */
      const matchesTurn = createTurnGuard(expectedTurnId)

      // Frontend temporary id for this turn's assistant message: the whole stream goes into this one bubble
      assistantIdByTopicRef.current.set(topicId, aiMessageId)

      // ── Streaming chunk batching (renderer OOM fix) ──────────────────
      // Previously every arriving chunk IPC triggered an immediate full re-render of the whole
      // message: ReactMarkdown parsing + syntax highlighting + KaTeX over the entire text, which
      // is O(L²) for a very long reply, saturating the main thread, starving GC and backing up
      // IPC events until the renderer was OOM-killed. Batching queues high-frequency chunks and
      // coalesces them into "one session update + one React commit" per interval — commits drop
      // from one per chunk to ~30/s or less, while content is still appended chunk by chunk in
      // arrival order (consistent with the existing incremental/dedup contract: nothing lost,
      // semantics unchanged).
      let pendingChunks: StreamChunk[] = []
      let flushTimer: ReturnType<typeof setTimeout> | null = null
      let flushScheduledAt = 0
      let flushIntervalMs = CHUNK_FLUSH_BASE_INTERVAL_MS

      /** Drain the backlog: apply chunks one by one in order, with a single session-cache write + one React commit */
      const applyPendingChunks = (): void => {
        // Always cancel the scheduled tick first: a visibility flush / done drain can run before
        // the timer fires, and leaving the old handle alive would lose track of it (the next
        // scheduleFlush then creates a second timer).
        if (flushTimer != null) {
          clearTimeout(flushTimer)
          flushTimer = null
        }
        if (pendingChunks.length === 0) return
        /**
         * The cache can disappear **mid-turn** (topic switch, a queued-send rollback, another
         * turn's completion). This used to `return` and silently discard the entire remaining
         * stream: the bubble stayed at "generating…" forever while the main process kept
         * producing content (production 2026-11-28, topic 6 / dialogue 98: 155 blocks persisted,
         * nothing rendered). Rebuild the cache from the live list instead of dropping the batch.
         */
        let session = sessionsRef.current.get(topicId)
        if (!session) {
          const topicOnScreen = currentTopicIdRef.current === topicId
          const base = topicOnScreen ? messagesSnapshotRef.current : []
          console.warn(
            `[Stream] Session cache missing for topic ${topicId}; rebuilding from ${base.length} visible message(s)`
          )
          session = {
            messages: [...base],
            inputValue: '',
            attachments: [],
            sessionId: aiMessageId,
            // Background topic: this is only the live tail, not the conversation history.
            partial: !topicOnScreen
          }
          sessionsRef.current.set(topicId, session)
        }
        // First coalesce same-kind "cumulative" deltas: applying per chunk copies the whole text
        // at every step (O(L²)); after coalescing each batch copies it once (O(F×L)). Deltas
        // already in incremental form are kept as-is, so semantics do not change.
        const coalesced = coalesceChunks(pendingChunks)
        pendingChunks = []
        const startedAt = performance.now()
        // Steering receipts (steered) are filtered out: they do not change the conversation flow
        // (see isSteerChunk), and the assistant message keeps accumulating in the same bubble —
        // a question/answer turn always has exactly one assistant message
        const dataChunks = coalesced.filter((chunk) => !isSteerChunk(chunk))
        const targetId = assistantIdByTopicRef.current.get(topicId) ?? aiMessageId
        // `applyChunkToMessages` only maps over existing messages: a missing target id is a silent
        // no-op, which is indistinguishable from "the model produced nothing". Guarantee the bubble
        // exists before applying, so a batch always lands somewhere visible.
        let updatedMessages = ensureStreamTarget(session.messages, targetId)
        if (updatedMessages !== session.messages) {
          console.warn(
            `[Stream] Streaming target ${targetId} missing from topic ${topicId}'s list; mounting it`
          )
        }
        for (const chunk of dataChunks) {
          updatedMessages = applyChunkToMessages(
            updatedMessages,
            targetId,
            chunk,
            activeCauseIdsFor(topicId)
          )
        }
        sessionsRef.current.set(topicId, { ...session, messages: updatedMessages })
        // Update React state directly from the session cache result
        // (avoids duplicate blocks when StrictMode double-invokes the setMessages(prev => ...)
        // updater)
        if (currentTopicIdRef.current === topicId) {
          setMessages(updatedMessages)
        }
        // Adaptive interval: the longer the text, the more expensive each full render, so the
        // interval grows linearly with length; the time taken by this batch (tool/agent-heavy
        // batches) also widens it, giving the main thread and GC room to breathe
        const aiMsg = updatedMessages.find((m) => m.id === targetId)
        const textLen = Math.max(aiMsg?.content?.length ?? 0, aiMsg?.reasoning_content?.length ?? 0)
        const took = performance.now() - startedAt
        flushIntervalMs = Math.min(
          CHUNK_FLUSH_MAX_INTERVAL_MS,
          Math.max(
            CHUNK_FLUSH_BASE_INTERVAL_MS,
            CHUNK_FLUSH_BASE_INTERVAL_MS + textLen * CHUNK_FLUSH_INTERVAL_PER_CHAR_MS,
            took * 2
          )
        )
        // Chunks that arrived while draining are already re-queued, so reschedule immediately
        scheduleFlush()
      }

      /** Schedule a drain timer if none is pending */
      const scheduleFlush = (): void => {
        if (flushTimer != null || pendingChunks.length === 0) return
        flushScheduledAt = performance.now()
        flushTimer = setTimeout(applyPendingChunks, flushIntervalMs)
      }

      const chunkCleanup = harnessApi.harness.onStreamChunk((chunk: StreamChunk) => {
        // topicId guard: only handle chunks for this topic (the Set-based dispatch delivers every chunk to every handler)
        if (chunk.__topicId !== topicId) return
        // Turn guard: drop chunks outside this turn (late events from the previous turn / concurrent other turns)
        if (!matchesTurn(chunk.__turnId)) return
        // No "session cache present?" check here: the cache is rebuilt from the live list inside
        // applyPendingChunks, so a cache that was dropped mid-turn cannot swallow the stream.
        pendingChunks.push(chunk)
        /**
         * Timer-independent progress.
         *
         * Batching normally rides on a `setTimeout`, but a backgrounded page throttles timers (1/s,
         * and 1/min after five minutes of intensive throttling) — and a locked/suspended session can
         * stall them entirely. If the pending tick is far overdue, the platform is not going to run
         * it on time: commit synchronously instead. While visible this never triggers (the timer
         * fires well before the 4× threshold), so the batching/OOM behaviour is unchanged; when
         * backgrounded it bounds the DOM's lag to a few hundred ms instead of the whole turn.
         */
        if (
          flushTimer != null &&
          performance.now() - flushScheduledAt > flushIntervalMs * 4
        ) {
          applyPendingChunks()
          return
        }
        scheduleFlush()
      })
      /**
       * Safety net for a backgrounded window: even with `backgroundThrottling: false` (main window)
       * a platform can suspend timer callbacks (system suspend, session lock). The moment the page
       * becomes visible again, drain whatever arrived in the meantime BEFORE the next paint, so the
       * user never returns to a stale "generating…" card that only catches up seconds later.
       */
      const onVisibility = (): void => {
        if (!document.hidden) applyPendingChunks()
      }
      document.addEventListener('visibilitychange', onVisibility)

      // Drain the backlog before unregistering (done/error/topic deletion paths) so the last piece of content is not lost
      chunkCleanupsRef.current.set(topicId, () => {
        applyPendingChunks()
        document.removeEventListener('visibilitychange', onVisibility)
        chunkCleanup()
      })

      /**
       * Fill an empty settled card with the content the main process already persisted.
       *
       * The renderer has no stream replay: once a turn's events are missed there is no way to get
       * them back except the database. Reading the row back is what makes "the page says generating
       * forever, but the answer exists" self-correcting instead of requiring a topic switch.
       */
      const reloadSettledTurn = async (
        turnTopicId: number,
        targetId: string,
        dialogueId: number
      ): Promise<void> => {
        try {
          const page = await harnessApi.harness.getDialoguesByTopicPaginated(turnTopicId, 0, 40)
          const row = page.items.find((item) => item.id === dialogueId)
          if (!row) return
          console.warn(
            `[Stream] Recovered settled dialogue ${row.id} for topic ${turnTopicId} from the database (live stream was lost)`
          )
          // A background topic must not write into the visible conversation: fill its cache, which
          // is what the user sees when switching back.
          if (currentTopicIdRef.current !== turnTopicId) {
            const session = sessionsRef.current.get(turnTopicId)
            if (session) {
              sessionsRef.current.set(turnTopicId, {
                ...session,
                messages: applySettledDialogue(
                  session.messages,
                  targetId,
                  row,
                  closeInProgressToolBlocks
                )
              })
            }
            return
          }
          setMessages((prev) => applySettledDialogue(prev, targetId, row, closeInProgressToolBlocks))
        } catch (error) {
          console.warn('[Stream] Failed to recover the settled turn from the database:', error)
        }
      }

      const doneCleanup = harnessApi.harness.onStreamDone(
        ({
          topicId: doneTopicId,
          turnId: doneTurnId,
          assistantDialogueId,
          userDialogueId,
          segments,
          turnFinal
        }) => {
          // Guard: only handle completion events for this topic (Set dispatch may deliver other topics' events to old handlers)
          if (doneTopicId !== topicId) return
          // Turn guard: another turn's finish event must not close this turn (otherwise a running turn would be cut short)
          if (!matchesTurn(doneTurnId)) return

          // Drain the backlog first: the done event may arrive in the same tick as the last
          // chunk batch, and without draining, the trailing text would be lost (the session
          // cache is cleared right after)
          applyPendingChunks()

          /**
           * Self-heal: when this turn's bubble is still empty, the renderer lost the stream (see
           * the 2026-11-28 production incident: 155 blocks and 1107 characters were persisted as
           * dialogue 98 while the screen kept showing "generating…" and never even received the
           * done event). The content is never lost — it is already in the database — so the card is
           * filled from the persisted row instead of leaving an empty answer on screen.
           *
           * Captured **before** the cache is cleared below, and applied after the settle commit.
           */
          const liveTargetId = assistantIdByTopicRef.current.get(doneTopicId) ?? aiMessageId
          const liveTarget = sessionsRef.current
            .get(doneTopicId)
            ?.messages.find((msg) => msg.id === liveTargetId)
          // Only recover when the main process named **this turn's** row: using "the newest
          // assistant row" instead could fill the card with a previous turn's answer.
          const needsRecovery =
            assistantDialogueId != null && isEmptyAssistantCard(liveTarget)

          // Clear the loading state for this topic
          isLoadingMapRef.current.delete(doneTopicId)
          syncLoadingTopics()

          const isCurrentTopic = currentTopicIdRef.current === doneTopicId

          // Clean up agent tracking
          activeSubAgentCauseIdsRef.current.delete(doneTopicId)
          // This turn's segment pointer is done: clear it so the next turn cannot reuse the stale temporary id
          assistantIdByTopicRef.current.delete(doneTopicId)

          // Clean up the stream listeners (doneCleanup itself is cleared by startStreamListener L575-576 when the same topic starts again)
          chunkCleanupsRef.current.get(doneTopicId)?.()
          chunkCleanupsRef.current.delete(doneTopicId)
          doneCleanupsRef.current.delete(doneTopicId)
          errorCleanupsRef.current.get(doneTopicId)?.()
          errorCleanupsRef.current.delete(doneTopicId)

          // Refresh the topic list
          refreshTopics().then()

          /**
           * Settle this turn's bubbles.
           *
           * The pair is located by the **streaming target id**, never by the `loading` flag:
           * pressing stop and a stream error both clear `loading` before `done` arrives. The old
           * "last loading message" lookup then found nothing, so the question and the answer kept
           * their temporary ids; deleting the exchange had no row id to delete and silently
           * changed only the screen (the rows came back on the next load, and only an app restart —
           * which reloads them with real ids — made delete work again).
           */
          const settleMessages = (prev: Message[]): Message[] => {
            const settled = prev.map((msg) => {
              if (!msg.loading && msg.id !== liveTargetId) return msg
              // As a fallback on finish, remove the "retrying" transitional block (the success
              // path already removed it on the first data chunk; this covers aborts / exhausted
              // retries where no data arrived) — **filter before computing answer bounds**,
              // otherwise renderer-only transitional blocks offset the "last N blocks" count.
              // Then close cards whose `completed` event was lost: the turn is over, so no
              // tool can still be running (2026-11-30: plugin_publish stayed on the in-progress label).
              const settledBlocks = closeInProgressToolBlocks(
                msg.blocks.filter((b) => b.type !== 'retrying')
              )
              // The error block is renderer-only state (the main process appends it while
              // persisting): exclude it from the answer-boundary count so a failure notice does
              // not get treated as part of the final answer.
              const answerBlocks = settledBlocks.filter((b) => b.type !== 'error')
              return {
                ...msg,
                loading: false,
                /**
                 * Final state of this turn: the main process gives the authoritative verdict in
                 * the done event (TurnFinal).
                 *
                 * `answerBlocks` is the number of blocks in the final answer (0 = no answer this
                 * turn). It is a **count** rather than an index because the two sides can have
                 * different block counts (the renderer merges adjacent reasoning and has
                 * transitional blocks); when the count does not match the local array,
                 * answerTailIndices returns undefined and we fall back to the old behaviour —
                 * never truncating incorrectly. Missing turnFinal (older main process) also
                 * changes nothing.
                 */
                answer:
                  turnFinal?.answerBlocks === undefined
                    ? msg.answer
                    : (answerTailIndices(answerBlocks, turnFinal.answerBlocks) ?? undefined),
                blocks: settledBlocks
              }
            })
            // Attach the database row ids of both bubbles (answer + its question) — the pair
            // "delete this exchange" removes, and what usage / branch lookups key on.
            return attachTurnDialogueIds(settled, liveTargetId, {
              userDialogueId,
              assistantDialogueId,
              segments
            })
          }

          const cachedBeforeDone = sessionsRef.current.get(doneTopicId)
          if (isCurrentTopic) {
            setIsLoading(false)
            setMessages(settleMessages)
            // The screen now owns the settled list; switching back later re-reads the database.
            sessionsRef.current.delete(doneTopicId)
          } else if (cachedBeforeDone) {
            if (cachedBeforeDone.partial) {
              // This cache only ever held the live tail of a background turn; the settled rows are
              // now in the database, so drop it and let opening the topic load the full history.
              sessionsRef.current.delete(doneTopicId)
            } else {
              /**
               * Keep a background conversation's cache **settled**. The next automatic goal round
               * mounts onto this cache; deleting it here made that round rebuild from an empty base
               * (the topic was not on screen), so switching back showed only the newest round and
               * the earlier history looked lost after several rounds.
               */
              sessionsRef.current.set(doneTopicId, {
                ...cachedBeforeDone,
                messages: settleMessages(cachedBeforeDone.messages),
                sessionId: null
              })
            }
          }

          if (needsRecovery && assistantDialogueId != null) {
            void reloadSettledTurn(doneTopicId, liveTargetId, assistantDialogueId)
          }
        }
      )
      doneCleanupsRef.current.set(topicId, doneCleanup)

      // Register the stream error listener: startup errors such as a missing or disabled model
      const errorCleanup = harnessApi.harness.onStreamError(
        ({ error: errMsg, topicId: errorTopicId, turnId: errorTurnId }) => {
          // Guard: only handle errors for this topic
          if (errorTopicId !== topicId) return
          // Turn guard: another turn's error must not overwrite this turn's content
          if (!matchesTurn(errorTurnId)) return

          // Drain the backlog first, then replace it with the error message, avoiding a race with the last batch of text
          applyPendingChunks()

          console.error(`[Stream] Error for topic ${topicId}: ${errMsg}`)

          // Append an error block instead of replacing the content: everything already streamed
          // (text, reasoning, completed tool cards) is real work and stays visible. Replacing the
          // bubble with the provider's error text was what made a long turn look like it had been
          // wiped.
          const activeId = assistantIdByTopicRef.current.get(topicId) ?? aiMessageId
          const appendErrorBlock = (msg: Message): Message =>
            msg.id === activeId
              ? {
                  ...msg,
                  loading: false,
                  blocks: msg.blocks.some(
                    (block) => block.type === 'error' && block.error === errMsg
                  )
                    ? msg.blocks
                    : [...msg.blocks, { type: 'error', error: errMsg }]
                }
              : msg
          const session = sessionsRef.current.get(topicId)
          if (session) {
            sessionsRef.current.set(topicId, {
              ...session,
              messages: session.messages.map(appendErrorBlock)
            })
          }

          // If this topic is currently displayed, update React state in sync
          if (currentTopicIdRef.current === topicId) {
            setMessages((prev) => prev.map(appendErrorBlock))
          }
        }
      )
      errorCleanupsRef.current.set(topicId, errorCleanup)
    },
    [activeCauseIdsFor, syncLoadingTopics]
  )

  /**
   * Settle a turn the renderer believes is still running but the main process has already finished.
   *
   * This is the second half of the 2026-11-28 incident: the stream can lose **every** event,
   * including `done`, and `isLoading` is only ever cleared by a stream event — so the screen kept
   * showing "generating…" with the stop button lit long after the turn had ended (and its answer
   * had been persisted). Nothing else in the renderer can prove the turn is over; the main
   * process's turn state is the only witness that survives a lost stream, so it is the trigger here.
   *
   * What it does: clear the loading flags, drop the stale listeners/cache of that turn, then fill
   * the empty card from the persisted row — or remove the empty card when the turn persisted
   * nothing (a blank answer is not a state the user can act on).
   */
  const settleLostTurn = useCallback(
    (topicId: number): void => {
      const targetId = assistantIdByTopicRef.current.get(topicId) ?? null
      const session = sessionsRef.current.get(topicId)
      const target =
        targetId != null && session ? session.messages.find((msg) => msg.id === targetId) : undefined
      // When the turn started: used to decide whether a persisted row can be this turn's answer
      const startedAt = target?.timestamp ?? Date.now()

      console.warn(
        `[Stream] Turn for topic ${topicId} is no longer running but the UI still shows "generating"; settling it`
      )

      // Drop the lost turn's listeners first: their cleanup drains queued chunks (the tail of the
      // answer may still be worth showing) and unregisters them so a later turn is not fed by them.
      chunkCleanupsRef.current.get(topicId)?.()
      chunkCleanupsRef.current.delete(topicId)
      doneCleanupsRef.current.get(topicId)?.()
      doneCleanupsRef.current.delete(topicId)
      errorCleanupsRef.current.get(topicId)?.()
      errorCleanupsRef.current.delete(topicId)

      isLoadingMapRef.current.delete(topicId)
      syncLoadingTopics()
      if (currentTopicIdRef.current === topicId) setIsLoading(false)

      assistantIdByTopicRef.current.delete(topicId)
      activeSubAgentCauseIdsRef.current.delete(topicId)
      sessionsRef.current.delete(topicId)

      if (currentTopicIdRef.current === topicId) {
        // No tool can still be running once the turn is gone: a lost completion event left the
        // card spinning (on the in-progress label) otherwise (see closeInProgressToolBlocks).
        setMessages((prev) =>
          prev.map((msg) =>
            msg.loading
              ? { ...msg, loading: false, blocks: closeInProgressToolBlocks(msg.blocks) }
              : msg
          )
        )
      }
      refreshTopics().then()

      if (targetId == null) return
      void (async () => {
        try {
          const page = await harnessApi.harness.getDialoguesByTopicPaginated(topicId, 0, 40)
          if (currentTopicIdRef.current !== topicId) return
          const row = pickPersistedTurn(page.items, startedAt)
          if (row) {
            console.warn(
              `[Stream] Recovered settled dialogue ${row.id} for topic ${topicId} from the database (turn ended without a done event)`
            )
            setMessages((prev) => applySettledDialogue(prev, targetId, row, closeInProgressToolBlocks))
            return
          }
          // Nothing was persisted for this turn: an empty answer card would just spin forever
          setMessages((prev) => prev.filter((msg) => !(msg.id === targetId && isEmptyAssistantCard(msg))))
        } catch (error) {
          console.warn('[Stream] Failed to settle the lost turn from the database:', error)
        }
      })()
    },
    [refreshTopics, syncLoadingTopics]
  )

  /**
   * Reconciliation watchdog: while any topic claims to be generating, ask the main process (the
   * only surviving witness) whether a turn is really running there. A turn that ended without a
   * `done` reaching this window is settled — see {@link settleLostTurn}.
   *
   * A single interval covers every topic; it costs nothing while nothing is loading, and it is
   * deliberately conservative (several consecutive "not running" answers plus a minimum loading
   * age) so the few-millisecond gap between a goal round and its continuation cannot cut a turn.
   *
   * The callback goes through a ref and the effect has no dependencies: recreating the interval on
   * every render would reset the "how long has this been loading" bookkeeping and the watchdog
   * could then never accumulate enough age to act.
   */
  const settleLostTurnRef = useRef(settleLostTurn)
  settleLostTurnRef.current = settleLostTurn

  useEffect(() => {
    const strikes = new Map<number, number>()
    const loadingSince = new Map<number, number>()
    let busy = false

    const timer = setInterval(() => {
      // Forget bookkeeping for topics that stopped loading (done / error / user stop arrived)
      for (const id of [...loadingSince.keys()]) {
        if (!isLoadingMapRef.current.has(id)) {
          loadingSince.delete(id)
          strikes.delete(id)
        }
      }
      if (isLoadingMapRef.current.size === 0 || busy) return

      busy = true
      const topicIds = [...isLoadingMapRef.current.keys()]
      void (async () => {
        try {
          for (const topicId of topicIds) {
            if (!loadingSince.has(topicId)) loadingSince.set(topicId, Date.now())
            const state = await harnessApi.harness.getTurnState(topicId).catch(() => null)
            // No answer is not evidence of a dead turn: keep waiting
            if (!state) continue
            // Last proof of life for this turn: a live stream keeps bumping `lastChunkAt`, so data
            // still arriving always wins over a stale "not running" reading. The bubble is looked
            // up in the cache first and in the live list second — a lost stream may have dropped
            // the cache, and then only the on-screen list can still answer "when did we last hear
            // from this turn".
            const targetId = assistantIdByTopicRef.current.get(topicId)
            const list =
              sessionsRef.current.get(topicId)?.messages ??
              (currentTopicIdRef.current === topicId ? messagesSnapshotRef.current : [])
            const target =
              targetId != null ? list.find((msg) => msg.id === targetId) : undefined
            const lastActivity = target ? (target.lastChunkAt ?? target.timestamp) : null
            const decision = nextTurnReconcile({
              active: state.active,
              loadingForMs: Date.now() - (loadingSince.get(topicId) ?? Date.now()),
              inactiveStrikes: strikes.get(topicId) ?? 0,
              msSinceLastChunk: lastActivity == null ? undefined : Date.now() - lastActivity
            })
            strikes.set(topicId, decision.strikes)
            if (!decision.settle) continue
            strikes.delete(topicId)
            loadingSince.delete(topicId)
            settleLostTurnRef.current(topicId)
          }
        } finally {
          busy = false
        }
      })()
    }, TURN_RECONCILE_POLL_MS)

    return () => clearInterval(timer)
  }, [])

  // ── Listeners for turns initiated by the main process (always mounted; not cleared by a normal turn's done) ──
  //
  // Neither kind of turn involves the user clicking "send", so the renderer has no local placeholder:
  // - goalRound: automatic continuation round for a goal;
  // - queueTurn: a queued message automatically sent when the previous turn ends.
  // The main process sends a marker chunk at the start of the stream; on that basis we mount the
  // user message + assistant placeholder and register this turn's stream listener — without this
  // step the messages run while the UI shows nothing (the direct cause of the old "queued message
  // not sent" bug).
  useEffect(() => {
    /**
     * Mount a main-process-initiated turn: user message + assistant placeholder + loading state +
     * stream listener. Shared by both markers (they differ only in the user message's display
     * blocks and the temporary id prefix).
     */
    const mountExternalTurn = (
      topicId: number,
      userMessage: Message,
      assistantId: string,
      turnId?: number
    ): void => {
      const initialAiMessage: Message = {
        id: assistantId,
        role: 'assistant',
        content: '',
        blocks: [],
        timestamp: Date.now(),
        toolCalls: [],
        loading: true
      }

      // Mark the loading state (stop button enabled, sidebar spinner)
      // This turn has really started: clear any green / yellow dot left over from the previous turn
      beginTopicTurn(topicId)
      isLoadingMapRef.current.set(topicId, true)
      syncLoadingTopics()
      if (currentTopicIdRef.current === topicId) {
        setIsLoading(true)
        setMessages((prev) => [...prev, userMessage, initialAiMessage])
      }

      // Update the session cache and start this turn's listener (later chunks are handled by it)
      // The cache may have been cleared when the previous turn finished: when this topic is
      // currently displayed, fall back to the React list; otherwise the first chunk of this turn
      // would replace the whole visible message history
      const session = sessionsRef.current.get(topicId)
      const topicOnScreen = currentTopicIdRef.current === topicId
      const base = session?.messages ?? (topicOnScreen ? messagesSnapshotRef.current : [])
      sessionsRef.current.set(topicId, {
        messages: [...base, userMessage, initialAiMessage],
        inputValue: session?.inputValue ?? '',
        attachments: session?.attachments ?? [],
        sessionId: assistantId,
        // A background turn with no cache starts from an empty base: mark the result so opening
        // the topic loads the database history instead of restoring only this round.
        partial: session?.partial ?? !topicOnScreen
      })
      currentSessionIdRef.current = assistantId
      assistantIdByTopicRef.current.set(topicId, assistantId)
      startStreamListener(topicId, assistantId, turnId)
    }

    const cleanup = harnessApi.harness.onStreamChunk((chunk: StreamChunk) => {
      const topicId = chunk.__topicId ?? 0
      if (!topicId) return

      if (chunk.goalRound) {
        const { round, objective } = chunk.goalRound
        mountExternalTurn(
          topicId,
          {
            id: `goal-user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: 'user',
            content: objective,
            blocks: [{ type: 'goalRound', round, objective }],
            timestamp: Date.now()
          },
          `goal-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          chunk.__turnId
        )
        return
      }

      if (chunk.queueTurn) {
        const { text, attachments } = chunk.queueTurn
        // Queued turns have no dataURL (attachment contents live only in the main process queue):
        // listing file names here is enough — the bubble only explains what the message is, and
        // the real attachments are sent with the request
        mountExternalTurn(
          topicId,
          {
            id: `queue-user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: 'user',
            content: text,
            blocks: attachments.map((name) => ({ type: 'document' as const, fileName: name })),
            timestamp: Date.now()
          },
          `queue-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          chunk.__turnId
        )
        return
      }

      // Scheduled-task turn: the text is the message delivered by the main process (same as what
      // is persisted), so the live bubble matches the history after refresh
      if (chunk.scheduleTurn) {
        const { text } = chunk.scheduleTurn
        mountExternalTurn(
          topicId,
          {
            id: `schedule-user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: 'user',
            content: text,
            blocks: [],
            timestamp: Date.now()
          },
          `schedule-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          chunk.__turnId
        )
      }
    })
    return cleanup
  }, [startStreamListener, syncLoadingTopics, beginTopicTurn])

  // ── Handlers ──

  const handleNewHarness = useCallback((): void => {
    saveSessionToCache()
    setMessages([])
    setCurrentTopicId(null)
    currentTopicIdRef.current = null
    // A new session is never archived: clear the read-only flag so the input returns
    currentTopicArchivedRef.current = false
    setCurrentTopicArchived(false)
    messagesBelongToTopicRef.current = null
    setInputValue('')
    setAttachments([])
    // A quote belongs to the conversation it was selected from; the new session starts clean
    setPendingQuote(null)
    setIsLoading(false)
    // A new session resets to "off by default": the draft only served the previous session and is not inherited
    setPendingTeamMode(false)
    // Model and permission follow the same rule: a new conversation starts from the app defaults,
    // not from the previous conversation's choices (each session remembers its own). The model is
    // switched immediately so the welcome screen never shows the previous session's model; the
    // refs are synced too, so a send in the same tick already reads the new values.
    setSessionModel(null)
    sessionModelRef.current = null
    setSelectedProviderId(defaultProviderIdRef.current)
    selectedProviderIdRef.current = defaultProviderIdRef.current
    setPendingPermissionMode(null)
    pendingPermissionModeRef.current = null
    // Abandon in-bubble editing when switching / creating a session (that question does not belong to the new session)
    setEditingOrphanId(null)
    // A new session has no steering queue; reset the current segment pointer as well
    setQueuedMessages([])
    assistantIdByTopicRef.current.clear()
    // A plain "new session" has no independent memory scope (a plugin row's "+" / "chat" mode
    // sets one afterwards, see harness-focus-input): write null explicitly to clear the previous
    // pending value so it does not leak into this new session
    pendingMemoryScopeRef.current = null
    // Reset the memory-scope store too: an empty session uses the workspace scope (a plugin row's
    // "+" is dispatched synchronously right after and overwrites it immediately)
    setMemoryScope(null)
  }, [saveSessionToCache])

  /**
   * Pin the permission mode of a conversation that was just created.
   *
   * The blank-session selector is only a draft: it must not rewrite the global "new session
   * default" (doing so also changed the mode of older conversations that had no record of their
   * own). The draft is written onto the new topic here, so this conversation keeps its mode even
   * after the default changes later; with no draft the current default is snapshotted instead.
   */
  const pinNewTopicPermission = useCallback(async (topicId: number): Promise<void> => {
    let mode = pendingPermissionModeRef.current
    if (mode == null) {
      try {
        mode = (await harnessApi.harness.getPermission(null)).defaultMode
      } catch {
        return
      }
    }
    if (mode == null) return
    await harnessApi.harness
      .setPermission({ topicId, mode, scope: 'topic' })
      .catch(() => undefined)
  }, [])

  /**
   * In-flight promise for the on-demand topic creation below: two quick command clicks must share
   * one topic instead of creating two empty sessions.
   */
  const topicCreationPromiseRef = useRef<Promise<number> | null>(null)

  /**
   * Create the topic for the current blank session **before the first message**.
   *
   * New sessions are lazy: `currentTopicId` stays null until the first send, which is why
   * `/goal` / `/plan` used to answer "send a message first to create the conversation". The
   * commands need a topic row immediately (goal state and plan mode are topic-scoped), so they
   * call this helper instead: it runs the same creation side effects as the first-send path
   * (memory scope, tools/skills/MCP selection, team-mode draft, chat working directory) and
   * switches the UI to the new topic.
   *
   * Returns the topic id, or null when creation failed (the caller shows the error).
   */
  const handleEnsureTopic = useCallback(
    async (title: string, options?: { planMode?: boolean }): Promise<number | null> => {
      const existing = currentTopicIdRef.current
      if (existing != null) return existing
      if (topicCreationPromiseRef.current) {
        return await topicCreationPromiseRef.current.catch(() => null)
      }

      const task = (async (): Promise<number> => {
        const workspaceId = await getActiveWorkspaceId()
        // Same scope rules as startTurn: a pending plugin/chat scope wins, undefined falls back to
        // the workspace. The value is consumed by this topic and cleared below.
        const memoryScope =
          pendingMemoryScopeRef.current !== undefined
            ? pendingMemoryScopeRef.current
            : getMemoryScope()
        // Model chosen in the blank session (or the default): stored on the topic so this session
        // keeps it independently of later choices in other sessions.
        const modelSpec = modelSpecOf(
          providersRef.current.find((item) => item.id === selectedProviderIdRef.current)
        )
        const topicId = await harnessApi.harness.createTopic(
          workspaceId,
          // Keep sidebar rows single-line: a goal objective may contain line breaks.
          title.replace(/\s+/g, ' ').trim().slice(0, 50),
          modelSpec ?? undefined,
          undefined,
          memoryScope,
          pendingTeamMode
        )
        pendingMemoryScopeRef.current = undefined
        // The input's selection belongs to the blank session; persist it before switching so the
        // input does not re-read an empty selection from the new topic (same reason as startTurn).
        if (agentSelectionRef.current) {
          await harnessApi.harness
            .setTopicAgentSelection(topicId, agentSelectionRef.current)
            .catch(() => undefined)
        }
        // The blank session's permission choice becomes this topic's own mode (not the default)
        await pinNewTopicPermission(topicId)
        // Entering plan mode from a blank session: set it before the UI switches, so the tray's
        // first read already sees the active state instead of racing a stale false.
        if (options?.planMode) {
          await harnessApi.harness.setPlanMode({ topicId, active: true })
        }
        currentTopicIdRef.current = topicId
        setCurrentTopicId(topicId)
        messagesBelongToTopicRef.current = topicId
        setPendingTeamMode(false)
        setSessionModel(modelSpec)
        sessionModelRef.current = modelSpec
        setPendingPermissionMode(null)
        pendingPermissionModeRef.current = null
        if (isChatScope(memoryScope)) notifyChatTopicActivated(workspaceId)
        refreshTopics().then()
        return topicId
      })()

      topicCreationPromiseRef.current = task
      try {
        return await task
      } catch (err) {
        console.error('Failed to create the session for a command:', err)
        return null
      } finally {
        if (topicCreationPromiseRef.current === task) topicCreationPromiseRef.current = null
      }
    },
    [
      getActiveWorkspaceId,
      notifyChatTopicActivated,
      pendingTeamMode,
      pinNewTopicPermission,
      refreshTopics
    ]
  )

  /**
   * External request to "open a new session (optionally with an independent memory scope) and put
   * the focus in the input" (`harness-focus-input`).
   *
   * Use case 1: clicking + on a sidebar row in "plugin" mode opens a new session for that plugin.
   * The new session is blank (the first topic is persisted on the first send) and **deliberately
   * pre-fills no text** (per the user's requirement on 2026-09-28, do not display something like
   * "for plugin 'personal ledger' (id: personal-ledger)"); it only sends the caret into the input
   * and remembers **which plugin's memory** the session should use.
   *
   * Use case 2: the + in "chat" mode fires the same event with `scope: 'chat'` — memory uses that
   * mode's own scope.
   */
  useEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<{ pluginId?: string; scope?: string; focus?: boolean }>)
        .detail
      const pluginId = detail?.pluginId
      const scope = detail?.scope === 'chat' ? 'chat' : pluginId ? `plugin:${pluginId}` : null
      pendingMemoryScopeRef.current = scope
      // While there is no topic yet, the UI (sidebar memory block / Settings → Memory) must also show this scope
      setMemoryScope(scope)
      // The blank session entered automatically when switching modes only carries the scope and does not steal focus (the user is just browsing the plugin side)
      if (detail?.focus !== false) setFocusInputToken((n) => n + 1)
    }
    window.addEventListener('harness-focus-input', handler)
    return () => window.removeEventListener('harness-focus-input', handler)
  }, [])

  /**
   * Open a session.
   *
   * `options.focusDialogueId`: when session search hits "content", pass the target dialogue row
   * id. The target may fall outside the first 20 loaded rows, so keep paging backwards (up to 20
   * pages / 400 rows) until it is loaded into the list, then let the message area scroll to and
   * highlight it — otherwise a search hit cannot be located, breaking the flow at the last step.
   */
  const handleSelectTopic = useCallback(
    async (
      topic: HarnessTopicRow,
      options?: { focusDialogueId?: number }
    ): Promise<void> => {
      // Do not block switching while loading; free switching is allowed

      // The user opened this session = the just-completed green dot can go away (user requirement,
      // 2026-11-23: the green dot disappears when the user clicks the session; the yellow dot is
      // untouched, see acknowledgeTopic)
      acknowledgeTopic(topic.id)

      // Save the current topic state to the cache
      saveSessionToCache()

      // Abandon in-bubble editing when switching topics: that question belongs to the previous topic
      setEditingOrphanId(null)

      // The selected topic carries its own memory scope (stored on the topic row, honoured by the main process) → clear the pending value for "the next new topic"
      pendingMemoryScopeRef.current = undefined
      // Memory follows the current session: a plugin session shows that plugin's memory, a "chat"
      // mode session shows its own scope, otherwise fall back to the workspace
      // (this also holds after restarting the app — the scope is stored on the topic row and does
      // not rely on the renderer remembering it)
      setMemoryScope(topic.memory_scope ?? null)

      currentTopicIdRef.current = topic.id
      setCurrentTopicId(topic.id)
      // Restore this conversation's own model / permission draft. A topic without a stored model
      // (all conversations created before per-session models) follows the default until the user
      // picks one; the first send then pins that choice on the topic (see startTurn). The picker is
      // updated synchronously so the previous topic's model is not shown for a frame.
      const selectedModelSpec = topic.model?.trim() || null
      setSessionModel(selectedModelSpec)
      sessionModelRef.current = selectedModelSpec
      const selectedModelId =
        resolveModelSpecProviderId(providersRef.current, selectedModelSpec) ??
        defaultProviderIdRef.current
      setSelectedProviderId(selectedModelId)
      selectedProviderIdRef.current = selectedModelId
      setPendingPermissionMode(null)
      pendingPermissionModeRef.current = null
      // The team switch draft belongs to the previous blank session; an existing topic reads its
      // own team mode from the database instead.
      setPendingTeamMode(false)
      // Archived sessions are read-only: opening only browses history (input hidden, sending rejected)
      markTopicArchived(Boolean(topic.archived_at))

      // First try restoring from the cache (for sessions still in progress).
      // But when "a search hit must be located", skip the cache early-return: the cache may not
      // contain the target message, so reload via pagination uniformly and let the paging logic
      // below ensure the target row enters the list.
      const restored =
        options?.focusDialogueId == null ? restoreSessionFromCache(topic.id) : false
      if (restored) {
        // Restored from the cache; sync the loading state
        setIsLoading(isLoadingMapRef.current.get(topic.id) ?? false)
        messagesBelongToTopicRef.current = topic.id
        // Reset pagination state (fix: the early return used to skip this, leaving the previous
        // topic's messagesPage/messagesHasMore; "load more" then fetched the current topic with the
        // old page number, causing missing pages / overlap)
        currentSessionIdRef.current = null
        setMessagesPage(0)
        setMessagesHasMore(true)
        return
      }

      // Cache miss (or a partial background cache): load the first page from the database.
      // The loading state comes from the main-process turn map: this topic may be mid-turn, and a
      // hard `false` would hide its stop/pause control until the next chunk.
      currentSessionIdRef.current = null
      setIsLoading(isLoadingMapRef.current.get(topic.id) ?? false)
      setMessagesPage(0)
      setMessagesHasMore(true)

      const toMessage = (d: {
        id: number
        role: Message['role']
        content: string
        blocks: string | null
        created_at: string | null
      }): Message => ({
        id: String(d.id),
        role: d.role,
        content: d.content,
        // Persisted blocks may still hold a tool card left in preparing/executing by an aborted
        // turn: history always renders a finished turn, so close those cards on load.
        blocks: d.blocks
          ? closeInProgressToolBlocks(JSON.parse(d.blocks) as Message['blocks'])
          : [],
        // The created_at column is nullable (DEFAULT NOW()); fall back to the current time when missing
        timestamp: d.created_at ? new Date(d.created_at).getTime() : Date.now(),
        loading: false
      })

      try {
        const result = await harnessApi.harness.getDialoguesByTopicPaginated(
          topic.id,
          0,
          MESSAGES_PAGE_SIZE
        )
        let loadedMessages = result.items.map(toMessage)
        let loadedPage = 0
        let hasMore = result.hasMore
        const focusId = options?.focusDialogueId
        if (focusId != null && !loadedMessages.some((m) => Number(m.id) === focusId)) {
          // Target not on the first screen: page backwards (page 0 is the newest page, page+1 is older) until found
          for (let guard = 0; guard < 20 && hasMore; guard += 1) {
            const older = await harnessApi.harness.getDialoguesByTopicPaginated(
              topic.id,
              loadedPage + 1,
              MESSAGES_PAGE_SIZE
            )
            loadedMessages = [...older.items.map(toMessage), ...loadedMessages]
            loadedPage += 1
            hasMore = older.hasMore
            if (loadedMessages.some((m) => Number(m.id) === focusId)) break
            if (older.items.length === 0) break
          }
        }
        /**
         * A send can start while this page load is still in flight (open a session and type
         * quickly). `startTurn` has then already appended the optimistic pair — the user's message
         * and its streaming bubble — to the live state **and** to the session cache, so replacing
         * the list here erased what the user just sent; the following chunk write then replaced it
         * back with the cache, and the history that was just loaded went missing (production
         * 2026-11-28: the screen showed a single user message and an empty assistant card).
         *
         * Merge instead: loaded history first, then the live tail this topic already holds, by id.
         * With no live session (the normal path) this reduces to the loaded page, unchanged.
         */
        const liveSession = sessionsRef.current.get(topic.id)
        const mergedMessages = mergeLoadedHistory(
          loadedMessages,
          liveSession
            ? liveSession.messages
            : messagesBelongToTopicRef.current === topic.id
              ? messagesSnapshotRef.current
              : []
        )
        if (liveSession) {
          // Keep the cache and the screen in sync: the next chunk batch writes the cache back to
          // the screen, and a cache without the loaded history would undo this merge.
          sessionsRef.current.set(topic.id, {
            ...liveSession,
            messages: mergedMessages,
            partial: false
          })
        }
        setMessages(mergedMessages)
        setMessagesPage(loadedPage)
        setMessagesHasMore(hasMore)
      } catch (err) {
        console.error('Failed to load dialogues:', err)
        // A live turn survives a failed history read: show its tail instead of a blank screen
        const liveSession = sessionsRef.current.get(topic.id)
        setMessages(liveSession ? liveSession.messages : [])
      }

      messagesBelongToTopicRef.current = topic.id

      setInputValue('')
      setAttachments([])
    },
    [saveSessionToCache, restoreSessionFromCache, acknowledgeTopic, markTopicArchived]
  )

  /**
   * Branch: copy the messages up to upToIndex in the current topic into a new topic.
   *
   * Three things must happen together, otherwise it looks like "clicked and nothing happened":
   *  1) persist the new topic (createTopic) and copy each message (addDialogue);
   *  2) **refresh the topic list** — the sidebar reads the topics state, and a topic created
   *     without going through it never appears in the list;
   *  3) **switch to the new topic** — reuse handleSelectTopic so it goes through the normal
   *     loading / cache / pagination flow.
   */
  const handleBranchConversation = useCallback(
    async (upToIndex: number): Promise<void> => {
      const messageKey = 'harness-branch'
      const slice = messages.slice(0, upToIndex + 1)
      if (slice.length === 0) return
      try {
        viewMessage(messageKey, 'loading', t('harness.handlers.branchCreating'))
        const workspaceId = await getActiveWorkspaceId()
        const firstQuestion =
          slice.find((m) => m.role === 'user')?.content ?? t('harness.handlers.branchUntitled')
        const title = t('harness.handlers.branchTitle', {
          title: firstQuestion.replace(/\s+/g, ' ').trim().slice(0, 30)
        })
        const branchScope = getMemoryScope()
        // A branch continues the same collaborative work: carry the source topic's team
        // collaboration state over, otherwise a branch from a session with an open task board
        // would suddenly lose the team_task_* tools and team prompt.
        const sourceTopicId = currentTopicIdRef.current
        const branchTeamMode =
          sourceTopicId != null
            ? await harnessApi.harness
                .getTeamMode(sourceTopicId)
                .then((view) => view.enabled)
                .catch(() => false)
            : false
        // The branch keeps the model and permission mode it was using: a new session created from
        // this one should not silently fall back to the defaults.
        const branchModelSpec = modelSpecOf(
          providersRef.current.find((item) => item.id === selectedProviderIdRef.current)
        )
        const branchPermissionMode =
          sourceTopicId != null
            ? await harnessApi.harness
                .getPermission(sourceTopicId)
                .then((state) => state.mode)
                .catch(() => null)
            : pendingPermissionModeRef.current
        const newTopicId = await harnessApi.harness.createTopic(
          workspaceId,
          title,
          branchModelSpec ?? undefined,
          undefined,
          // The branched session uses the **same memory** as the source (otherwise a branch from a plugin session would fall back to workspace memory)
          branchScope,
          branchTeamMode
        )
        if (branchPermissionMode != null) {
          await harnessApi.harness
            .setPermission({ topicId: newTopicId, mode: branchPermissionMode, scope: 'topic' })
            .catch(() => undefined)
        }
        // A "chat" mode branch is **another session**: it has its own directory, already switched
        // to by the main process when creating the topic. Sync the active path here, otherwise the
        // new branch would still read/write files in the parent session's directory.
        if (isChatScope(branchScope)) notifyChatTopicActivated(workspaceId)
        for (const item of slice) {
          await harnessApi.harness.addDialogue({
            topic_id: newTopicId,
            role: item.role,
            content: item.content,
            blocks: JSON.stringify(item.blocks ?? [])
          })
        }
        // Refresh the list first (the new topic has the newest updated_at and sits at the top of
        // page 0), then take its row from the refreshed result and switch to it
        const result = await harnessApi.harness.getAllTopicsPaginated(
          workspaceId,
          0,
          TOPICS_PAGE_SIZE
        )
        setTopics(result.items)
        setTopicsWorkspaceId(workspaceId)
        setTopicsPage(0)
        setTopicsHasMore(result.hasMore)
        setTopicsTotal(result.total)
        const created = result.items.find((t) => t.id === newTopicId)
        if (created) {
          await handleSelectTopic(created)
          viewMessage(
            messageKey,
            'success',
            t('harness.handlers.branchSuccess', { count: slice.length }),
            2
          )
        } else {
          await refreshTopics()
          viewMessage(messageKey, 'success', t('harness.handlers.branchListHint'), 3)
        }
      } catch (error) {
        console.error('Failed to branch conversation:', error)
        viewMessage(messageKey, 'error', t('harness.handlers.branchFailed'))
      }
    },
    [
      messages,
      getActiveWorkspaceId,
      handleSelectTopic,
      notifyChatTopicActivated,
      refreshTopics,
      viewMessage,
      t
    ]
  )

  const handleDeleteTopic = useCallback(
    async (topicId: number, e?: React.MouseEvent): Promise<void> => {
      e?.stopPropagation()
      try {
        // If the deleted topic is streaming, cancel the backend stream first
        if (isLoadingMapRef.current.has(topicId)) {
          harnessApi.harness.cancelStream(topicId)
        }

        await harnessApi.harness.deleteTopic(topicId)

        // Clean up all caches and listeners for this topic
        sessionsRef.current.delete(topicId)
        isLoadingMapRef.current.delete(topicId)
        syncLoadingTopics()
        // The row-start markers disappear with this session (the id may be reused by the database later)
        forgetTopic(topicId)
        chunkCleanupsRef.current.get(topicId)?.()
        chunkCleanupsRef.current.delete(topicId)
        doneCleanupsRef.current.get(topicId)?.()
        doneCleanupsRef.current.delete(topicId)
        errorCleanupsRef.current.get(topicId)?.()
        errorCleanupsRef.current.delete(topicId)
        activeSubAgentCauseIdsRef.current.delete(topicId)
        assistantIdByTopicRef.current.delete(topicId)

        if (currentTopicIdRef.current === topicId) {
          // Deleting the row that is **currently displayed**: move the pointer away before
          // clearing the view. `handleNewHarness()` starts with `saveSessionToCache()` (writes by
          // currentTopicIdRef); if the pointer still targets the deleted session, the deleted
          // history would be written back into `sessionsRef`, and any later "reselect this id"
          // (stale row, late event) would hit the cache and put the history back on screen — the
          // user reported this on 2026-10-26: after deleting the current session, its content was
          // still shown as the selected history.
          currentTopicIdRef.current = null
          handleNewHarness()
          // If an archived session was deleted, clear the read-only flag too (the new view is a blank session and the input must return)
          currentTopicArchivedRef.current = false
          setCurrentTopicArchived(false)
          // Belt and braces: if the cache was written again while clearing the view, delete it once more here
          sessionsRef.current.delete(topicId)
        }
        await refreshTopics()
      } catch (err) {
        console.error('Failed to delete topic:', err)
      }
    },
    [handleNewHarness, syncLoadingTopics, forgetTopic]
  )

  const handleLoadMoreMessages = useCallback(async (): Promise<void> => {
    if (messagesLoadingMore || !messagesHasMore || currentTopicIdRef.current == null) return
    try {
      setMessagesLoadingMore(true)
      const nextPage = messagesPage + 1
      const result = await harnessApi.harness.getDialoguesByTopicPaginated(
        currentTopicIdRef.current,
        nextPage,
        MESSAGES_PAGE_SIZE
      )
      setMessagesPage(nextPage)
      // Insert older messages at the head of the list
      const olderMessages: Message[] = result.items.map((d) => ({
        id: String(d.id),
        role: d.role,
        content: d.content,
        // Persisted blocks may still hold a tool card left in preparing/executing by an aborted
        // turn: history always renders a finished turn, so close those cards on load.
        blocks: d.blocks
          ? closeInProgressToolBlocks(JSON.parse(d.blocks) as Message['blocks'])
          : [],
        // The created_at column is nullable (DEFAULT NOW()); fall back to the current time when missing
        timestamp: d.created_at ? new Date(d.created_at).getTime() : Date.now(),
        loading: false
      }))
      setMessages((prev) => [...olderMessages, ...prev])
      setMessagesHasMore(result.hasMore)
    } catch (err) {
      console.error('Failed to load more messages:', err)
    } finally {
      setMessagesLoadingMore(false)
    }
  }, [messagesPage, messagesHasMore, messagesLoadingMore])

  const handleCopy = useCallback(async (text: string, id: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      setTimeout(() => setCopiedId(null), 2000)
    } catch (err) {
      console.error('Failed to copy:', err)
    }
  }, [])

  /**
   * Attach a quote to the next message.
   *
   * `text` is a conversation selection; a `QuoteDraft` additionally carries the file source from
   * the editor (path + 1-based line range). Selecting again replaces the pending quote, matching
   * the single chip the composer shows; whitespace-only selections are ignored.
   */
  const handleQuoteSelection = useCallback((quote: string | QuoteDraft): void => {
    const rawText = typeof quote === 'string' ? quote : quote.text
    const text = normalizeQuoteText(rawText)
    if (!text) return
    const rawSource = typeof quote === 'string' ? null : quote.source
    const source =
      rawSource?.kind === 'file' && rawSource.path
        ? rawSource
        : ({ kind: 'message' } as const)
    quoteIdRef.current += 1
    setPendingQuote({
      id: `quote-${Date.now()}-${quoteIdRef.current}`,
      text,
      source
    })
  }, [])

  /** Drop the pending quote (the composer's chip close button, or leaving the conversation). */
  const handleClearQuote = useCallback((): void => {
    setPendingQuote(null)
  }, [])

  /**
   * Put the focus in the composer without touching its content.
   *
   * Used after quoting: the click happened in the message area, so without this the user would
   * have to click the input before typing the question that goes with the quote.
   */
  const focusComposer = useCallback((): void => {
    setFocusInputToken((n) => n + 1)
  }, [])

  /**
   * Shared pipeline for one question/answer turn: optimistic render → ensure topic → loading
   * state → stream listener → session cache → start stream.
   *
   * @param userMessage   this turn's user message (newly created on a normal send; the one being
   *   **replaced in place** on an in-bubble edit)
   * @param attachments   this turn's attachments (image dataURLs / document paths), passed to the
   *   main process
   * @param replaceIndex  in-bubble edit: replace the message at this index in the list, **without
   *   adding another user bubble**
   * @param draftText     the composer draft this send is clearing, **without** the quoted block.
   *   A send that carries a quote has a different `userMessage.content`, so clearing the editor
   *   must not compare it against the composed content (that would leave the typed question in
   *   the box). Omitted on paths that do not clear the composer (edit / goal).
   */
  const startTurn = useCallback(
    async (params: {
      userMessage: Message
      attachments: Attachment[]
      replaceIndex?: number
      draftText?: string
      /** Explicit operation behind this turn (plan request / goal start); omitted = chat. */
      intent?: TurnIntent
    }): Promise<void> => {
      const { userMessage, attachments: turnAttachments, replaceIndex, draftText, intent } = params
      const currentImages = turnAttachments.filter((a) => a.isImage).map((a) => a.dataUrl)
      const currentDocuments = turnAttachments
        .filter((a) => !a.isImage)
        .map((a) => ({ fileName: a.fileName, filePath: a.dataUrl }))
      // Selection as of this send (see agentSelectionRef): tools/skills/MCP ticked in the blank
      // session must reach the turn even though no topic existed when they were ticked.
      const agentSelectionNow = agentSelectionRef.current
      // Model as of this send: the turn and the topic's stored choice must agree, so both read the
      // same provider id.
      const selectedProviderNow = selectedProviderIdRef.current
      const modelSpecNow = modelSpecOf(
        providersRef.current.find((item) => item.id === selectedProviderNow)
      )

      const aiMessageId = `${Date.now()}_${currentTopicIdRef.current ?? 'new'}_${Math.random().toString(36).slice(2, 8)}`
      const initialAiMessage: Message = {
        id: aiMessageId,
        role: 'assistant',
        content: '',
        blocks: [],
        timestamp: Date.now(),
        toolCalls: [],
        loading: true
      }

      // Optimistic render: replace in place when editing (same id → same bubble, so no extra row), otherwise append
      setMessages((prev) => [
        ...(replaceIndex != null
          ? prev.map((m, i) => (i === replaceIndex ? userMessage : m))
          : [...prev, userMessage]),
        initialAiMessage
      ])

      // ── Clear the input area after sending ────────────────────────────
      // The input only clears the editor when inputValue becomes '' (see HarnessInput's sync
      // effect); this was not cleared before, so content stayed in the box (the bubble appeared,
      // making it look like it was not sent).
      // Done in startTurn rather than handleSend: all three entry points (first send / continuation
      // after enqueueing while generating / automatic queue continuation) need it; on an in-bubble
      // edit resend (replaceIndex != null) the input is empty, so leave it alone.
      if (replaceIndex == null) {
        // Race guard: sending is async; if the user typed new content meanwhile, do not clear it
        const clearedDraft = draftText ?? userMessage.content
        setInputValue((prev) => (prev.trim() === clearedDraft ? '' : prev))
        setAttachments([])
      }

      try {
        // If there is no topic yet, create one first (so the topic appears in the sidebar immediately)
        let topicId = currentTopicIdRef.current
        if (!topicId) {
          // Single-line title: a multiline first message must not store raw newlines in the topic
          // title (the rename dialog is an <input>, which strips CR/LF and would join the words).
          // A quoted message is titled with its typed question, not with the `>` markers.
          // Attachment-only messages fall back to the file name (or a generic label).
          const title =
            messageTitleText(userMessage.content).slice(0, 50) ||
            turnAttachments[0]?.fileName?.replace(/\s+/g, ' ').trim().slice(0, 50) ||
            t('harness.input.attachmentTitle')
          const workspaceId = await getActiveWorkspaceId()
          // Memory scope: a session opened from a plugin row's "+" carries `plugin:<id>` (that
          // plugin's own memory), a "chat" mode session carries `chat`, and a plain session
          // leaves it empty = follow the workspace (see main/memory-scope.ts).
          // For the three meanings of the value see pendingMemoryScopeRef; `undefined` means use
          // the scope stored on the **current topic** (sending into an existing session does not
          // create a topic, so this path is never reached), and the fallback is still the workspace.
          const memoryScope =
            pendingMemoryScopeRef.current !== undefined
              ? pendingMemoryScopeRef.current
              : getMemoryScope()
          topicId = await harnessApi.harness.createTopic(
            workspaceId,
            title,
            // The model chosen in the blank session (or the default) is stored on the topic, so
            // this conversation keeps it even after other sessions or the default change.
            modelSpecNow ?? undefined,
            undefined,
            memoryScope,
            // Team collaboration draft flipped in the blank session: persisted together with the
            // topic, so switching the UI over shows no "off then on" flicker
            pendingTeamMode
          )
          // The scope is now stored on the topic row and read by the main process from there;
          // clear it after use so it does not affect the next new session (the UI-side scope store
          // stays untouched: the topic is this session's scope, rewritten when switching sessions)
          pendingMemoryScopeRef.current = undefined
          /**
           * **Write the input's current tool/skill/MCP selection into the new topic before
           * switching currentTopicId**.
           *
           * Why the order matters (user, 2026-11-27: selections were sometimes cancelled, so no
           * tools got registered): `setCurrentTopicId` makes the input re-read the session
           * selection for the topic, while the main process only writes `agentConfig` back to the
           * topic once the turn actually starts (inside startMessageStream). In that window the
           * input reads "this new topic has no selection yet" → falls back to the main agent
           * defaults (usually empty) → the just-checked tools are visually cleared and
           * `agentSelection` is overwritten with null; checking one more item afterwards then
           * overwrites the database with "only this one item" — the selection appears swallowed.
           *
           * The value must also be the one **as of this send** (`agentSelectionNow`), not the one
           * captured by the callback: the whole point of this write is to make the topic carry the
           * selection that the turn is about to use.
           */
          if (agentSelectionNow) {
            await harnessApi.harness
              .setTopicAgentSelection(topicId, agentSelectionNow)
              .catch(() => undefined)
          }
          // The blank session's permission choice becomes this topic's own mode, not the global
          // new-session default (see pinNewTopicPermission).
          await pinNewTopicPermission(topicId)
          currentTopicIdRef.current = topicId
          setCurrentTopicId(topicId)
          // The drafts were written with/onto the topic above; reset them so they do not leak into
          // the next new session
          setPendingTeamMode(false)
          setPendingPermissionMode(null)
          pendingPermissionModeRef.current = null
          setSessionModel(modelSpecNow)
          sessionModelRef.current = modelSpecNow
          // "Chat" mode session directories are per topic id: the main process already switched
          // the active directory when creating the topic, so broadcast once here so the explorer /
          // file path mapping catch up (see notifyChatTopicActivated)
          if (isChatScope(memoryScope)) notifyChatTopicActivated(workspaceId)
          refreshTopics().then()
        } else if (sessionModelRef.current == null && modelSpecNow) {
          /**
           * Conversation created before per-session models: pin the model this turn actually uses,
           * so from now on switching away and back restores it. One write on the first send is
           * enough; the model picker persists later choices itself.
           */
          setSessionModel(modelSpecNow)
          sessionModelRef.current = modelSpecNow
          void harnessApi.harness.setTopicModel(topicId, modelSpecNow).catch(() => undefined)
        }

        // Record this turn's input in the global input history (browsed with Up/Down, persisted in localStorage, max 100).
        // History holds what the user typed, not the quote block: pressing Up should restore the
        // question, never turn the quote markers back into ordinary message text.
        const sentText = (draftText ?? messageTitleText(userMessage.content)).trim()
        const inputHistory = inputHistoryRef.current
        if (sentText && inputHistory[inputHistory.length - 1] !== sentText) {
          inputHistory.push(sentText)
          if (inputHistory.length > INPUT_HISTORY_MAX) {
            inputHistory.splice(0, inputHistory.length - INPUT_HISTORY_MAX)
          }
          try {
            localStorage.setItem(INPUT_HISTORY_STORAGE_KEY, JSON.stringify(inputHistory))
          } catch {
            // Storage failure does not affect the send flow
          }
        }

        currentSessionIdRef.current = aiMessageId

        // This turn has started: the previous turn's "just completed" green dot is void (the session goes from "waiting for you" back to "in progress")
        beginTopicTurn(topicId)

        // Mark the loading state
        isLoadingMapRef.current.set(topicId, true)
        syncLoadingTopics()
        setIsLoading(true)

        // Cache the current session — messagesBelongToTopicRef prevents cross-topic pollution: if
        // handleSelectTopic's async DB load has not finished, messages still belong to the old
        // topic, and the old messages must be dropped so the new conversation starts clean
        // (otherwise A's history would be mixed into B's session cache)
        const sameTopic = messagesBelongToTopicRef.current === topicId
        const base = sameTopic ? messages : ([] as Message[])
        const withUser =
          replaceIndex != null
            ? base.map((m, i) => (i === replaceIndex ? userMessage : m))
            : [...base, userMessage]
        const currentMessages: Message[] = [...withUser, initialAiMessage]
        sessionsRef.current.set(topicId, {
          messages: currentMessages,
          inputValue: '',
          attachments: [],
          sessionId: aiMessageId,
          partial: false
        })
        messagesBelongToTopicRef.current = topicId

        // Sync React state
        setMessages(currentMessages)

        // Ask the main process whether this turn actually started before attaching the stream
        // listener:
        //  - started=true → attach normally (the listener locks onto the turn id from the first
        //    chunk);
        //  - queued=true  → the previous turn is still running (a very unlikely race), this message
        //    has been queued, so remove the optimistic bubble and avoid a ghost message that spins
        //    forever.
        // The listener is not attached before the await because that would overwrite the listener
        // of the turn that is actually running on the race path.
        const startResult = await harnessApi.harness.startMessageStream(userMessage.content, {
          images: currentImages.length > 0 ? currentImages : undefined,
          documents: currentDocuments.length > 0 ? currentDocuments : undefined,
          topicId,
          providerId: selectedProviderNow ?? undefined,
          // Tools/skills/MCP selected below the input: the main process assembles this turn from it and writes it back to the session config
          agentConfig: agentSelectionNow ?? undefined,
          // Frontend temporary id of the first assistant segment: steering can split segments, and the main process returns the DB row id per segment
          messageId: aiMessageId,
          // Frontend id of the question: the main process remembers it next to the answer id, so
          // "delete this exchange" can still find the question row when `done` was missed. Only a
          // temporary id is useful here (a history row already carries its real id).
          userMessageId:
            resolveDialogueId(userMessage) == null ? userMessage.id : undefined,
          // Edit-and-resend: have the main process update this existing user message row instead
          // of inserting a new one (otherwise the database would get a duplicate question and the
          // history order would shift it to the end)
          reuseUserDialogueId:
            replaceIndex != null ? (resolveDialogueId(userMessage) ?? undefined) : undefined,
          turnIntent: intent
        })

        if (startResult?.queued) {
          const session = sessionsRef.current.get(topicId)
          if (session) {
            sessionsRef.current.set(topicId, {
              ...session,
              messages: session.messages.filter(
                (msg) => msg.id !== aiMessageId && msg.id !== userMessage.id
              )
            })
          }
          setMessages((prev) =>
            prev.filter((msg) => msg.id !== aiMessageId && msg.id !== userMessage.id)
          )
          isLoadingMapRef.current.delete(topicId)
          syncLoadingTopics()
          if (currentTopicIdRef.current === topicId) setIsLoading(false)
          return
        }

        // Start the stream listener (independent of the visible chat window; keeps updating the cache)
        startStreamListener(topicId, aiMessageId)
      } catch (error) {
        console.error('Error sending message:', error)
        const errorMessage: Message = {
          id: aiMessageId,
          role: 'assistant',
          content: t('harness.handlers.sendFailed'),
          blocks: [],
          timestamp: Date.now(),
          loading: false
        }
        setMessages((prev) => prev.map((msg) => (msg.id === aiMessageId ? errorMessage : msg)))

        // Clear the loading state
        const topicId = currentTopicIdRef.current
        if (topicId != null) {
          isLoadingMapRef.current.delete(topicId)
          syncLoadingTopics()
          setIsLoading(false)
        }
      }
    },
    [
      messages,
      startStreamListener,
      syncLoadingTopics,
      getActiveWorkspaceId,
      notifyChatTopicActivated,
      refreshTopics,
      beginTopicTurn,
      // Team collaboration draft flipped in the blank session: passed to createTopic when creating the topic
      pendingTeamMode,
      pinNewTopicPermission,
      t
    ]
  )

  /** Input send: start a turn directly when idle; while generating, hand it to the main process for the steering queue */
  const handleSend = useCallback(async (): Promise<void> => {
    // Archived sessions are read-only: the input is not rendered anyway, but this adds another guard so other entry points (shortcuts, etc.) cannot send either
    if (currentTopicArchivedRef.current) return
    // The pending quote travels with this message: it is context the user explicitly attached.
    const quote = pendingQuote
    // The typed draft only (the quote is not part of the editor text, so it is cleared separately)
    const draft = inputValue.trim()
    // A message may be attachment-only (image/document with no caption), quote-only, or both.
    if (!draft && attachments.length === 0 && !quote) return

    // A new turn begins: clear the in-progress task cards above the input (waiting for the model to re-plan)
    window.dispatchEvent(new CustomEvent('harness-send-started'))

    const currentAttachments = [...attachments]
    setAttachments([])

    const userMessage: Message = {
      id: Date.now().toString(),
      role: 'user',
      content: composeQuotedMessage(draft, quote),
      blocks: currentAttachments.map((a) =>
        a.isImage
          ? { type: 'image' as const, image_url: a.dataUrl }
          : { type: 'document' as const, fileName: a.fileName }
      ),
      timestamp: Date.now()
    }

    // While generating (this topic has a turn running): do not interrupt the current turn; the
    // message enters the steering queue and waits for the user to click "steer now" or for the
    // turn to finish and auto-continue. **Always ask the main process whether it is running** —
    // the local isLoading lags for main-process auto-continuations (queued messages / goal
    // rounds), and judging by it would start a second concurrent turn (the root cause of
    // scrambled output).
    const topicId = currentTopicIdRef.current
    if (topicId != null) {
      const turnState = await harnessApi.harness.getTurnState(topicId).catch(() => null)
      if (turnState?.active) {
        try {
          const { queued } = await harnessApi.harness.enqueueMessage({
            topicId,
            text: userMessage.content,
            attachments: {
              images: currentAttachments.filter((a) => a.isImage).map((a) => a.dataUrl),
              documents: currentAttachments
                .filter((a) => !a.isImage)
                .map((a) => ({ fileName: a.fileName, filePath: a.dataUrl }))
            }
          })
          if (queued) {
            // Queued (shown as a queue row above the input), so clear the input area.
            // Note: do not call setInputValue('') directly — enqueueing is async and the user may
            // have typed new content meanwhile; clear only when it still matches this draft, so
            // a new draft is not deleted. The quote was sent with the queued message.
            setInputValue((prev) => (prev.trim() === draft ? '' : prev))
            setPendingQuote((prev) => (prev?.id === quote?.id ? null : prev))
            return
          }
        } catch (err) {
          console.error('Failed to enqueue message:', err)
        }
      }
    }

    // A blank session materialized by the `/plan` command is titled with the plan badge so the
    // sidebar has a row. The first real message should replace that placeholder with the user's
    // words, otherwise the conversation stays titled "Plan mode" forever.
    if (topicId != null && messagesSnapshotRef.current.length === 0) {
      try {
        const rows = await harnessApi.harness.getTopicById(topicId).catch(() => null)
        const title = rows?.[0]?.title ?? ''
        if (title === t('harness.planMode.badge')) {
          const nextTitle =
            messageTitleText(userMessage.content).slice(0, 50) ||
            currentAttachments[0]?.fileName?.replace(/\s+/g, ' ').trim().slice(0, 50) ||
            t('harness.input.attachmentTitle')
          if (nextTitle) {
            await harnessApi.harness.updateTopic(topicId, { title: nextTitle })
            refreshTopics().then()
          }
        }
      } catch {
        // Title refresh is best effort; it must never block or fail the send.
      }
    }

    // The quote was handed to the outgoing message: drop it now (guarded, so a quote the user
    // selected while the request was in flight is not thrown away).
    setPendingQuote((prev) => (prev?.id === quote?.id ? null : prev))
    await startTurn({ userMessage, attachments: currentAttachments, draftText: draft })
  }, [inputValue, attachments, pendingQuote, startTurn, refreshTopics, t])

  /**
   * Goal card Enter: after saving the goal, start the turn that begins the goal.
   *
   * In plan mode the turn must ask for a **plan**, not execution (the user reported 2026-12-10:
   * "it went straight to the goal before the plan even started"). The goal also stays paused until
   * the plan is approved; the plan tray resumes it on approval, while the round driver would refuse
   * to dispatch during plan mode anyway.
   */
  const handleStartGoal = useCallback(
    async (objective: string): Promise<void> => {
      const text = objective.trim()
      if (!text || currentTopicArchivedRef.current) return
      const topicId = currentTopicIdRef.current
      let planActive = false
      if (topicId != null) {
        planActive =
          (await harnessApi.harness.getPlanMode(topicId).catch(() => null))?.active ?? false
        // Plan mode: the goal stays paused until the plan is approved (the plan tray resumes it on
        // approval). A freshly created goal starts active/armed, so pause it explicitly; otherwise
        // the goal card would claim "active" while only planning is allowed.
        if (planActive) {
          const goal = await harnessApi.harness.getGoal(topicId).catch(() => null)
          if (goal?.phase === 'active') {
            await harnessApi.harness
              .updateGoal({ topicId, action: 'pause' })
              .catch((err) => console.warn('[Harness] Failed to pause the goal before planning:', err))
          }
        } else {
          await harnessApi.harness
            .updateGoal({ topicId, action: 'resume' })
            .catch((err) => console.warn('[Harness] Failed to resume the goal before start:', err))
        }
      }
      // Starting a goal is a send entry point of its own: a quote selected for a chat question
      // does not belong to the goal's first message and must not linger in the composer.
      setPendingQuote(null)
      const userContent = planActive
        ? t('harness.goalInline.planMessage', { text })
        : t('harness.goalInline.startMessage', { text })
      window.dispatchEvent(new CustomEvent('harness-send-started'))
      const userMessage: Message = {
        id: Date.now().toString(),
        role: 'user',
        content: userContent,
        blocks: [{ type: 'text', text: userContent }],
        timestamp: Date.now()
      }
      await startTurn({
        userMessage,
        attachments: [],
        // Explicit intent: prompt assembly reads this instead of parsing the localized message.
        intent: planActive ? { kind: 'plan-request' } : { kind: 'goal-start' }
      })
    },
    [startTurn, t]
  )

  /** Delete one queued message (the main process is the source of truth; the broadcast re-syncs) */
  const handleRemoveQueued = useCallback(async (itemId: string): Promise<void> => {
    const topicId = currentTopicIdRef.current
    if (topicId == null) return
    try {
      await harnessApi.harness.removeQueuedMessage(topicId, itemId)
    } catch (err) {
      console.error('Failed to remove queued message:', err)
    }
  }, [])

  /** Rewrite the text of a queued message */
  const handleUpdateQueued = useCallback(async (itemId: string, text: string): Promise<void> => {
    const topicId = currentTopicIdRef.current
    if (topicId == null || !text.trim()) return
    try {
      await harnessApi.harness.updateQueuedMessage(topicId, itemId, text)
    } catch (err) {
      console.error('Failed to update queued message:', err)
    }
  }, [])

  /**
   * Steer now: merge this queued message into the **running** turn (effective at the next tool
   * node boundary). The receipt and persistence are emitted by the main process at the injection
   * point (steered chunk); this only sends the request.
   */
  const handleSteerQueued = useCallback(async (itemId: string): Promise<void> => {
    const topicId = currentTopicIdRef.current
    if (topicId == null) return
    try {
      await harnessApi.harness.steerQueuedMessage(topicId, itemId)
    } catch (err) {
      console.error('Failed to steer queued message:', err)
    }
  }, [])

  /** Enter **in-bubble** editing (content stays in the bubble; the chat input is not involved) */
  const handleStartEditMessage = useCallback((msgIndex: number): void => {
    const current = messagesSnapshotRef.current[msgIndex]
    if (!current || current.role !== 'user') return
    setEditingOrphanId(current.id)
  }, [])

  /** Cancel in-bubble editing (Esc) */
  const handleCancelEditMessage = useCallback((): void => {
    setEditingOrphanId(null)
  }, [])

  /**
   * Submit in-bubble with Enter: **replace this question in place** (no extra user bubble), then
   * start a normal turn; the database updates the same row via UPDATE (reuseUserDialogueId), so
   * the row id and history order stay unchanged.
   */
  const handleSubmitEditMessage = useCallback(
    async (msgIndex: number, content: string): Promise<void> => {
      const current = messagesSnapshotRef.current[msgIndex]
      if (!current || current.role !== 'user') return
      const text = content.trim()
      if (!text) return
      setEditingOrphanId(null)
      window.dispatchEvent(new CustomEvent('harness-send-started'))
      await startTurn({
        userMessage: { ...current, content: text },
        attachments: [],
        replaceIndex: msgIndex
      })
    },
    [startTurn]
  )
  /**
   * Delete one exchange (the question and its answer) from the database and from the screen.
   *
   * Order matters: rows are deleted first and the screen is changed only after every delete
   * succeeded. The old implementation removed the bubbles unconditionally and only logged database
   * failures, so a failed delete looked successful until the next load brought the exchange back —
   * "the delete button is broken".
   *
   * Bubbles that streamed (or whose turn was stopped / failed) may still carry the renderer's
   * temporary id. Their row ids are resolved through the main process's settled-turn index, so the
   * delete also works when the `done` event never reached this window.
   */
  const handleDeleteMessagePair = useCallback(
    async (msgIndex: number): Promise<void> => {
      const msgs = [...messagesSnapshotRef.current]
      const current = msgs[msgIndex]
      if (!current) return
      /** Topic this exchange belongs to (captured before any await: the user could switch topics) */
      const deletedTopicId = currentTopicIdRef.current

      const indicesToDelete: number[] = []
      /** Index of this exchange's question (when it has one in the list) */
      let userIndex = -1
      /** Index of this exchange's answer (the key the main process remembers the turn by) */
      let assistantIndex = -1

      if (current.role === 'user') {
        userIndex = msgIndex
        indicesToDelete.push(msgIndex)
        if (msgs[msgIndex + 1]?.role === 'assistant') {
          assistantIndex = msgIndex + 1
          indicesToDelete.push(assistantIndex)
        }
      } else if (current.role === 'assistant') {
        if (msgIndex - 1 >= 0 && msgs[msgIndex - 1].role === 'user') {
          userIndex = msgIndex - 1
          indicesToDelete.push(userIndex)
        }
        indicesToDelete.push(msgIndex)
        assistantIndex = msgIndex
      }

      /**
       * Resolve every target to its database row id.
       *
       * History messages and settled turns carry a real id already. A bubble that still has the
       * temporary id has never proven to be persisted, so it must not be removed blindly: the main
       * process keeps the row ids of every settled turn keyed by the temporary message ids (see
       * services/harness/settled-turn-rows). No entry there means the turn persisted nothing (e.g.
       * a send that failed before reaching the database) — only then is a local removal correct.
       */
      const rowIds = new Set<number>()
      const temporaryLookupKeys = [assistantIndex, userIndex]
        .filter((index) => index >= 0 && resolveDialogueId(msgs[index]) == null)
        .map((index) => msgs[index].id)
      if (temporaryLookupKeys.length > 0) {
        /** Ask the main process for the rows; true when a remembered turn answered */
        const collectTurnRows = async (): Promise<boolean> => {
          for (const key of temporaryLookupKeys) {
            const rows = await harnessApi.harness.getTurnDialogueRows(key).catch((err) => {
              console.warn('[Harness] Failed to resolve the dialogue rows of this turn:', err)
              return null
            })
            if (!rows) continue
            if (rows.userDialogueId != null) rowIds.add(rows.userDialogueId)
            const segmentId = rows.segments.find((segment) => segment.messageId === key)?.dialogueId
            const assistantRowId = segmentId ?? rows.assistantDialogueId
            if (assistantRowId != null) rowIds.add(assistantRowId)
            return true
          }
          return false
        }
        let remembered = await collectTurnRows()
        if (!remembered && deletedTopicId != null) {
          // The turn may still be finishing (stop aborts the stream, then the partial answer is
          // persisted): wait for it and ask once more before deciding the rows do not exist.
          const settled = await waitForTurnSettle(deletedTopicId)
          remembered = await collectTurnRows()
          if (!remembered && !settled) {
            // The turn is still running and has persisted nothing yet. Deleting now would remove
            // the bubbles while their rows may still be written (and they would come back): keep
            // them and ask the user to retry once the turn has finished.
            viewMessage(
              'harness-delete-message',
              'warning',
              t('harness.handlers.deleteMessagePending'),
              3
            )
            return
          }
        }
        if (!remembered) {
          console.warn(
            '[Harness] No persisted rows for this exchange; removing it from the screen only'
          )
        }
      }

      // Delete first: a failure must leave both the database and the screen untouched
      try {
        for (const rowId of rowIds) {
          await harnessApi.harness.deleteDialogue(rowId)
        }
      } catch (err) {
        console.error('Failed to delete dialogue:', err)
        viewMessage('harness-delete-message', 'error', t('harness.handlers.deleteMessageFailed'), 3)
        return
      }

      // Every persisted row is gone now: remove the bubbles and keep the session cache in sync
      // (a stale cache would restore them on the next switch, which reads as "delete did not work")
      const targetIds = new Set(
        indicesToDelete.map((i) => msgs[i]?.id).filter((id): id is string => typeof id === 'string')
      )
      const withoutDeleted = (list: Message[]): Message[] =>
        list.filter((m) => !targetIds.has(m.id))
      if (deletedTopicId != null) {
        const session = sessionsRef.current.get(deletedTopicId)
        if (session) {
          sessionsRef.current.set(deletedTopicId, {
            ...session,
            messages: withoutDeleted(session.messages)
          })
        }
      }
      setMessages((prev) => {
        const next = withoutDeleted(prev)
        // The user may have switched topics while the delete was in flight: then this list is not
        // the emptied one, and neither the blank-session reset nor the topic cleanup applies.
        if (next.length === 0 && currentTopicIdRef.current === deletedTopicId) {
          currentTopicIdRef.current = null
          messagesBelongToTopicRef.current = null
          setCurrentTopicId(null)
          // The session is now empty = back to the blank state: hand the pending value back to
          // **the current session's scope** (undefined → use the current scope when creating the
          // topic, with the main process falling back by workspace kind). **Do not reset to the
          // workspace**: after clearing all messages, a plugin / "chat" session is still on that
          // side, and falling back to workspace memory would taint both the sidebar and the next
          // turn.
          pendingMemoryScopeRef.current = undefined
          if (deletedTopicId != null) {
            sessionsRef.current.delete(deletedTopicId)
            isLoadingMapRef.current.delete(deletedTopicId)
            syncLoadingTopics()
          }
        }
        return next
      })
    },
    [syncLoadingTopics, viewMessage, t]
  )

  /** Enter send from the chat input (Enter for in-bubble editing is handled by UserMessage itself) */
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        handleSend().then()
      }
    },
    [handleSend]
  )

  const handleStop = useCallback((): void => {
    // Target the conversation on screen: messages queued and the goal state live under this id,
    // and the main process's "last streamed topic" is empty between two automatic goal rounds.
    harnessApi.harness.cancelStream(currentTopicIdRef.current)

    const topicId = currentTopicIdRef.current
    if (topicId != null) {
      isLoadingMapRef.current.delete(topicId)
      syncLoadingTopics()
      setIsLoading(false)

      /**
       * Drop the chunk / error listeners immediately (no more output is wanted), but **keep the
       * done listener**: the main process still finishes this turn — it persists the partial
       * answer — and its `done` event carries the two dialogue row ids. Unregistering it here was
       * what made "delete this exchange" fail after stop: the bubbles kept their temporary ids, the
       * delete skipped the database, and the rows returned on the next load. The listener is
       * unregistered by the `done` handler itself; the next turn's listener would replace it
       * anyway.
       */
      chunkCleanupsRef.current.get(topicId)?.()
      chunkCleanupsRef.current.delete(topicId)
      errorCleanupsRef.current.get(topicId)?.()
      errorCleanupsRef.current.delete(topicId)
    }

    setMessages((prev) => prev.map((msg) => (msg.loading ? { ...msg, loading: false } : msg)))
  }, [syncLoadingTopics])

  const groupedProviderOptions = useMemo(() => {
    const grouped = new Map<
      string,
      {
        value: number
        displayName: string
        model: string
        effort: string | null
        levels: string[]
        controllable: boolean
      }[]
    >()
    for (const p of providers) {
      if (!grouped.has(p.provider)) {
        grouped.set(p.provider, [])
      }
      // Custom endpoints are determined by extra_config.api_format (Anthropic-compatible protocols also send the effort level)
      const anthropicFormat =
        String((p.extra_config as Record<string, unknown> | null)?.api_format ?? 'openai') ===
        'anthropic'
      grouped.get(p.provider)!.push({
        value: p.id,
        displayName: getProviderDisplayName(p),
        model: p.model,
        effort: p.reasoning_effort ?? null,
        // The model profile is the source of truth for effort levels: models not covered get none (the UI only offers "default")
        levels: sortReasoningEfforts(getCapabilities(p.metadata).reasoning_effort_levels),
        controllable: supportsReasoningEffort(p.provider, anthropicFormat)
      })
    }
    return Array.from(grouped.entries()).map(([provider, opts]) => ({
      label: provider.charAt(0).toUpperCase() + provider.slice(1),
      options: opts.map((o) => ({
        value: o.value,
        label: o.displayName,
        providerType: provider,
        reasoningEffort: o.effort,
        effortLevels: o.levels,
        effortControllable: o.controllable
      }))
    }))
  }, [providers])

  return {
    // state
    messages,
    inputValue,
    setInputValue,
    pendingQuote,
    handleQuoteSelection,
    handleClearQuote,
    focusComposer,
    /** Incremented on every external "focus the input" request (HarnessInput uses it to place the caret without changing content) */
    focusInputToken,
    availableTools,
    copiedId,
    currentTopicId,
    currentTopicArchived,
    topics,
    topicsWorkspaceId,
    sidebarOpen,
    setSidebarOpen,
    providers,
    selectedProviderId,
    handleSelectProvider,
    sessionModel,
    pendingPermissionMode,
    setPendingPermissionMode,
    attachments,
    setAttachments,
    isLoading,
    loadingTopicIds,
    awaitingTopicIds,
    completedTopicIds,
    // refs
    messagesEndRef,
    textareaRef,
    inputHistoryRef,
    currentSessionIdRef,
    currentTopicIdRef,
    // computed
    selectedProvider,
    modelSupportsTools,
    modelSupportsVision,
    groupedProviderOptions,
    // pagination
    topicsHasMore,
    topicsTotal,
    topicsLoading,
    topicsRefreshing,
    messagesHasMore,
    messagesLoadingMore,
    // handlers
    handleSelectTopic,
    handleDeleteTopic,
    handleCopy,
    handleSend,
    handleStartGoal,
    handleEnsureTopic,
    handleNewHarness,
    handleDeleteMessagePair,
    handleStartEditMessage,
    handleSubmitEditMessage,
    handleCancelEditMessage,
    editingMessageId: editingOrphanId,
    handleBranchConversation,
    handleKeyDown,
    handleStop,
    handleLoadMoreTopics,
    handleLoadMoreMessages,
    refreshTopics,
    // Steering queue
    queuedMessages,
    steeredNotice,
    handleRemoveQueued,
    handleUpdateQueued,
    handleSteerQueued,
    agentSelection,
    setAgentSelection,
    pendingTeamMode,
    setPendingTeamMode,
    // Session-search hit navigation
    pendingJumpDialogueId,
    setPendingJumpDialogueId,
    clearPendingJumpDialogueId
  }
}
