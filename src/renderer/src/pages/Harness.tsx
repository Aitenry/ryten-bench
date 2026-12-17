import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { theme, Button, Spin, App } from '@renderer/ui'
import { RiAiAgentLine, RiChatAiLine, RiFoldersLine, RiListSettingsLine } from '@remixicon/react'
import { useTheme } from '@renderer/hooks/useTheme'
import { useTranslation } from '@renderer/i18n'
import { useHarness } from '../contexts/harness/HarnessContextCore'
import HarnessHeader from '../components/harness/HarnessHeader'
import TerminalPanel, { type TerminalPanelRequest } from '../components/harness/TerminalPanel'
import BrowserPanel from '../components/harness/BrowserPanel'
import StartPage, { type StartToolKind } from './StartPage'
import ConversationPane from '../components/harness/ConversationPane'
import ConversationFooter from '../components/harness/ConversationFooter'
import SubagentInput from '../components/harness/SubagentInput'
import HarnessInput from '../components/harness/HarnessInput'
import InlineGoalCard from '../components/harness/InlineGoalCard'
import InlinePlanTray from '../components/harness/InlinePlanTray'
import PermissionApprovalPanel from '../components/harness/PermissionApprovalPanel'
import AskQuestionPanel from '../components/harness/AskQuestionPanel'
import { useTopicPending } from '../hooks/harness/useTopicPending'
import {
  normalizeWorkspacePathKey,
  useWorkspaceChanges
} from '../hooks/harness/useWorkspaceChanges'
import { consumePendingFile } from '../utils/harness/pending-file'
import { resolveReviewPath } from '../utils/harness/reviewPath'
import type { QuoteDraft } from '../utils/harness/quote'
import type { ComposerSendPayload } from '../utils/harness/composer-content'
import WelcomeIntro from '../components/harness/WelcomeIntro'
import QueueDock from '../components/harness/QueueDock'
import TaskProgressCard from '../components/harness/TaskProgressCard'
import ModelRecoveryModal from '../components/harness/ModelRecoveryModal'
import WorkspacePanel, { type WorkspacePanelHandle } from '../components/harness/WorkspacePanel'
import { PanelErrorBoundary } from '../components/system/AppErrorBoundary'
import { useSubagentConversation } from '../hooks/harness/useSubagentConversation'
import type {
  ApprovalDecision,
  ApprovalRequestView,
  GoalView,
  PendingQuestionView,
  SubagentSessionRow
} from '../../../shared/harness/types'
import {
  WorkspaceBridgeContext,
  type WorkspaceBridge,
  type ToolDetailRequest
} from '../contexts/harness/workspace-bridge'
import { SubagentViewContext } from '../contexts/harness/subagent-view-bridge'
import {
  MAIN_MIN_WIDTH,
  PANEL_MIN_WITHOUT_EDITOR,
  autoOpenPanelWidth,
  clampWidth,
  computePanelMaxWidth,
  panelMinWidthFor,
  scalePanelWidthForLayout
} from '../utils/harness/panelLayout'
import { harnessApi } from '../api/harness'

/**
 * AI assistant page (route `/harness`).
 *
 * The shell owns the sidebar and title; this page is the main conversation area:
 * top status bar → message area → goal/task/queue overlays → input box, with a collapsible
 * workspace panel on the right.
 * Lazy-loaded from `route/MainRoutes.tsx`; all in-page state comes from HarnessProvider.
 */
const Harness: React.FC = () => {
  const {
    token: {
      colorBgContainer,
      borderRadiusLG,
      colorBgLayout,
      colorFillAlter,
      colorText,
      colorTextSecondary,
      colorTextTertiary,
      colorBorder,
      colorBorderSecondary,
      colorPrimary,
      colorPrimaryBg
    }
  } = theme.useToken()
  const { effectiveTheme } = useTheme()
  const isDarkMode = effectiveTheme === 'dark'
  const { t } = useTranslation()
  const { message } = App.useApp()

  const {
    messages,
    inputValue,
    setInputValue,
    handleComposerInputChange,
    pendingQuotes,
    handleQuoteSelection,
    handleRemoveQuote,
    handleClearQuotes,
    focusComposer,
    copiedId,
    currentTopicId,
    /**
     * Current topic is archived = read-only: do not render the input (user request 2026-11-25: hide
     * the chat input once selected)
     */
    currentTopicArchived,
    selectedProviderId,
    handleSelectProvider,
    attachments,
    setAttachments,
    providers,
    isLoading,
    messagesEndRef,
    textareaRef,
    inputHistoryRef,
    modelSupportsTools,
    modelSupportsVision,
    groupedProviderOptions,
    messagesHasMore,
    messagesLoadingMore,
    handleCopy,
    handleSend,
    /**
     * Incremented on every external focus request (the + in plugin rows): the input moves the caret
     * in on change
     */
    focusInputToken,
    handleDeleteMessagePair,
    handleStartEditMessage,
    handleSubmitEditMessage,
    handleCancelEditMessage,
    editingMessageId,
    handleBranchConversation,
    handleKeyDown,
    handleStop,
    handleStartGoal,
    handleEnsureTopic,
    handleLoadMoreMessages,
    queuedMessages,
    steeredNotice,
    handleRemoveQueued,
    handleUpdateQueued,
    handleSteerQueued,
    agentSelection,
    setAgentSelection,
    /**
     * Team-collaboration draft for a blank conversation (persisted when the first message creates
     * the topic)
     */
    pendingTeamMode,
    setPendingTeamMode,
    /**
     * Permission-mode draft for a blank conversation (persisted onto the topic when the first
     * message creates it)
     */
    pendingPermissionMode,
    setPendingPermissionMode,
    sessionResetToken,
    /**
     * Message to jump to after a conversation search hit (sidebar search → open topic and scroll to
     * it)
     */
    pendingJumpDialogueId,
    clearPendingJumpDialogueId
  } = useHarness()

  /**
   * Trigger counter for goal editing / plan mode toggling: slash commands only increment it, the
   * inline areas handle the rest
   */
  const [planToggleSignal, setPlanToggleSignal] = useState(0)
  /**
   * Goal compose mode: instead of opening another textarea inside the goal card, reuse the
   * bottom chat input. Entered via the goal pencil / `/goal`; Enter saves the goal and starts
   * an LLM turn immediately, Esc exits.
   */
  const [goalCompose, setGoalCompose] = useState(false)
  /** Round limit for goal compose mode (null = backend default of 256) */
  const [goalRoundsLimit, setGoalRoundsLimit] = useState<number | null>(null)
  /**
   * The conversation's current goal, owned by the page.
   *
   * Both the goal bar and the composer's primary button read it: keeping two independent copies
   * would let the bar say "paused" while the button still offered "pause".
   */
  const [currentGoal, setCurrentGoal] = useState<GoalView | null>(null)
  useEffect(() => {
    setCurrentGoal(null)
    if (currentTopicId == null) return
    let cancelled = false
    const topicId = currentTopicId
    void harnessApi.harness
      .getGoal(topicId)
      .then((goal) => {
        if (!cancelled) setCurrentGoal(goal)
      })
      .catch(() => {})
    const unsubscribe = harnessApi.harness.onGoalUpdated((data) => {
      if (data.topicId === topicId) setCurrentGoal(data.goal)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [currentTopicId])
  /**
   * Whether plan mode is active for the current topic. The page owns it so the composer's primary
   * action and the plan tray read the same state (the tray still owns its own toggle UI).
   */
  const [planActive, setPlanActive] = useState(false)
  useEffect(() => {
    setPlanActive(false)
    if (currentTopicId == null) return
    let cancelled = false
    const topicId = currentTopicId
    void harnessApi.harness
      .getPlanMode(topicId)
      .then((view) => {
        if (!cancelled) setPlanActive(view.active)
      })
      .catch(() => {})
    const unsubscribe = harnessApi.harness.onPlanModeUpdated((data) => {
      if (data.topicId === topicId) setPlanActive(data.active)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [currentTopicId])
  /**
   * Mount node for the `/` command palette: the palette is stacked in the input column *above*
   * the goal / plan / task cards, so it never covers them (the page owns the slot, the input
   * portals the panel into it).
   */
  const [slashMenuHost, setSlashMenuHost] = useState<HTMLDivElement | null>(null)
  /**
   * Plan review pending: locks goal actions and the input; review feedback stays in the plan card
   */
  const [planReviewPending, setPlanReviewPending] = useState(false)
  /**
   * Something is stacked above the input (goal card / plan tray / task card / queue / `/` palette).
   * Reported by `ConversationFooter`, which measures its slot: the cards stay mounted while they
   * fetch, so only the rendered height says whether anything is really shown.
   */
  const [composerTopHasContent, setComposerTopHasContent] = useState(false)
  const handleComposerTopContentChange = useCallback((hasContent: boolean): void => {
    setComposerTopHasContent(hasContent)
  }, [])
  /**
   * Latest composer text, readable from event callbacks without re-creating them on every keystroke
   * (goal compose keeps it to put the draft back when editing is cancelled).
   */
  const composerInputValueRef = useRef(inputValue)
  composerInputValueRef.current = inputValue

  /**
   * suggestion chips (user decision 2026-12-07).
   *
   * Clicking a chip **fills the composer** and focuses it; sending stays a separate user action.
   * The page owns the picked key/text so only one chip is marked "filled", and the mark clears as
   * soon as the composer no longer holds exactly that text (edit / send / topic switch).
   */
  const [prefilledActionKey, setPrefilledActionKey] = useState<string | null>(null)
  const [prefilledActionText, setPrefilledActionText] = useState('')
  /**
   * Message that owns the picked chip. The message area forwards the key only to this row, so a
   * click does not re-render every mounted reply (long chats carry heavy markdown).
   */
  const [prefilledActionMessageId, setPrefilledActionMessageId] = useState<string | null>(null)
  const [prefillFocusToken, setPrefillFocusToken] = useState(0)

  const handlePrefillProposal = useCallback(
    (actionKey: string, text: string, messageId: string): void => {
      const next = text.trim()
      if (!next) return
      setInputValue(next)
      setPrefilledActionKey(actionKey)
      setPrefilledActionText(next)
      setPrefilledActionMessageId(messageId)
      setPrefillFocusToken((value) => value + 1)
    },
    [setInputValue]
  )

  // Editing, sending, or restoring a draft breaks the "this chip is in the composer" state. The
  // handler above sets inputValue and the key in the same batch, so this only fires when the two
  // really diverge.
  useEffect(() => {
    if (prefilledActionKey === null) return
    if (inputValue === prefilledActionText) return
    setPrefilledActionKey(null)
    setPrefilledActionText('')
    setPrefilledActionMessageId(null)
  }, [inputValue, prefilledActionKey, prefilledActionText])

  useEffect(() => {
    setPrefilledActionKey(null)
    setPrefilledActionText('')
    setPrefilledActionMessageId(null)
  }, [currentTopicId])

  /**
   * Permission approval: while a pending approval exists, the input area yields entirely to the
   * inline approval panel
   */
  const fetchApprovalPending = useCallback(
    (topicId: number) => harnessApi.harness.getApproval(topicId),
    []
  )
  const subscribeApproval = useCallback(
    (listener: (pending: ApprovalRequestView) => void) =>
      harnessApi.harness.onApprovalAsked(listener),
    []
  )
  const { pending: approvalPending, clear: clearApprovalPending } =
    useTopicPending<ApprovalRequestView>({
      currentTopicId,
      fetchPending: fetchApprovalPending,
      subscribe: subscribeApproval
    })
  const [approvalSubmitting, setApprovalSubmitting] = useState(false)
  const handleDecideApproval = useCallback(
    async (decision: ApprovalDecision): Promise<void> => {
      if (!approvalPending || approvalSubmitting) return
      setApprovalSubmitting(true)
      try {
        await harnessApi.harness.decideApproval(approvalPending.requestId, decision)
        clearApprovalPending()
      } catch (err) {
        message.error((err as Error).message)
      } finally {
        setApprovalSubmitting(false)
      }
    },
    [approvalPending, approvalSubmitting, clearApprovalPending, message]
  )

  /**
   * Questions (ask_user_question): inline panel in the input area (no more popup).
   * Sort priority: permission approval > question > regular input. Suggestions no longer
   * occupy the input area: their chips live under the reply.
   * "Switch model and continue" and "plan review" are still handled by their own dedicated
   * popups and are filtered out here.
   */
  const fetchQuestionPending = useCallback(
    (topicId: number) => harnessApi.harness.getQuestion(topicId),
    []
  )
  const subscribeQuestion = useCallback(
    (listener: (pending: PendingQuestionView) => void) =>
      harnessApi.harness.onQuestionAsked(listener),
    []
  )
  const { pending: questionPending, clear: clearQuestionPending } =
    useTopicPending<PendingQuestionView>({
      currentTopicId,
      fetchPending: fetchQuestionPending,
      subscribe: subscribeQuestion,
      accept: (pending) =>
        !pending.questions.some(
          (question) => question.kind === 'model-recovery' || question.kind === 'plan-review'
        )
    })
  const [questionSubmitting, setQuestionSubmitting] = useState(false)
  const handleSubmitQuestion = useCallback(
    async (
      answers: Array<{ id: string; selected: string[]; custom?: string; skipped?: boolean }>
    ): Promise<void> => {
      if (!questionPending || questionSubmitting) return
      setQuestionSubmitting(true)
      try {
        await harnessApi.harness.answerQuestion(questionPending.requestId, answers)
        clearQuestionPending()
      } catch (err) {
        message.error((err as Error).message)
      } finally {
        setQuestionSubmitting(false)
      }
    },
    [questionPending, questionSubmitting, clearQuestionPending, message]
  )
  /**
   * Cancel answering: **does not end the turn**. Collapse the panel first, then have the main
   * process settle the pending question as cancelled so the model receives "user cancelled the
   * answer" and continues; the input area is restored immediately.
   */
  const handleCancelQuestion = useCallback((): void => {
    if (!questionPending) return
    const requestId = questionPending.requestId
    clearQuestionPending()
    void harnessApi.harness.cancelQuestion(requestId).catch((err: unknown) => {
      console.error('Failed to cancel question:', err)
    })
  }, [questionPending, clearQuestionPending])

  // Model readiness check: the app is usable immediately; only the Assistant page depends on
  // model configuration — guide in-page when unconfigured
  const hasModels = providers.length > 0
  const [workspacePath, setWorkspacePath] = useState<string>('')
  /**
   * Page-level review state (pending changes + review actions): the single source for every
   * review surface — explorer/tab badges, the chat segment chip and the diff panel. It lives here
   * instead of in the workspace panel so the counts survive closing the panel (audit X06) and all
   * surfaces share one subscription (audit R01/R04).
   */
  const workspaceChanges = useWorkspaceChanges(workspacePath)
  /**
   * Whether a workspace is configured: null = checking (no guidance shown yet, to avoid flashing)
   */
  const [hasWorkspace, setHasWorkspace] = useState<boolean | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelHasEditor, setPanelHasEditor] = useState(false)
  /**
   * Right terminal panel (persistent terminal). Mutually exclusive with the workspace panel in
   * the **same column**: opening one collapses the other, and both reuse the same draggable
   * panel width so they look consistent.
   */
  const [terminalOpen, setTerminalOpen] = useState(false)
  /** Which terminal group to focus on open / from a chat card (AI monitor vs local PTY) */
  const terminalRequestNonceRef = useRef(0)
  const [terminalRequest, setTerminalRequest] = useState<TerminalPanelRequest | null>(null)
  /**
   * In-app browser panel: mutually exclusive in the same column with terminal/workspace (opened
   * from a start-page choice)
   */
  const [browserOpen, setBrowserOpen] = useState(false)
  /**
   * "Start" panel: tool picker entry (one of the right-column panels, exclusive with
   * workspace/terminal/browser)
   */
  const [startPanelOpen, setStartPanelOpen] = useState(false)
  /**
   * Background subagent conversation currently being viewed (opened from the entry at the
   * right of the top bar).
   *
   * When non-null, the main conversation area switches entirely to that subagent's streaming
   * session view; "back to main agent" resets it to null. The main conversation's
   * messages/streaming state is kept as-is in the Provider, so switching back loses nothing
   * and does not interrupt the main agent.
   */
  const [subagentView, setSubagentView] = useState<{
    topicId: number
    agentId: string
    label: string
  } | null>(null)
  /**
   * Switching topics: subagent sessions are isolated per topic, so changing topics must return to
   * the main conversation
   */
  useEffect(() => {
    setSubagentView(null)
  }, [currentTopicId])

  const handleSelectSubagent = useCallback(
    (agent: SubagentSessionRow): void => {
      if (currentTopicId == null) return
      setSubagentView({ topicId: currentTopicId, agentId: agent.id, label: agent.label })
    },
    [currentTopicId]
  )
  const handleBackToMainAgent = useCallback((): void => setSubagentView(null), [])
  /**
   * Main-conversation "dispatched" card → open that subagent's session view (agentId comes from
   * block.subAgent.subagentId)
   */
  const handleOpenSubagentById = useCallback(
    (agentId: string): void => {
      if (currentTopicId == null || !agentId) return
      setSubagentView({ topicId: currentTopicId, agentId, label: '' })
    },
    [currentTopicId]
  )
  /**
   * Referentially stable bridge object: AssistantMessage's block-level render cache does not see
   * function props (see the subagent-view-bridge comment)
   */
  const subagentViewBridge = useMemo(
    () => ({ openSubagent: handleOpenSubagentById }),
    [handleOpenSubagentById]
  )
  /**
   * Subagent conversation data: the top-bar breadcrumb and the session view share one
   * subscription (each agent is watched only once). When not viewing, null is passed in, the
   * hook returns empty state, and no IPC is issued.
   */
  const subagentConversation = useSubagentConversation(
    subagentView?.topicId ?? null,
    subagentView?.agentId ?? null
  )
  /**
   * Bottom anchor for the subagent conversation message area (separate ref from the main
   * conversation; the ConversationPane instance is reused when the target switches)
   */
  const subagentMessagesEndRef = useRef<HTMLDivElement | null>(null)
  /** Subagent conversations are read-only: edit/delete/branch/pagination are all no-ops */
  const subagentNoop = useCallback((): void => {}, [])
  const subagentNoopAsync = useCallback(async (): Promise<void> => {}, [])
  /**
   * While viewing a subagent conversation, Esc returns to the main agent (not intercepted inside
   * the input, to preserve IME/cancel semantics)
   */
  useEffect(() => {
    if (!subagentView) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      const target = document.activeElement
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')
      ) {
        return
      }
      handleBackToMainAgent()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleBackToMainAgent, subagentView])
  /**
   * Imperative handle to the right workspace panel (tool card click → open file / reveal directory
   * / result detail tab)
   */
  const workspacePanelRef = useRef<WorkspacePanelHandle>(null)

  const checkWorkspace = useCallback(async (): Promise<boolean> => {
    try {
      const settings = await window.api.systemSettings.getAll()
      const wsPath = settings.harness?.workspacePath || ''
      setWorkspacePath(wsPath)
      const ok = Boolean(settings.harness?.activeWorkspaceId)
      setHasWorkspace(ok)
      return ok
    } catch {
      setHasWorkspace(false)
      return false
    }
  }, [])

  useEffect(() => {
    checkWorkspace().then()
  }, [checkWorkspace])

  // Guidance action: pick a directory to create and activate a workspace (same flow as "new
  // workspace" in the sidebar)
  const handleWorkspaceSetup = useCallback(async (): Promise<void> => {
    try {
      const dir = await harnessApi.harness.selectWorkspace()
      if (!dir) return
      const name =
        dir
          .replace(/[/\\]$/, '')
          .split(/[/\\]/)
          .pop() || t('harness.sidebar.defaultWorkspaceName')
      const id = await harnessApi.harness.createWorkspace(name, dir)
      await window.api.systemSettings.update({
        harness: {
          workspacePath: dir,
          activeWorkspaceId: id
        } as Parameters<typeof window.api.systemSettings.update>[0]['harness']
      })
      setWorkspacePath(dir)
      setHasWorkspace(true)
      window.dispatchEvent(new CustomEvent('workspace-changed', { detail: { workspaceId: id } }))
      // The conversation list is refetched centrally by the Provider's `workspace-changed`
      // subscription (see useHarnessHandlers); fetching again here would just add a DB query
    } catch (err) {
      console.error('Failed to setup workspace:', err)
    }
  }, [t])

  /**
   * Refresh the workspace path after a workspace switch (explorer root / virtual path mapping).
   *
   * The conversation list is **not** fetched here: that subscription moved to the Provider
   * (`useHarnessHandlers`), because most workspace-switch entry points are on `/plugins` and
   * the persistent sidebar — when this page is not mounted the event would be missed and the
   * list would stay on the previous workspace while the sidebar keeps showing the loading
   * skeleton.
   */
  const handleWorkspaceChange = useCallback(async () => {
    await checkWorkspace()
  }, [checkWorkspace])

  // Global workspace switch: this page only re-reads the workspace path (explorer root / virtual
  // path mapping); the conversation list is handled by the Provider's subscription of the same
  // name, see useHarnessHandlers.
  // No longer also calls handleNewHarness() — when opening a conversation under another
  // workspace that step clears and re-sets the just-selected conversation, causing the list and
  // selection highlight to flicker; entry points that need a blank welcome state (new
  // conversation / new workspace / delete workspace) call onNewHarness() explicitly from the
  // sidebar.
  const handleWorkspaceChangedRef = useRef<() => void>(() => {})
  useEffect(() => {
    handleWorkspaceChangedRef.current = () => {
      handleWorkspaceChange().then()
    }
  })
  useEffect(() => {
    const onWorkspaceChanged = (): void => {
      handleWorkspaceChangedRef.current()
    }
    window.addEventListener('workspace-changed', onWorkspaceChanged)
    return () => window.removeEventListener('workspace-changed', onWorkspaceChanged)
  }, [])

  /**
   * Virtual path → real workspace path.
   *
   * Paths in tool cards are virtual ('/' mounts the AI workspace, '/memories/' mounts the
   * memories directory). The explorer only accepts real absolute paths, so only the workspace
   * mount can be mapped; the memories mount returns null and such files are opened by the panel
   * in a read-only tab (mount resolution in the main process enforces boundary checks).
   */
  const toRealPath = useCallback(
    (virtualPath: string): string | null => {
      if (!workspacePath) return null
      const normalized = virtualPath.replace(/\\/g, '/')
      if (normalized === '/memories' || normalized.startsWith('/memories/')) return null
      const segments = normalized.replace(/^\/+/, '').split('/').filter(Boolean)
      const root = workspacePath.replace(/[\\/]+$/, '')
      if (segments.length === 0) return root
      const sep = workspacePath.includes('\\') ? '\\' : '/'
      return `${root}${sep}${segments.join(sep)}`
    },
    [workspacePath]
  )

  /**
   * Stash the action while the panel is not yet mounted (first card click from the closed state)
   * and run it once mounted
   */
  const pendingPanelActionRef = useRef<((handle: WorkspacePanelHandle) => void) | null>(null)
  const runOnPanel = useCallback((action: (handle: WorkspacePanelHandle) => void): void => {
    const handle = workspacePanelRef.current
    if (handle) action(handle)
    else pendingPanelActionRef.current = action
    setTerminalOpen(false)
    setBrowserOpen(false)
    setPanelOpen(true)
  }, [])
  useEffect(() => {
    if (!panelOpen) return
    const action = pendingPanelActionRef.current
    const handle = workspacePanelRef.current
    if (!action || !handle) return
    pendingPanelActionRef.current = null
    action(handle)
  }, [panelOpen, panelHasEditor])

  /**
   * Newest pending change of a real path (the one "open review" selects by default).
   *
   * Reads through a ref so the bridge object below stays referentially stable: the chat's cached
   * render blocks must not be invalidated by every pending-list refresh (see the note on
   * AssistantMessage's block-level render cache in contexts/harness/subagent-view-bridge.ts).
   */
  const pendingByPathRef = useRef(workspaceChanges.pendingByPath)
  pendingByPathRef.current = workspaceChanges.pendingByPath
  const newestPendingChangeFor = useCallback((realPath: string): { id: number } | null => {
    if (!realPath) return null
    const key = normalizeWorkspacePathKey(realPath)
    for (const [path, list] of pendingByPathRef.current) {
      if (normalizeWorkspacePathKey(path) !== key) continue
      const newest = list.length > 0 ? list[list.length - 1] : null
      return newest ? { id: newest.id } : null
    }
    return null
  }, [])

  /**
   * Unified "open review" entry: used by the chat segment chip (`onOpenChangedFile`), the
   * schedules artifact handoff and the workspace bridge's `openChange`.
   *
   * It fixes the audit X02 integration bug where a virtual path was handed to the panel as if it
   * were a real path: the mapping happens here once, the newest pending change is selected, and
   * the right panel is opened. Files without pending changes keep the old behaviour (open in the
   * editor; read-only for memory-mount files).
   */
  const openChangeReview = useCallback(
    (virtualOrRealPath: string): void => {
      const { realPath, virtualPath } = resolveReviewPath(
        virtualOrRealPath,
        workspacePath,
        toRealPath,
        window.api.platform
      )
      if (!realPath) {
        // Memory mount / unmappable path: no change review, open the read-only tab
        if (virtualPath) {
          runOnPanel((handle) => handle.openVirtualFile(virtualPath, null))
        }
        return
      }
      const newest = newestPendingChangeFor(realPath)
      if (newest) {
        runOnPanel((handle) => handle.openChange(realPath, newest.id))
        return
      }
      // No pending change: normal open. When the caller passed a real path it is converted back to
      // the virtual form the mount resolver understands
      if (virtualPath) {
        runOnPanel((handle) => handle.openVirtualFile(virtualPath, realPath))
        return
      }
      runOnPanel((handle) => handle.openChange(realPath, null))
    },
    [newestPendingChangeFor, runOnPanel, toRealPath, workspacePath]
  )

  /**
   * Cross-page file open (schedules → run detail → "open artifact"): the conversation has already
   * been selected by the schedules page; this page only needs to open the file once its workspace
   * panel is ready (runOnPanel defers the action until the handle exists). The handoff stores the
   * **virtual** path; `openChangeReview` maps it to the real path (the old code passed it as the
   * real path too, so schedule artifacts opened a tab keyed by a virtual path — audit X02).
   */
  useEffect(() => {
    // Wait until the workspace is known: mapping a virtual path to a real one needs the root, and
    // the one-shot request must not be consumed while the page is still checking settings
    if (!workspacePath) return
    const file = consumePendingFile()
    if (!file) return
    openChangeReview(file)
  }, [openChangeReview, workspacePath])

  /** Terminal panel toggle: mutually exclusive with workspace/browser/start panels */
  const toggleTerminalPanel = useCallback((): void => {
    setTerminalOpen((prev) => {
      const next = !prev
      if (next) {
        setPanelOpen(false)
        setBrowserOpen(false)
        setStartPanelOpen(false)
      }
      return next
    })
  }, [])

  /**
   * Whether any panel is already open on the right (start/workspace/terminal/browser).
   * The top bar has a single button: with a panel open it collapses everything; without one it
   * opens "Start".
   */
  const anyPanelOpen = panelOpen || terminalOpen || browserOpen || startPanelOpen

  /** Collapse every right-column panel (start / workspace / terminal / browser) */
  const collapseRightPanels = useCallback((): void => {
    setPanelOpen(false)
    setTerminalOpen(false)
    setBrowserOpen(false)
    setStartPanelOpen(false)
  }, [])

  /** Top-bar button: collapse all right panels / open the start panel */
  const toggleStartPanel = useCallback((): void => {
    if (anyPanelOpen) {
      // The workspace panel owns the open tabs: closing it drops them, so ask it to confirm first
      // when any tab has unsaved edits
      const handle = panelOpen ? workspacePanelRef.current : null
      if (handle) handle.requestClose(collapseRightPanels)
      else collapseRightPanels()
      return
    }
    setStartPanelOpen(true)
  }, [anyPanelOpen, panelOpen, collapseRightPanels])

  /**
   * Tool picked on the start page: collapse the start page and open the matching right-column panel
   */
  const handleStartSelect = useCallback((kind: StartToolKind): void => {
    setStartPanelOpen(false)
    if (kind === 'terminal') {
      setTerminalOpen(true)
      setPanelOpen(false)
      setBrowserOpen(false)
      setTerminalRequest({
        scope: 'local',
        nonce: (terminalRequestNonceRef.current += 1)
      })
    } else if (kind === 'browser') {
      setBrowserOpen(true)
      setPanelOpen(false)
      setTerminalOpen(false)
    } else {
      setPanelOpen(true)
      setTerminalOpen(false)
      setBrowserOpen(false)
    }
  }, [])

  /**
   * Bridge from tool cards → right workspace panel (see contexts/WorkspaceBridgeContext).
   * Click behavior is dispatched by tool semantics: file tools open the real file, ls reveals a
   * directory, everything else opens a result detail tab.
   */
  const workspaceBridge = useMemo<WorkspaceBridge>(
    () => ({
      openFile: (virtualPath) => {
        runOnPanel((handle) => handle.openVirtualFile(virtualPath, toRealPath(virtualPath)))
      },
      // Single review entry (segment chip / schedules / chat cards that prefer diff over edit):
      // maps virtual → real, selects the newest pending change and opens the diff panel
      openChange: (virtualPath) => {
        openChangeReview(virtualPath)
      },
      revealPath: (virtualPath) => {
        const realPath = toRealPath(virtualPath)
        if (!realPath) return false
        runOnPanel((handle) => handle.revealPath(realPath))
        return true
      },
      openToolDetail: (request: ToolDetailRequest) => {
        runOnPanel((handle) => handle.openToolDetail(request))
      },
      openTerminal: (sessionId) => {
        setTerminalOpen(true)
        setPanelOpen(false)
        setBrowserOpen(false)
        setStartPanelOpen(false)
        setTerminalRequest({
          scope: 'ai',
          ...(sessionId ? { sessionId } : {}),
          nonce: (terminalRequestNonceRef.current += 1)
        })
      }
    }),
    [runOnPanel, toRealPath, openChangeReview]
  )

  const scrollbarThumbColor = isDarkMode ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'
  const scrollbarThumbHoverColor = isDarkMode ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.3)'
  const inputScrollbarThumbColor = isDarkMode ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'
  const inputScrollbarThumbHoverColor = isDarkMode ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.2)'
  /**
   * Context window of the current model: the input footer's usage ring uses it to compute a
   * percentage.
   *
   * The only source is the provider profile's `metadata.context_window` (can be entered manually
   * in settings or inherited from the model profile); if unset it returns null and the footer
   * shows only tokens and cache hits, drawing no ring — the window size is never guessed.
   */
  const modelContextWindow = useMemo(() => {
    const provider = providers.find((item) => item.id === selectedProviderId)
    const contextWindow = provider?.metadata?.context_window
    return typeof contextWindow === 'number' && contextWindow > 0 ? contextWindow : null
  }, [providers, selectedProviderId])
  /**
   * Blank conversation (no messages yet): treat "welcome text + input" as one group and center
   * it vertically.
   *
   * Per the user request on 2026-11-19 ("the chat input should be vertically centered like the
   * tagline"), in an empty conversation the input is no longer pinned to the bottom but sits
   * centered as part of the opening screen with the welcome tagline; after the first message it
   * switches back to the regular "message list + bottom input" layout automatically.
   */
  const isWelcomeMode = messages.length === 0
  /**
   * Welcome mascot (the fox above the input).
   *
   * It stays on the blank welcome screen **while the user types** (user request 2026-11-30: "do not
   * move the mascot away while typing"); typing instead animates the two red strokes above its
   * head. It only ducks away when something occupies the composer slot above the input — the goal
   * card, plan tray, task card, queue dock, `/` or `@` palette — because that content covers it
   * (user: "unless a command is open, the content above blocks it"). Conversation content hides it
   * via `isWelcomeMode`.
   */
  const showWelcomeMascot = isWelcomeMode && !composerTopHasContent
  /**
   * Enter goal compose mode: put the goal text into the bottom input (no extra input control is
   * created). This also works in a blank session: the topic is created when the goal is submitted,
   * not when the compose row is opened, so cancelling with Esc leaves no empty conversation.
   *
   * `prefill` is the text the caller wants in the composer (the `/goal` draft, the saved objective
   * when editing); `restoreTo` is what Esc puts back afterwards. Both are explicit because the
   * composer is about to be rewritten: reading the current value here would either be stale (the
   * `/` command clears its own prefix in the same tick) or would restore text the user did not type.
   */
  const goalComposeRestoreRef = useRef('')
  const beginGoalCompose = useCallback(
    async (prefill?: string, restoreTo?: string): Promise<void> => {
      if (planReviewPending) return
      // The composer becomes a goal editor: a quote selected for a chat question does not belong
      // to the goal text, and keeping it would attach it to whatever is sent after cancelling.
      handleClearQuotes()
      // Keep the pre-compose composer content so Esc does not delete a draft the user already wrote
      goalComposeRestoreRef.current = restoreTo ?? composerInputValueRef.current
      // Read the goal regardless of prefill: the round limit must come from the saved value
      // (empty when new = default). A blank session has no topic and therefore no goal yet.
      const goal =
        currentTopicId == null
          ? null
          : await harnessApi.harness.getGoal(currentTopicId).catch(() => null)
      const text = prefill ?? goal?.objective ?? ''
      setGoalRoundsLimit(goal?.maxGoalRounds ?? null)
      setInputValue(text)
      setGoalCompose(true)
    },
    [currentTopicId, handleClearQuotes, planReviewPending, setInputValue]
  )

  const cancelGoalCompose = useCallback((): void => {
    setGoalCompose(false)
    setGoalRoundsLimit(null)
    // Esc cancels goal editing, not the user's message: put back what the composer held before
    setInputValue(goalComposeRestoreRef.current)
    goalComposeRestoreRef.current = ''
  }, [setInputValue])

  /**
   * `/plan` entry. A blank session has no topic to store the flag on, so materialize the topic
   * first (and set plan mode before switching the UI to it); otherwise just bump the tray signal.
   */
  const handlePlanCommand = useCallback(async (): Promise<void> => {
    if (currentTopicId == null) {
      const topicId = await handleEnsureTopic(t('harness.planMode.badge'), { planMode: true })
      if (topicId == null) message.error(t('harness.planMode.switchFailed'))
      return
    }
    setPlanToggleSignal((value) => value + 1)
  }, [currentTopicId, handleEnsureTopic, message, t])

  /**
   * Enter in goal compose mode: write to the GoalStore first, then send the raw input text as the
   * execution instruction
   */
  const submitGoalFromInput = useCallback(async (): Promise<void> => {
    const text = inputValue.trim()
    if (!text) return
    // A blank session has no topic yet: create it now with the goal text as the title, so the
    // sidebar shows a meaningful row and no empty conversation is left behind if Esc is pressed.
    const topicId = currentTopicId ?? (await handleEnsureTopic(text.slice(0, 50)))
    if (topicId == null) {
      message.error(t('harness.goalInline.saveFailed'))
      return
    }
    const existing = await harnessApi.harness.getGoal(topicId).catch(() => null)
    // Round limit: include it when filled in; empty = leave unchanged (backend default 256 when
    // creating)
    const rounds = goalRoundsLimit ?? undefined
    const result =
      existing && existing.phase !== 'complete'
        ? await harnessApi.harness.updateGoal({
            topicId,
            action: 'edit',
            objective: text,
            maxGoalRounds: rounds
          })
        : await harnessApi.harness.createGoal({
            topicId,
            objective: text,
            maxGoalRounds: rounds
          })
    if (!result.ok) {
      message.error(result.error ?? t('harness.goalInline.saveFailed'))
      return
    }
    // Arm/resume (non-plan mode) is handled by handleStartGoal: it must not arm the goal while
    // plan mode is active, because the plan must be approved first.
    setGoalCompose(false)
    setGoalRoundsLimit(null)
    setInputValue('')
    await handleStartGoal(text)
  }, [
    currentTopicId,
    goalRoundsLimit,
    handleEnsureTopic,
    handleStartGoal,
    inputValue,
    message,
    setInputValue,
    t
  ])

  /**
   * Pause the goal from the composer: persists `paused` and aborts this conversation's round.
   * Other conversations are untouched (the abort is scoped by topic).
   */
  const pauseGoalRun = useCallback(async (): Promise<void> => {
    if (currentTopicId == null) return
    try {
      const result = await harnessApi.harness.pauseGoal(currentTopicId)
      if (!result.ok) {
        message.error(result.error ?? t('harness.goalInline.actionFailed'))
        return
      }
      if (result.goal) setCurrentGoal(result.goal)
    } catch (err) {
      message.error(t('harness.goalInline.actionFailed') + (err as Error).message)
    }
  }, [currentTopicId, message, t])

  /** Start/resume the goal from the composer and dispatch its next automatic round */
  const startGoalRun = useCallback(async (): Promise<void> => {
    if (currentTopicId == null) return
    try {
      const result = await harnessApi.harness.startGoal(currentTopicId)
      if (!result.ok) {
        message.error(result.error ?? t('harness.goalInline.actionFailed'))
        return
      }
      if (result.goal) setCurrentGoal(result.goal)
      if (result.reason === 'plan-mode') {
        // Plan mode blocks autonomous rounds, but the explicit "start goal" click must not become
        // a dead button: start a normal turn that asks the model to produce the plan. The goal
        // stays paused; the plan tray resumes it after approval.
        const objective = currentGoal?.objective ?? result.goal?.objective ?? ''
        if (objective) {
          await handleStartGoal(objective)
        } else {
          message.info(t('harness.goalInline.planModePaused'))
        }
      } else if (result.running) {
        message.info(t('harness.goalInline.startQueued'))
      }
    } catch (err) {
      message.error(t('harness.goalInline.actionFailed') + (err as Error).message)
    }
  }, [currentGoal, currentTopicId, handleStartGoal, message, t])

  /** Close (delete) the goal; the card shows the returned error itself */
  const clearCurrentGoal = useCallback(async (): Promise<{
    ok: boolean
    error?: string
  }> => {
    if (currentTopicId == null) return { ok: false, error: 'goal-missing' }
    try {
      const result = await harnessApi.harness.clearGoal(currentTopicId)
      if (result.ok) setCurrentGoal(null)
      return result
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  }, [currentTopicId])

  /**
   * Mark the goal complete from the goal bar's edit row (user request 2026-12-13): the same goal
   * update IPC the model's `update_goal` tool uses (`action: 'complete'`), so the phase machine stays
   * the single source of truth. The record is kept and automatic continuation stops; the editor is
   * closed on success because the finished goal leaves the composer stack.
   */
  const completeCurrentGoal = useCallback(async (): Promise<{
    ok: boolean
    error?: string
  }> => {
    if (currentTopicId == null) return { ok: false, error: 'goal-missing' }
    try {
      const result = await harnessApi.harness.updateGoal({
        topicId: currentTopicId,
        action: 'complete'
      })
      if (!result.ok) return result
      setCurrentGoal(result.goal ?? null)
      // If the bar was in edit mode, leave the editor and put back what the composer held before it
      // opened. Outside edit mode the composer holds the user's own draft, which must survive.
      if (goalCompose) cancelGoalCompose()
      return result
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  }, [cancelGoalCompose, currentTopicId, goalCompose])

  /**
   * Sending while the goal is paused / disarmed starts it again.
   *
   * The user's message runs as a normal turn; because the goal is armed by the time that turn
   * ends, the driver continues automatically from there. When a turn is still unwinding from the
   * pause, the message is queued and the main process continues it once that turn settles.
   */
  const ensureGoalWillContinueAfterSend = useCallback(async (): Promise<void> => {
    if (currentTopicId == null || currentGoal == null) return
    if (currentGoal.phase === 'complete') return
    if (currentGoal.phase === 'active' && currentGoal.activation === 'armed') return
    // Plan mode: do not arm the goal before its plan is approved. The message itself still runs as
    // a normal planning turn; the plan tray resumes the goal on approval.
    const planActive =
      (await harnessApi.harness.getPlanMode(currentTopicId).catch(() => null))?.active ?? false
    if (planActive) return
    try {
      const result = await harnessApi.harness.updateGoal({
        topicId: currentTopicId,
        action: 'resume'
      })
      if (result.ok && result.goal) setCurrentGoal(result.goal)
    } catch (err) {
      // Starting the goal is best effort here: the message itself must still be sent.
      console.warn('[Harness] Failed to resume the goal before sending:', err)
    }
  }, [currentGoal, currentTopicId])

  /**
   * Live serializer of the composer document, in document order.
   *
   * Sending must use the editor's own order (quotes inline) instead of re-composing from the typed
   * text + pending list, which hoisted every quote to the start and made the sent message differ
   * from the draft. `HarnessInput` assigns the function; the page passes the result to `handleSend`.
   */
  const composerComposeRef = useRef<(() => ComposerSendPayload) | null>(null)
  /** Synchronous composer clear supplied by HarnessInput (see its prop documentation) */
  const composerClearRef = useRef<(() => void) | null>(null)

  /** Send entry for the input in goal compose mode (shared by Enter and the send button) */
  const handleComposerSend = useCallback((): void => {
    if (planReviewPending) return
    if (goalCompose) {
      void submitGoalFromInput()
      return
    }
    const payload = composerComposeRef.current?.()
    // Clear before the async send: the editor's last keystroke can otherwise re-populate the box
    // after the send and leave the text + file chips behind (user report 2026-12-12).
    composerClearRef.current?.()
    const composed = payload?.content ?? ''
    void ensureGoalWillContinueAfterSend().finally(() => void handleSend(composed, payload?.draftText))
  }, [
    ensureGoalWillContinueAfterSend,
    goalCompose,
    handleSend,
    planReviewPending,
    submitGoalFromInput
  ])

  /**
   * "Quote text" on a conversation selection: the hook stores the quote, then the composer takes
   * the focus so the user can type the accompanying question without an extra click.
   */
  const handleQuoteFromMessage = useCallback(
    (text: string): void => {
      handleQuoteSelection(text)
      focusComposer()
    },
    [focusComposer, handleQuoteSelection]
  )

  /**
   * "Quote selection" in the workspace file editor: the quote carries the file address and the
   * selected line range, so the model receives both with the excerpt.
   */
  const handleQuoteFromEditor = useCallback(
    (quote: QuoteDraft): void => {
      handleQuoteSelection(quote)
      focusComposer()
    },
    [focusComposer, handleQuoteSelection]
  )

  const handleComposerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (planReviewPending) return
      if (goalCompose) {
        if (event.key === 'Escape') {
          event.preventDefault()
          cancelGoalCompose()
          return
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          void submitGoalFromInput()
          return
        }
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        handleComposerSend()
        return
      }
      handleKeyDown(event)
    },
    [
      cancelGoalCompose,
      handleComposerSend,
      goalCompose,
      handleKeyDown,
      planReviewPending,
      submitGoalFromInput
    ]
  )

  // Goal compose mode: exits when the topic changes; global Esc listener (HarnessInput only
  // calls back on Enter)
  useEffect(() => {
    if (!goalCompose) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      cancelGoalCompose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [cancelGoalCompose, goalCompose])

  useEffect(() => {
    if (!goalCompose) return
    const timer = window.setTimeout(() => {
      const editor = textareaRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')
      editor?.focus()
    }, 40)
    return () => window.clearTimeout(timer)
  }, [goalCompose, textareaRef])

  useEffect(() => {
    setGoalCompose(false)
  }, [currentTopicId])

  useEffect(() => {
    if (!planReviewPending || !goalCompose) return
    setGoalCompose(false)
    setInputValue('')
  }, [goalCompose, planReviewPending, setInputValue])

  /**
   * Input area: the main conversation and subagents share the same ConversationFooter shell; only
   * the inner controls differ
   */
  const inputArea = approvalPending ? (
    <ConversationFooter
      welcome={false}
      colorBgContainer={colorBgContainer}
      colorBorderSecondary={colorBorderSecondary}
    >
      <PermissionApprovalPanel
        pending={approvalPending}
        submitting={approvalSubmitting}
        onDecide={handleDecideApproval}
      />
    </ConversationFooter>
  ) : questionPending ? (
    /* Inline question panel: no separate window anymore; cancelling does not end the turn */
    <ConversationFooter
      welcome={false}
      colorBgContainer={colorBgContainer}
      colorBorderSecondary={colorBorderSecondary}
    >
      <AskQuestionPanel
        key={questionPending.requestId}
        pending={questionPending}
        submitting={questionSubmitting}
        onSubmit={(answers) => void handleSubmitQuestion(answers)}
        onCancel={handleCancelQuestion}
      />
    </ConversationFooter>
  ) : (
    <ConversationFooter
      welcome={isWelcomeMode}
      colorBgContainer={colorBgContainer}
      colorBorderSecondary={colorBorderSecondary}
      onTopContentChange={handleComposerTopContentChange}
      top={
        <>
          {/* Slot for the `/` palette: first row of the input stack, above the topic cards */}
          <div ref={setSlashMenuHost} />
          <InlinePlanTray
            currentTopicId={currentTopicId}
            toggleSignal={planToggleSignal}
            onCancelTurn={handleStop}
            onReviewPendingChange={setPlanReviewPending}
            isDarkMode={isDarkMode}
          />
          <InlineGoalCard
            goal={currentGoal}
            selected={goalCompose}
            disabled={planReviewPending}
            onClearGoal={clearCurrentGoal}
            /* The bar's only edit affordance: reopen the objective in the composer, the same flow
               `/goal` starts (user requirement 2026-12-12: edit + close, no overflow menu) */
            onEditGoal={() => void beginGoalCompose()}
            /* Complete is the check icon between edit and close (user request 2026-12-13) */
            onCompleteGoal={completeCurrentGoal}
            /* The compose controls (Enter/Esc hint, rounds limit) live in the goal card, not in the
               chat input (user request 2026-11-30) */
            roundsLimit={goalRoundsLimit}
            onRoundsLimitChange={setGoalRoundsLimit}
          />
          <TaskProgressCard currentTopicId={currentTopicId} />
          <QueueDock
            queue={queuedMessages}
            running={isLoading}
            steeredNotice={steeredNotice}
            colorBorderSecondary={colorBorderSecondary}
            colorText={colorText}
            colorTextSecondary={colorTextSecondary}
            colorTextTertiary={colorTextTertiary}
            colorFillAlter={colorFillAlter}
            onRemove={handleRemoveQueued}
            onUpdate={handleUpdateQueued}
            onSteer={handleSteerQueued}
          />
        </>
      }
    >
      <HarnessInput
        inputValue={inputValue}
        onInputChange={handleComposerInputChange}
        pendingQuotes={pendingQuotes}
        onRemoveQuote={handleRemoveQuote}
        sendContentRef={composerComposeRef}
        clearContentRef={composerClearRef}
        focusInputToken={focusInputToken}
        prefillFocusToken={prefillFocusToken}
        prefillNotice={prefilledActionKey ? t('harness.suggestions.prefillNotice') : null}
        textareaRef={textareaRef}
        inputHistoryRef={inputHistoryRef}
        attachments={attachments}
        onAttachmentsChange={setAttachments}
        isLoading={isLoading}
        selectedProviderId={selectedProviderId}
        onSelectProvider={handleSelectProvider}
        groupedProviderOptions={groupedProviderOptions}
        modelSupportsTools={modelSupportsTools}
        modelSupportsVision={modelSupportsVision}
        currentTopicId={currentTopicId}
        sessionResetToken={sessionResetToken}
        /* The assistant mascot is welcome-page decoration only: any content (messages, a composer
           card, a draft) removes it so it never sits on top of real content */
        showMascot={showWelcomeMascot}
        modelContextWindow={modelContextWindow}
        isDarkMode={isDarkMode}
        colorBgLayout={colorBgLayout}
        colorBorder={colorBorder}
        colorText={colorText}
        colorBorderSecondary={colorBorderSecondary}
        onSend={handleComposerSend}
        onStop={handleStop}
        goal={currentGoal}
        planActive={planActive}
        planReviewPending={planReviewPending}
        onPauseGoal={() => void pauseGoalRun()}
        onStartGoal={() => void startGoalRun()}
        onKeyDown={handleComposerKeyDown}
        placeholder={goalCompose ? t('harness.goalInline.composePlaceholder') : undefined}
        goalCompose={goalCompose}
        locked={planReviewPending}
        onGoalCommand={(draft) => void beginGoalCompose(draft || undefined, draft)}
        onPlanCommand={() => void handlePlanCommand()}
        slashMenuHost={slashMenuHost}
        /* `@` file picker: the workspace path selects which file index the composer loads */
        workspacePath={workspacePath}
        agentSelection={agentSelection}
        onAgentSelectionChange={setAgentSelection}
        pendingTeamMode={pendingTeamMode}
        onPendingTeamModeChange={setPendingTeamMode}
        pendingPermissionMode={pendingPermissionMode}
        onPendingPermissionModeChange={setPendingPermissionMode}
      />
    </ConversationFooter>
  )

  // Actual available width of the conversation area (main content width); panel max width is
  // derived from it
  const layoutRef = useRef<HTMLDivElement>(null)
  const [layoutWidth, setLayoutWidth] = useState(0)

  useEffect(() => {
    const el = layoutRef.current
    if (!el) return
    const update = (): void => setLayoutWidth(el.clientWidth)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Right panel (workspace editor or persistent terminal)
  const [panelWidth, setPanelWidth] = useState(() =>
    Math.max(500, Math.floor(window.innerWidth * 0.4))
  )

  /**
   * Minimum readable width for terminal/browser panels (the workspace panel is only 220 when no
   * file is open)
   */
  const TERMINAL_PANEL_MIN_WIDTH = 360
  /**
   * Workspace / terminal / browser occupy the same column: unified width limits so switching panels
   * does not jump
   */
  const workspaceMinWidth = panelMinWidthFor(panelHasEditor)
  // A visible file editor keeps its readable minimum even while the panel is open; the terminal's
  // 360px minimum applies to the other right-hand panels. Using only the terminal minimum here
  // let the editor collapse to ~230px when the window was small (reported as "too narrow").
  const panelMinWidth = panelHasEditor
    ? Math.max(TERMINAL_PANEL_MIN_WIDTH, workspaceMinWidth)
    : anyPanelOpen
      ? TERMINAL_PANEL_MIN_WIDTH
      : workspaceMinWidth
  /*
   * Panel max width: the smaller of the ratio cap (relaxed from 45% to 65% on large screens) and
   * "conversation keeps at least MAIN_MIN_WIDTH". The terminal panel uses the "has editor" tier,
   * otherwise the workspace panel's 220px no-file cap would clamp it. The width policy and all
   * constants live together in utils/panelLayout.ts — <main>'s minWidth uses the same constants,
   * so they are no longer written twice (the old 410/420 drift clipped 10px off the panel).
   */
  const panelMaxWidth = computePanelMaxWidth({
    layoutWidth,
    hasEditor: anyPanelOpen ? true : panelHasEditor,
    sidebarOpen: false,
    sidebarWidth: 0
  })

  // Panel width policy: auto-expand/shrink when an editor opens/closes; a window/layout resize
  // scales the panel so the file editor follows the window instead of keeping its old pixel width
  const prevHasEditorRef = useRef(panelHasEditor)
  /** Previous layout width, used to turn a window resize into a proportional panel resize */
  const prevLayoutWidthRef = useRef(layoutWidth)
  useEffect(() => {
    const previousLayoutWidth = prevLayoutWidthRef.current
    prevLayoutWidthRef.current = layoutWidth
    if (
      anyPanelOpen &&
      previousLayoutWidth > 0 &&
      layoutWidth > 0 &&
      previousLayoutWidth !== layoutWidth
    ) {
      // Follow the window: keep the panel's share of the layout (works for both the auto-opened
      // width and a width the user dragged to), clamped into the new valid range.
      setPanelWidth((prev) =>
        clampWidth(
          scalePanelWidthForLayout(prev, previousLayoutWidth, layoutWidth),
          panelMinWidth,
          panelMaxWidth
        )
      )
      return
    }
    // Opening/closing a file changes the panel's target width even while the panel is already
    // open. This used to be unreachable (`anyPanelOpen` returned first), so the editor opened from
    // the explorer stayed at the narrow "tree only" width — the reported "editor is too narrow"
    // bug. The editor now gets PANEL_AUTO_OPEN_RATIO of the window; closing it shrinks back.
    if (panelHasEditor !== prevHasEditorRef.current) {
      prevHasEditorRef.current = panelHasEditor
      setPanelWidth(
        panelHasEditor
          ? clampWidth(autoOpenPanelWidth(layoutWidth, panelMaxWidth), panelMinWidth, panelMaxWidth)
          : PANEL_MIN_WITHOUT_EDITOR
      )
      return
    }
    // When any right panel opens, width is handled by the unified open effect below: all three
    // panels share one width and do not jump with content
    if (anyPanelOpen) {
      setPanelWidth((prev) => clampWidth(prev, panelMinWidth, panelMaxWidth))
      return
    }
    setPanelWidth((prev) => clampWidth(prev, panelMinWidth, panelMaxWidth))
  }, [anyPanelOpen, panelHasEditor, layoutWidth, panelMinWidth, panelMaxWidth])

  // Give a readable default width when any panel opens; all three panels then keep that width
  // (unified)
  const prevAnyPanelOpenRef = useRef(anyPanelOpen)
  useEffect(() => {
    if (anyPanelOpen === prevAnyPanelOpenRef.current) return
    prevAnyPanelOpenRef.current = anyPanelOpen
    if (!anyPanelOpen) return
    setPanelWidth((prev) => {
      // If a file is already open when the panel appears (e.g. opened from a chat review entry),
      // give the editor its full share immediately instead of the tree-only width.
      const target = panelHasEditor
        ? autoOpenPanelWidth(layoutWidth, panelMaxWidth)
        : Math.max(prev, Math.max(TERMINAL_PANEL_MIN_WIDTH, 420))
      return clampWidth(target, panelMinWidth, panelMaxWidth)
    })
  }, [anyPanelOpen, panelHasEditor, layoutWidth, panelMaxWidth, panelMinWidth])

  const panelDraggingRef = useRef(false)

  const handlePanelResizerMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      panelDraggingRef.current = true
      const startX = e.clientX
      const startWidth = panelWidth

      const handleMouseMove = (ev: MouseEvent): void => {
        if (!panelDraggingRef.current) return
        const newWidth = clampWidth(
          startWidth - (ev.clientX - startX),
          panelMinWidth,
          panelMaxWidth
        )
        setPanelWidth(newWidth)
      }

      const handleMouseUp = (): void => {
        panelDraggingRef.current = false
        document.removeEventListener('mousemove', handleMouseMove)
        document.removeEventListener('mouseup', handleMouseUp)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }

      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      document.addEventListener('mousemove', handleMouseMove)
      document.addEventListener('mouseup', handleMouseUp)
    },
    [panelWidth, panelMinWidth, panelMaxWidth]
  )

  return (
    <SubagentViewContext.Provider value={subagentViewBridge}>
      <WorkspaceBridgeContext.Provider value={workspaceBridge}>
        <div className="h-full flex-1">
          <style>{`
        .harness-scrollbar::-webkit-scrollbar { width: 6px; height: 6px; }
        .harness-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .harness-scrollbar::-webkit-scrollbar-thumb {
          background: ${scrollbarThumbColor};
          border-radius: 4px;
          transition: background 0.2s;
        }
        .harness-scrollbar::-webkit-scrollbar-thumb:hover { background: ${scrollbarThumbHoverColor}; }
        .harness-scrollbar {
          scrollbar-width: thin;
          scrollbar-color: ${scrollbarThumbColor} transparent;
        }
        .input-scrollbar textarea::-webkit-scrollbar { width: 4px; }
        .input-scrollbar textarea::-webkit-scrollbar-track { background: transparent; }
        .input-scrollbar textarea::-webkit-scrollbar-thumb {
          background: ${inputScrollbarThumbColor};
          border-radius: 2px;
          transition: background 0.2s;
        }
        .input-scrollbar textarea::-webkit-scrollbar-thumb:hover { background: ${inputScrollbarThumbHoverColor}; }
        .input-scrollbar textarea {
          scrollbar-width: thin;
          scrollbar-color: ${inputScrollbarThumbColor} transparent;
        }
        .history-scrollbar::-webkit-scrollbar { width: 4px; }
        .history-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .history-scrollbar::-webkit-scrollbar-thumb {
          background: ${inputScrollbarThumbColor};
          border-radius: 2px;
        }
        .history-scrollbar::-webkit-scrollbar-thumb:hover { background: ${inputScrollbarThumbHoverColor}; }
        .history-scrollbar {
          scrollbar-width: thin;
          scrollbar-color: ${inputScrollbarThumbColor} transparent;
        }
        .harness-resizer {
          width: 6px;
          cursor: col-resize;
          flex-shrink: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          background: transparent;
        }
        .harness-resizer-dragger {
          width: 2px;
          height: calc(100% - 16px);
          border-radius: 1px;
          background: ${isDarkMode ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'};
          transition: background 0.15s;
        }
        .harness-resizer:hover .harness-resizer-dragger {
          background: ${isDarkMode ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.25)'};
        }
      `}</style>

          <div
            ref={layoutRef}
            className="harness-layout"
            style={{ height: '100%', display: 'flex', overflow: 'hidden' }}
          >
            <main
              className="h-full flex flex-col overflow-hidden"
              style={{
                flex: 1,
                minWidth: MAIN_MIN_WIDTH,
                background: colorBgContainer,
                borderTopLeftRadius: borderRadiusLG
              }}
            >
              {hasWorkspace === null ? null : hasWorkspace === false ? (
                /* No workspace configured: conversations are isolated per workspace, so
                   guide the user to pick a directory first (same in-page guidance as
                   "configure model") */
                <div
                  className="flex-1 flex items-center justify-center"
                  style={{ minHeight: 0, padding: 24 }}
                >
                  <div style={{ maxWidth: 420, textAlign: 'center' }}>
                    <div
                      style={{
                        width: 56,
                        height: 56,
                        margin: '0 auto 14px',
                        borderRadius: 16,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: colorPrimaryBg,
                        color: colorPrimary,
                        fontSize: 26
                      }}
                    >
                      <RiFoldersLine size={26} />
                    </div>
                    <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: colorText }}>
                      {t('harness.index.setupWorkspaceTitle')}
                    </h2>
                    <p style={{ margin: '8px 0 20px', fontSize: 13, color: colorTextSecondary }}>
                      {t('harness.index.setupWorkspaceDescription')}
                    </p>
                    <Button
                      type="primary"
                      icon={<RiFoldersLine size={15} />}
                      onClick={handleWorkspaceSetup}
                    >
                      {t('harness.index.setupWorkspaceButton')}
                    </Button>
                  </div>
                </div>
              ) : !hasModels ? (
                /* Model not configured: in-page guidance on the Assistant page only; other
                   features remain usable */
                <div
                  className="flex-1 flex items-center justify-center"
                  style={{ minHeight: 0, padding: 24 }}
                >
                  <div style={{ maxWidth: 420, textAlign: 'center' }}>
                    <div
                      style={{
                        width: 56,
                        height: 56,
                        margin: '0 auto 14px',
                        borderRadius: 16,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: colorPrimaryBg,
                        color: colorPrimary,
                        fontSize: 26
                      }}
                    >
                      <RiChatAiLine size={26} />
                    </div>
                    <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: colorText }}>
                      {t('harness.index.setupModelTitle')}
                    </h2>
                    <p style={{ margin: '8px 0 20px', fontSize: 13, color: colorTextSecondary }}>
                      {t('harness.index.setupModelDescription')}
                    </p>
                    <Button
                      type="primary"
                      icon={<RiListSettingsLine size={15} />}
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent('open-system-settings', { detail: { tab: 'model' } })
                        )
                      }
                    >
                      {t('harness.index.setupModelButton')}
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <HarnessHeader
                    startOpen={anyPanelOpen}
                    onToggleStart={toggleStartPanel}
                    colorBorderSecondary={colorBorderSecondary}
                    currentTopicId={currentTopicId}
                    onSelectSubagent={handleSelectSubagent}
                    activeSubagentId={subagentView?.agentId ?? null}
                    onBackToMainAgent={handleBackToMainAgent}
                    subagentBreadcrumb={
                      subagentView
                        ? {
                            agentId: subagentView.agentId,
                            name:
                              subagentConversation.meta?.label ||
                              subagentConversation.meta?.name ||
                              subagentView.label ||
                              subagentView.agentId,
                            status: subagentConversation.meta?.status ?? 'running',
                            lastStatus: subagentConversation.meta?.lastStatus,
                            queuedMessages: subagentConversation.meta?.queuedMessages ?? 0
                          }
                        : null
                    }
                  />

                  {/* Main conversation area: the main agent and background subagents share the
                     same ConversationPane (message window + bottom input area). When the target
                     switches the component instance is reused and only the data source changes —
                     per the user, the message area should also reuse the previous conversation
                     window. The pane-local boundary keeps a render crash in the transcript
                     (diff card / markdown / mermaid) from blanking the shell (HARNESS-U-02). */}
                  <PanelErrorBoundary>
                  {subagentView ? (
                    <ConversationPane
                      messages={subagentConversation.messages}
                      streaming={subagentConversation.streaming}
                      currentTopicId={subagentView.topicId}
                      readOnly
                      isDarkMode={isDarkMode}
                      colorText={colorText}
                      colorTextSecondary={colorTextSecondary}
                      colorTextTertiary={colorTextTertiary}
                      colorFillAlter={colorFillAlter}
                      colorBorderSecondary={colorBorderSecondary}
                      copiedId={copiedId}
                      hasMoreMessages={subagentConversation.hasOlder}
                      isLoadingMoreMessages={subagentConversation.loadingOlder}
                      onCopy={handleCopy}
                      onDelete={subagentNoopAsync}
                      onStartEditMessage={subagentNoop}
                      onSubmitEditMessage={subagentNoopAsync}
                      onCancelEditMessage={subagentNoop}
                      editingMessageId={null}
                      onBranch={subagentNoopAsync}
                      onLoadMoreMessages={subagentConversation.loadMore}
                      messagesEndRef={subagentMessagesEndRef}
                      empty={
                        !subagentConversation.ready ? (
                          <>
                            <Spin size="small" />
                            <span style={{ fontSize: 12, color: colorTextTertiary }}>
                              {t('harness.backgroundAgents.conversation.loading')}
                            </span>
                          </>
                        ) : (
                          <>
                            <RiAiAgentLine size={22} style={{ color: colorTextTertiary }} />
                            <span style={{ fontSize: 12, color: colorTextTertiary }}>
                              {subagentConversation.meta
                                ? t('harness.backgroundAgents.conversation.empty')
                                : t('harness.backgroundAgents.conversation.missing')}
                            </span>
                          </>
                        )
                      }
                      footer={
                        subagentConversation.meta ? (
                          <SubagentInput
                            topicId={subagentView.topicId}
                            agentId={subagentView.agentId}
                            running={subagentConversation.meta.status === 'running'}
                            isDarkMode={isDarkMode}
                            colorBgLayout={colorBgLayout}
                            colorBgContainer={colorBgContainer}
                            colorBorder={colorBorder}
                            colorText={colorText}
                            colorBorderSecondary={colorBorderSecondary}
                          />
                        ) : null
                      }
                    />
                  ) : isWelcomeMode ? (
                    /* Blank conversation: welcome text and input are centered vertically as one
                     group. The top bar stays — the workspace panel toggle must still work in a
                     blank conversation, otherwise a panel opened in an existing conversation
                     could not be closed after starting a new one. */
                    <div className="flex-1 min-h-0 flex flex-col justify-center pt-6 pb-10">
                      <div className="w-full max-w-2xl mx-auto px-8">
                        <WelcomeIntro
                          colorText={colorText}
                          colorTextSecondary={colorTextSecondary}
                        />
                      </div>
                      {/* Archived conversations are read-only: the input is not rendered at all
                        (per the user: no hint bar, nothing left behind) */}
                      {currentTopicArchived ? null : inputArea}
                    </div>
                  ) : (
                    <ConversationPane
                      messages={messages}
                      streaming={isLoading}
                      currentTopicId={currentTopicId}
                      readOnly={currentTopicArchived}
                      isDarkMode={isDarkMode}
                      colorText={colorText}
                      colorTextSecondary={colorTextSecondary}
                      colorTextTertiary={colorTextTertiary}
                      colorFillAlter={colorFillAlter}
                      colorBorderSecondary={colorBorderSecondary}
                      copiedId={copiedId}
                      hasMoreMessages={messagesHasMore}
                      isLoadingMoreMessages={messagesLoadingMore}
                      onCopy={handleCopy}
                      onDelete={handleDeleteMessagePair}
                      onStartEditMessage={handleStartEditMessage}
                      onSubmitEditMessage={handleSubmitEditMessage}
                      onCancelEditMessage={handleCancelEditMessage}
                      editingMessageId={editingMessageId}
                      onBranch={handleBranchConversation}
                      onLoadMoreMessages={handleLoadMoreMessages}
                      messagesEndRef={messagesEndRef}
                      pendingByPath={workspaceChanges.pendingCountByPath}
                      onOpenChangedFile={(path) => {
                        // Section header badge → open that file's review view directly. The chip
                        // passes a **virtual** path (block.tool.input.file_path), so it must go
                        // through the unified entry instead of being treated as a real path
                        // (audit X02)
                        openChangeReview(path)
                      }}
                      jumpToDialogueId={pendingJumpDialogueId}
                      onJumpToDialogueConsumed={clearPendingJumpDialogueId}
                      prefilledActionKey={prefilledActionKey}
                      prefilledActionMessageId={prefilledActionMessageId}
                      onPrefillProposal={handlePrefillProposal}
                      onQuoteSelection={
                        currentTopicArchived || goalCompose ? undefined : handleQuoteFromMessage
                      }
                      footer={currentTopicArchived ? null : inputArea}
                    />
                  )}
                  </PanelErrorBoundary>
                </>
              )}
            </main>

            {/* Right column: workspace / terminal / embedded browser (mutually exclusive) */}
            {anyPanelOpen && (
              <>
                <div className="harness-resizer" onMouseDown={handlePanelResizerMouseDown}>
                  <div className="harness-resizer-dragger" />
                </div>
                <div
                  style={{
                    width: panelWidth,
                    minWidth: panelMinWidth,
                    maxWidth: panelMaxWidth,
                    flexShrink: 0
                  }}
                >
                  {startPanelOpen ? (
                    <StartPage
                      onSelect={handleStartSelect}
                      workspacePath={workspacePath}
                      isDarkMode={isDarkMode}
                    />
                  ) : terminalOpen ? (
                    <PanelErrorBoundary
                      label={t('harness.terminalPanel.title')}
                      onClose={toggleTerminalPanel}
                    >
                      <TerminalPanel
                        topicId={currentTopicId}
                        isDarkMode={isDarkMode}
                        colorBgContainer={colorBgContainer}
                        colorText={colorText}
                        colorTextSecondary={colorTextSecondary}
                        colorTextTertiary={colorTextTertiary}
                        request={terminalRequest}
                        onClosePanel={toggleTerminalPanel}
                      />
                    </PanelErrorBoundary>
                  ) : browserOpen ? (
                    <PanelErrorBoundary
                      label={t('harness.startPage.browser.title')}
                      onClose={collapseRightPanels}
                    >
                      <BrowserPanel
                        isDarkMode={isDarkMode}
                        colorBgContainer={colorBgContainer}
                        colorText={colorText}
                        colorTextSecondary={colorTextSecondary}
                        colorTextTertiary={colorTextTertiary}
                        colorBorderSecondary={colorBorderSecondary}
                        /* Closing the last tab leaves nothing to browse: collapse the panel */
                        onClosePanel={collapseRightPanels}
                      />
                    </PanelErrorBoundary>
                  ) : (
                    <PanelErrorBoundary
                      label={t('harness.header.togglePanel')}
                      onClose={collapseRightPanels}
                    >
                      <WorkspacePanel
                        ref={workspacePanelRef}
                        workspacePath={workspacePath}
                        changes={workspaceChanges}
                        isDarkMode={isDarkMode}
                        colorBgContainer={colorBgContainer}
                        borderRadiusLG={borderRadiusLG}
                        colorText={colorText}
                        colorTextSecondary={colorTextSecondary}
                        colorTextTertiary={colorTextTertiary}
                        onQuoteSelection={
                          currentTopicArchived || goalCompose ? undefined : handleQuoteFromEditor
                        }
                        onHasOpenFilesChange={setPanelHasEditor}
                        onClosePanel={collapseRightPanels}
                      />
                    </PanelErrorBoundary>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Question popup: collects user answers while the ask_user_question tool is pending
            (now an inline panel in the input area) */}
          {/* Model request failure popup: after automatic retries are exhausted, choose whether
            to switch models and continue (continues in place, without resending the question) */}
          <ModelRecoveryModal currentTopicId={currentTopicId} />
        </div>
      </WorkspaceBridgeContext.Provider>
    </SubagentViewContext.Provider>
  )
}

export default Harness
