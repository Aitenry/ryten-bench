import React, { useMemo, useState, useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { App, Button, Input, Popover, RiskConfirmDialog, Switch, Tooltip, theme } from '@renderer/ui'
import type { InputRef } from '@renderer/ui'
import {
  RiArrowUpLine,
  RiAttachment2,
  RiStopFill,
  RiPauseFill,
  RiPlayFill,
  RiArrowRightSLine,
  RiArrowLeftSLine,
  RiArrowUpSLine,
  RiArrowDownSLine,
  RiSearchLine,
  RiCheckLine,
  RiShieldCheckLine,
  RiShieldKeyholeLine,
  RiShieldFlashLine,
  RiToolsLine,
  RiFileAi2Line,
  RiPlug2Line,
  RiInformationLine
} from '@remixicon/react'
import {
  OpenAIFilled,
  DeepSeekFilled,
  OllamaFilled,
  MistralFilled,
  AnthropicFilled,
  GeminiFilled
} from '@ant-design/icons'
import { useEditor, EditorContent, type Editor } from '@tiptap/react'
import { Extension } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import HardBreak from '@tiptap/extension-hard-break'
import History from '@tiptap/extension-history'
import Placeholder from '@tiptap/extension-placeholder'
import { baseKeymap } from '@tiptap/pm/commands'
import { keymap } from '@tiptap/pm/keymap'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import FileRef from './FileRefNode'
import QuoteRef from './QuoteRefNode'
import { fileRefChip, fileRefText, virtualWorkspacePath } from '../../utils/harness/file-ref'
import { splitMessageReferences } from '../../utils/harness/message-refs'
import { parseDroppedFileRef } from '../../utils/harness/file-drop'
import {
  composeEditorContent,
  type ComposerSendPayload
} from '../../utils/harness/composer-content'
import { quoteChipIds, syncQuoteChips } from '../../utils/harness/quote-chip'
import HarnessAttachmentBar from './HarnessAttachmentBar'
import HarnessUsageMeter from './HarnessUsageMeter'
import HarnessSlashMenu from './HarnessSlashMenu'
import HarnessFileMentionMenu from './HarnessFileMentionMenu'
import type { QuoteItem } from '../../utils/harness/quote'
import {
  mentionTextBeforeCaret,
  parseMentionQuery,
  rankWorkspaceFiles
} from '../../utils/harness/file-mention'
import ToolSourceTag from './ToolSourceTag'
import {
  filterSlashCommands,
  type HarnessSlashCommandDef,
  type HarnessSlashCommandId
} from './slashCommands'
import { useTranslation } from '@renderer/i18n'
import mascotBase from '@renderer/assets/mascot-base.png'
import mascotMarks from '@renderer/assets/mascot-marks.png'

import {
  defaultReasoningEffort,
  getProviderColor,
  reasoningEffortLabel
} from '@renderer/utils/providerMeta'
import ProviderMark from '@renderer/components/provider/provider-mark'
import type { Attachment, HarnessToolInfo } from '../../types/harness/types'
import type { GoalView, PermissionMode } from '../../../../shared/harness/types'
import { resolveComposerPrimaryAction } from '../../utils/harness/composerPrimaryAction'
import {
  harnessApi,
  type AgentSelectionView,
  type WorkspaceFileIndexEntry
} from '../../api/harness'
import {
  MCP_TOOL_GROUP,
  canonicalToolName,
  mcpNamespace,
  mcpServerGroupValue
} from '../../../../shared/harness/mcp'

// TipTap does not load standard key bindings (backspace/delete/enter, etc.) by default, so load
// prosemirror-commands' baseKeymap explicitly.
const BaseKeymap = Extension.create({
  name: 'baseKeymap',
  addProseMirrorPlugins() {
    return [keymap(baseKeymap)]
  }
})

const providerIconMap: Record<string, React.ComponentType<{ style?: React.CSSProperties }> | null> =
  {
    openai: OpenAIFilled,
    deepseek: DeepSeekFilled,
    ollama: OllamaFilled,
    mistral: MistralFilled,
    anthropic: AnthropicFilled,
    'google-genai': GeminiFilled,
    'google-vertexai': GeminiFilled
  }

// Custom caret height (px): ProseMirror's native caret height follows the line height (19px),
// which does not match a normal input (about the font size), so the native caret is hidden and a
// fixed-height caret is drawn. It matches the body/placeholder font size (14px) so that with empty
// content it has the same height and position as the placeholder text. Tweak this value to adjust.
const CARET_HEIGHT = 14

/**
 * Lifetime of the welcome mascot's duck-behind-the-card animation (ms).
 *
 * The exit keyframes run for 340ms (`.harness-welcome-mascot.is-leaving` in main.css); the element
 * stays mounted for that long so the motion can finish before React removes it.
 */
const MASCOT_FADE_MS = 340

/**
 * Query length limit (in characters) for the `/` command palette.
 *
 * Longer queries are treated as plain text: the user may genuinely want to send a long message
 * starting with `/` (a path, a command example), and the menu must not keep covering the input.
 */
const SLASH_QUERY_MAX_CHARS = 32

/**
 * Parse the command query from the input text.
 *
 * Product decision (2026-11-26): the command palette is **only opened when `/` is typed at the
 * very beginning**. So only the shape "text starts with `/`" is recognized; a `/` in the middle of
 * a sentence or line is always treated as plain text. A query (the part after `/`) containing
 * whitespace means the user has started writing the body, so the menu closes. Returns null when
 * validation fails.
 */
function parseSlashQuery(text: string): string | null {
  if (!text.startsWith('/')) return null
  const rest = text.slice(1)
  if (rest.length > SLASH_QUERY_MAX_CHARS) return null
  if (/[\s\u3000]/.test(rest)) return null
  return rest
}

/**
 * Permission mode (sandbox) option table — one-to-one with the modes in the main process's
 * runtime/permission.ts.
 *
 * There are only three built-in modes (read-only / workspace write / full access): icons come from
 * the shield family, and color encodes only one thing — "broader = more dangerous"
 * (neutral → primary → warning).
 */
const PERMISSION_OPTIONS: {
  mode: PermissionMode
  labelKey:
    | 'harness.permission.readOnly'
    | 'harness.permission.workspaceWrite'
    | 'harness.permission.fullAccess'
  icon: React.ComponentType<{ size?: number | string; style?: React.CSSProperties }>
  /** Color token name (resolved to a theme token in the component) */
  tone: 'neutral' | 'primary' | 'warning'
}[] = [
  {
    mode: 'read-only',
    labelKey: 'harness.permission.readOnly',
    icon: RiShieldCheckLine,
    tone: 'neutral'
  },
  {
    mode: 'workspace-write',
    labelKey: 'harness.permission.workspaceWrite',
    icon: RiShieldKeyholeLine,
    tone: 'primary'
  },
  {
    mode: 'danger-full-access',
    labelKey: 'harness.permission.fullAccess',
    icon: RiShieldFlashLine,
    tone: 'warning'
  }
]

// Read a pasted File as a dataUrl (image attachments take this path)
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/**
 * Build editor inline nodes for a serialized draft (cached draft / input history).
 *
 * The cache stores the editor text, where every file chip is `@path`. Restoring it as plain text
 * made a sent draft reappear as "a string of text" with absolute paths; recognizing the mentions
 * again keeps the composer's chip visual on restore.
 */
function draftContentNodes(ed: Editor, text: string): ProseMirrorNode[] {
  const nodes: ProseMirrorNode[] = []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  lines.forEach((line, lineIndex) => {
    if (lineIndex > 0) nodes.push(ed.schema.nodes.hardBreak.create())
    for (const part of splitMessageReferences(line)) {
      if (part.type === 'text') {
        if (part.text) nodes.push(ed.schema.text(part.text))
      } else {
        nodes.push(
          ed.schema.nodes.fileRef.create(fileRefChip(part.path, undefined, part.isDirectory))
        )
      }
    }
  })
  return nodes
}

interface HarnessInputProps {
  inputValue: string
  onInputChange: (value: string) => void
  /**
   * Counter for "an external request wants focus in the input" (plugin row + → `harness-focus-input`).
   * On change, focus the editor and **leave the content untouched** — after clicking "new session"
   * the user can type right away (content is always written by the user themselves; 2026-09-28
   * decision: do not display anything for the plugin "…" item).
   */
  focusInputToken?: number
  /**
   * Counter for "a proposal chip filled the composer": focus the editor and put the caret at the
   * end **after** the inputValue sync effect has written the text, so the user can edit right away.
   */
  prefillFocusToken?: number
  /**
   * Inline confirmation above the composer ("added to the input, send it yourself"). The page owns
   * the value and clears it when the composer no longer matches the inserted text.
   */
  prefillNotice?: string | null
  textareaRef: React.RefObject<HTMLDivElement | null>
  /** Global input history (browse with ↑/↓, recorded by handleSend, persisted to localStorage) */
  inputHistoryRef: { current: string[] }
  attachments: Attachment[]
  onAttachmentsChange: (attachments: Attachment[]) => void
  /**
   * Quotes attached to the next message, in attachment order.
   *
   * Rendered as inline chips **inside the editor** (user, 2026-12-10: "the quoted content should
   * be a tag inside the input, like files and folders, not above it") and inserted at the caret.
   * The chips are not editor text: the page keeps the quotes and composes them into the sent
   * message, so the user can edit the question independently and never deals with `>` markers.
   * Empty = no pending quote.
   */
  pendingQuotes?: QuoteItem[]
  /** Remove one pending quote (its chip close button, or deleting the chip in the editor). */
  onRemoveQuote?: (id: string) => void
  /**
   * Receives a function that serializes the editor for sending: the final content (quote chips
   * expanded inline) **and** the draft text the composer currently shows.
   *
   * The page sends both: the content becomes the message, while the draft text lets the send path
   * clear the input by comparing against the latest editor state (the React `inputValue` can be one
   * keystroke behind, which made the old clear guard silently keep the sent text).
   */
  sendContentRef?: React.MutableRefObject<(() => ComposerSendPayload) | null>
  /**
   * Clears the composer synchronously when the page sends.
   *
   * Necessary because the page's `setInputValue('')` can be overtaken by the editor's last
   * `onInputChange` (a keystroke right before Enter), which re-populated the input after the send
   * and left the text + file chips in the box while only the quote state was cleared.
   */
  clearContentRef?: React.MutableRefObject<(() => void) | null>
  isLoading: boolean
  selectedProviderId: number | null
  onSelectProvider: (value: number) => void
  groupedProviderOptions: {
    label: string
    options: {
      value: number
      label: string
      providerType: string
      /** Reasoning effort of the current model (null = not set) */
      reasoningEffort: string | null
      /** Selectable effort levels declared by the model profile (empty array = none recorded) */
      effortLevels: string[]
      /** Whether the current protocol really sends the effort parameter (if unsupported the panel notes it is recorded only) */
      effortControllable: boolean
    }[]
  }[]
  modelSupportsTools: boolean
  modelSupportsVision: boolean
  /**
   * Current topic id (model / permission mode / team switch are stored per conversation):
   * null = no conversation yet (the first turn of a new chat). A choice made in that state is a
   * draft for the conversation about to be created and does not change the app defaults.
   */
  currentTopicId: number | null
  /**
   * Monotonic token bumped on "new conversation" / topic switches. It makes the session-scoped
   * effects (permission / team / tools-skills-MCP) reload even when `currentTopicId` stays null
   * (starting another blank conversation), so no choice from the previous session remains shown
   * or is sent with the next message.
   */
  sessionResetToken?: number
  /**
   * **Draft** team-collaboration value for a blank session: there is no topic to persist to yet, so
   * it is kept on the page (`useHarnessHandlers`) and saved together with the INSERT when the first
   * message creates the topic; once a topic exists this value no longer participates in rendering.
   */
  pendingTeamMode?: boolean
  /** Draft value change callback: the switch in a blank session calls this and no IPC is sent */
  onPendingTeamModeChange?: (enabled: boolean) => void
  /**
   * **Draft** permission mode for a blank session.
   *
   * The selector must not rewrite the global "new session default" (that used to leak into other,
   * older sessions without a record of their own). A choice made before the topic exists is kept
   * by the page and written onto the topic when the first message creates it.
   */
  pendingPermissionMode?: PermissionMode | null
  /** Draft value change callback: the selector in a blank session calls this and sends no IPC */
  onPendingPermissionModeChange?: (mode: PermissionMode) => void
  /**
   * Whether to show the assistant mascot at the top-right of the input.
   *
   * Welcome-page decoration: it stays while the user types (typing animates its red strokes), and
   * only ducks away when something occupies the composer slot above the input (goal / plan / task /
   * queue card, `/` or `@` palette) since that content covers it — see `showWelcomeMascot` in
   * pages/Harness.tsx.
   */
  showMascot?: boolean
  /**
   * Context window of the current model (provider profile metadata.context_window).
   * The context ring on the bottom-right computes its percentage from it; null = the profile does
   * not specify it, so no ring is drawn (the window size is never guessed).
   */
  modelContextWindow?: number | null
  isDarkMode: boolean
  colorBgLayout: string
  colorBorder: string
  colorText: string
  colorBorderSecondary: string
  onSend: () => void
  onStop: () => void
  /**
   * Current goal of the conversation. When present, an empty composer's primary button follows the
   * goal lifecycle (pause / start) instead of the raw "stop generating" action.
   */
  goal?: GoalView | null
  /** Plan mode is active for this conversation (shared policy decides the primary action). */
  planActive?: boolean
  /** Plan review is waiting for the user; the composer is locked. */
  planReviewPending?: boolean
  /** Pause the goal (also aborts the running round of this conversation) */
  onPauseGoal?: () => void
  /** Start/resume the goal, or start the planning turn in plan mode */
  onStartGoal?: () => void
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void
  /**
   * Input for subagent sessions: the same component is reused but main-agent-only controls are
   * hidden (attachments / permission mode / model picker / tools and skills / usage bar) — these
   * only apply to main-agent turns.
   */
  simpleMode?: boolean
  /** Custom placeholder (used when continuing a subagent chat; defaults to the main chat copy) */
  placeholder?: string
  /** Goal compose mode: the input card is highlighted and shows a mode label (content still lives in the editor) */
  goalCompose?: boolean
  /** Lock the input while plan review is pending (cannot send or edit) */
  locked?: boolean
  /**
   * Slash command "goal": the page opens the goal editor above the input.
   *
   * `draft` is what was written after the `/goal` prefix. The page keeps it in the composer instead
   * of replacing it with an empty goal (reported 2026-11-30: "setting a goal wipes the text already typed").
   */
  onGoalCommand?: (draft: string) => void
  /** Slash command "plan": the page toggles plan mode above the input */
  onPlanCommand?: () => void
  /**
   * Mount node for the `/` palette, rendered by the page as the top row of the input stack.
   *
   * The palette used to be an absolutely positioned overlay anchored to the composer, which drew
   * it *over* the goal / plan / task cards. It now lives in normal flow at the top of the stack
   * (portal target): when it opens the stack simply grows upwards, so nothing is covered and the
   * panel is not detached from the input.
   */
  slashMenuHost?: HTMLElement | null
  /**
   * Absolute path of the active workspace; enables the `@` file reference picker.
   *
   * Empty/undefined (no workspace configured) simply keeps `@` as plain text. The picker asks the
   * main process for a bounded file index once per path (`workspace.listFiles`) and caches it.
   */
  workspacePath?: string
  /**
   * Session-level run selection (tools / skills / MCP): owned by the page and sent with agentConfig.
   * Changes are reported back via onAgentSelectionChange; for an existing session the input
   * persists them directly.
   */
  agentSelection?: AgentSelectionView | null
  onAgentSelectionChange?: (selection: AgentSelectionView) => void
}

const HarnessInput: React.FC<HarnessInputProps> = ({
  inputValue,
  onInputChange,
  focusInputToken = 0,
  prefillFocusToken = 0,
  prefillNotice = null,
  textareaRef,
  inputHistoryRef,
  attachments,
  onAttachmentsChange,
  pendingQuotes = [],
  onRemoveQuote = () => {},
  sendContentRef,
  clearContentRef,
  isLoading,
  selectedProviderId,
  onSelectProvider,
  groupedProviderOptions,
  modelSupportsVision,
  currentTopicId,
  sessionResetToken = 0,
  pendingTeamMode = false,
  onPendingTeamModeChange,
  pendingPermissionMode = null,
  onPendingPermissionModeChange,
  showMascot = false,
  modelContextWindow = null,
  isDarkMode,
  colorBgLayout,
  colorBorder,
  colorText,
  colorBorderSecondary,
  onSend,
  onStop,
  goal = null,
  planActive = false,
  planReviewPending = false,
  onPauseGoal,
  onStartGoal,
  onKeyDown,
  simpleMode = false,
  onGoalCommand,
  onPlanCommand,
  slashMenuHost = null,
  workspacePath = '',
  placeholder,
  goalCompose = false,
  locked = false,
  onAgentSelectionChange = () => {}
}) => {
  const [isDragOver, setIsDragOver] = useState(false)
  /**
   * Welcome mascot presence: `mounted` keeps the element in the DOM through its exit fade; while
   * `showMascot` is true the element carries `is-entering`, whose keyframe animation runs when the
   * element is inserted (a transition would have no hidden first frame to animate from).
   */
  const [mascotMounted, setMascotMounted] = useState(showMascot)
  useEffect(() => {
    if (showMascot) {
      setMascotMounted(true)
      return
    }
    const timer = window.setTimeout(() => setMascotMounted(false), MASCOT_FADE_MS)
    return () => window.clearTimeout(timer)
  }, [showMascot])
  /** The two red accent strokes above the head (own layer): bounce on typing, not the whole fox */
  const mascotMarksRef = useRef<HTMLImageElement | null>(null)
  /** Alternate the tilt of the reaction so fast typing does not look like a single repeated loop */
  const mascotMarksTiltRef = useRef(1)
  /** Previous composer text: only a *growing* draft is typing (programmatic clears must not twitch) */
  const previousMascotInputRef = useRef(inputValue)
  useEffect(() => {
    const previous = previousMascotInputRef.current
    previousMascotInputRef.current = inputValue
    if (inputValue.length <= previous.length) return
    if (!mascotMounted || !showMascot) return
    const marks = mascotMarksRef.current
    if (!marks) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const tilt = mascotMarksTiltRef.current
    mascotMarksTiltRef.current = -tilt
    marks.getAnimations().forEach((animation) => animation.cancel())
    marks.animate(
      [
        { transform: 'none' },
        /* Pop up and tilt, then a small counter-bounce — an "!" that reacts to the keystroke */
        { transform: `translateY(-4px) scale(1.28) rotate(${tilt * 8}deg)`, offset: 0.35 },
        { transform: `translateY(1px) scale(0.97) rotate(${-tilt * 2}deg)`, offset: 0.7 },
        { transform: 'none' }
      ],
      { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    )
  }, [inputValue, mascotMounted, showMascot])
  // Custom caret element (the native caret is hidden, see updateCaret)
  const caretRef = useRef<HTMLSpanElement | null>(null)
  const { message } = App.useApp()
  const { t } = useTranslation()
  const { token } = theme.useToken()

  // ── Model / reasoning effort panel (model picker at the bottom-left of the input) ──────────
  // The expanded panel has two entry rows, "model" and "reasoning effort"; the list appears one
  // level deeper. Both rows show the current value, so one click on the collapsed state reveals
  // which model is in use and how deep its thinking is.
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuView, setMenuView] = useState<'root' | 'model' | 'effort'>('root')
  const [modelQuery, setModelQuery] = useState('')
  /** Keyboard highlight index in the model list (index into the flattened search results) */
  const [activeIndex, setActiveIndex] = useState(0)
  const [savingEffort, setSavingEffort] = useState(false)

  // ── Team collaboration (opt-in, persisted per topic) ──────────────────────────────────────
  // The entry lives in the "model / reasoning effort" panel (the team switch belongs to the
  // current turn's run configuration rather than the sidebar session menu). When off, the
  // team_task_* tools and the team prompt section are not injected.
  const [teamModeEnabled, setTeamModeEnabled] = useState(false)
  const [teamModeBusy, setTeamModeBusy] = useState(false)

  useEffect(() => {
    // Blank session (no topic yet): the switch reflects the draft value held by the page; nothing is
    // read from the database or subscribed to — the value is saved with the INSERT when the first
    // message creates the topic, see startTurn in useHarnessHandlers.
    if (currentTopicId == null || simpleMode) {
      setTeamModeEnabled(false)
      return
    }
    let cancelled = false
    void harnessApi.harness
      .getTeamMode(currentTopicId)
      .then((view) => {
        if (!cancelled) setTeamModeEnabled(view.enabled)
      })
      .catch(() => {
        /* Read failures are shown as off; the next Runtime turn still follows backend state */
      })
    const unsubscribe = harnessApi.harness.onTeamModeUpdated((view) => {
      if (view.topicId === currentTopicId) setTeamModeEnabled(view.enabled)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [currentTopicId, sessionResetToken, simpleMode])

  const handleToggleTeamMode = useCallback(
    async (next: boolean): Promise<void> => {
      if (currentTopicId == null) return
      setTeamModeBusy(true)
      try {
        const view = await harnessApi.harness.setTeamMode({
          topicId: currentTopicId,
          enabled: next
        })
        setTeamModeEnabled(view.enabled)
      } catch {
        message.error(t('harness.input.teamModeFailed'))
      } finally {
        setTeamModeBusy(false)
      }
    },
    [currentTopicId, message, t]
  )

  // ── Permission mode (sandbox): read-only / workspace write / full access ──────────────────
  // The mode is stored per conversation in the main process (electron-store); the value here is
  // only a cached copy for display. Switching to "full access" requires a risk confirmation first;
  // the other modes take effect immediately. In a blank conversation the selector edits a draft
  // (see `pendingPermissionMode`) that is written onto the topic created by the first message.
  const [permissionMode, setPermissionMode] = useState<PermissionMode | null>(null)
  const [permissionOpen, setPermissionOpen] = useState(false)
  const [confirmFullAccess, setConfirmFullAccess] = useState(false)
  const [savingPermission, setSavingPermission] = useState(false)
  /**
   * Last known "new session default" mode.
   *
   * Kept separately from `permissionMode` (the open topic's mode) so a blank session can render the
   * default immediately after switching away from a session with a different mode, before its own
   * fetch resolves.
   */
  const defaultPermissionModeRef = useRef<PermissionMode | null>(null)

  // ── Tools / skills: main-agent defaults (moved below the input after leaving settings) ──────
  const [toolsOpen, setToolsOpen] = useState(false)
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [toolCatalog, setToolCatalog] = useState<HarnessToolInfo[]>([])
  const [skillCatalog, setSkillCatalog] = useState<
    { id: string; name: string; description: string }[]
  >([])
  const [selectedTools, setSelectedTools] = useState<string[]>([])
  const [selectedSkills, setSelectedSkills] = useState<string[]>([])
  const [selectedMcp, setSelectedMcp] = useState<string[]>([])
  /** Values that came from a model-loaded panel pack (auto badge) and their owning pack. */
  const [autoPanelValues, setAutoPanelValues] = useState<Set<string>>(new Set())
  const [autoPanelPacks, setAutoPanelPacks] = useState<Map<string, string>>(new Map())
  /** Available MCP servers (the selection stores per-server groups mcp@<namespace>, expanded by the main process on mount) */
  const [mcpCatalog, setMcpCatalog] = useState<{ value: string; label: string }[]>([])
  /**
   * Ghost selections: old skill / MCP selections whose entries were deleted or renamed in the
   * catalog still remain in the session selection. The badge counts only entries still present in
   * the catalog; otherwise it would read "skills 1" while the panel has no checked row and the
   * choice cannot be cleared. The selection itself is kept — it takes effect again if the catalog
   * restores the same name (the runtime also filters by catalog).
   */
  const visibleSelectedTools = useMemo(() => {
    const auto = [...autoPanelValues].filter(
      (value) => !selectedTools.includes(value) && toolCatalog.some((tool) => tool.name === value)
    ).length
    return selectedTools.length + auto
  }, [selectedTools, toolCatalog, autoPanelValues])
  const visibleSelectedSkills = useMemo(() => {
    const auto = [...autoPanelValues].filter(
      (id) => !selectedSkills.includes(id) && skillCatalog.some((skill) => skill.id === id)
    ).length
    return (
      selectedSkills.filter((id) => skillCatalog.some((skill) => skill.id === id)).length + auto
    )
  }, [selectedSkills, skillCatalog, autoPanelValues])
  const visibleSelectedMcp = useMemo(() => {
    const auto = [...autoPanelValues].filter(
      (value) => !selectedMcp.includes(value) && mcpCatalog.some((server) => server.value === value)
    ).length
    return (
      selectedMcp.filter((value) => mcpCatalog.some((server) => server.value === value)).length +
      auto
    )
  }, [selectedMcp, mcpCatalog, autoPanelValues])
  const [mcpOpen, setMcpOpen] = useState(false)
  const [mcpQuery, setMcpQuery] = useState('')
  const mcpSearchRef = useRef<InputRef | null>(null)
  useEffect(() => {
    if (!mcpOpen) return
    const timer = window.setTimeout(() => mcpSearchRef.current?.focus(), 60)
    return () => window.clearTimeout(timer)
  }, [mcpOpen])
  /** Search term in the tools / skills panels (filters that panel only, cleared on close, not saved to settings) */
  const [toolQuery, setToolQuery] = useState('')
  const [skillQuery, setSkillQuery] = useState('')
  /** Move the cursor into the search box every time the panel opens (Popover content stays mounted, so autoFocus only works the first time) */
  const toolSearchRef = useRef<InputRef | null>(null)
  const skillSearchRef = useRef<InputRef | null>(null)
  useEffect(() => {
    if (!toolsOpen) return
    const timer = window.setTimeout(() => toolSearchRef.current?.focus(), 60)
    return () => window.clearTimeout(timer)
  }, [toolsOpen])
  useEffect(() => {
    if (!skillsOpen) return
    const timer = window.setTimeout(() => skillSearchRef.current?.focus(), 60)
    return () => window.clearTimeout(timer)
  }, [skillsOpen])
  /** Report selection changes back to the page (sent with agentConfig) */
  const emitSelection = useCallback(
    (selection: AgentSelectionView): void => {
      onAgentSelectionChange(selection)
    },
    [onAgentSelectionChange]
  )
  const currentTopicIdRef = useRef(currentTopicId)
  currentTopicIdRef.current = currentTopicId

  // Switching topics: fetch the mode for that topic once (a new topic has no record → the main
  // process falls back to the "new session default")
  useEffect(() => {
    let cancelled = false
    void harnessApi.harness
      .getPermission(currentTopicId)
      .then((state) => {
        if (cancelled) return
        defaultPermissionModeRef.current = state.defaultMode
        setPermissionMode(state.mode)
      })
      .catch(() => {
        // Silent when the plugin is disabled / the channel is unavailable: the rest of the input works
      })
    return () => {
      cancelled = true
    }
  }, [currentTopicId, sessionResetToken])

  // The catalog above is loaded when the session changes. Skills can be created *during* a
  // conversation by the model (`skill_manage`), so refresh the list every time the picker opens;
  // otherwise a just-created skill is invisible until the user switches sessions or reloads.
  useEffect(() => {
    if (!skillsOpen) return
    let cancelled = false
    void harnessApi.harness
      .listSkills()
      .then((skills) => {
        if (!cancelled) setSkillCatalog(skills)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [skillsOpen])

  // Tool / skill / MCP catalogs plus the current session's selection (re-read when switching
  // sessions). Defaults: tools follow the main-agent defaults; skills and MCP start with nothing
  // enabled (2026-11-27 decision).
  useEffect(() => {
    let cancelled = false
    // Start from an empty selection while the next session's catalog and stored selection load:
    // the previous conversation's checkmarks must not remain visible (or be sent) during the gap.
    setAutoPanelValues(new Set())
    setAutoPanelPacks(new Map())
    setSelectedTools([])
    setSelectedSkills([])
    setSelectedMcp([])
    void (async () => {
      try {
        const [main, tools, skills, servers, topicSelection, topicPacks, panelCatalog] =
          await Promise.all([
            harnessApi.mainAgent.get(),
            harnessApi.harness.getTools(),
            harnessApi.harness.listSkills(),
            harnessApi.mcp.list().catch(() => []),
            currentTopicId != null
              ? harnessApi.harness.getTopicAgentSelection(currentTopicId)
              : Promise.resolve(null),
            currentTopicId != null
              ? harnessApi.harness.getTopicToolPacks(currentTopicId).catch(() => null)
              : Promise.resolve(null),
            harnessApi.harness.listPanelPacks().catch(() => [])
          ])
        if (cancelled) return
        const auto = new Set<string>()
        const autoOwners = new Map<string, string>()
        for (const packId of topicPacks?.panelPacks ?? []) {
          const pack = panelCatalog.find((item) => item.id === packId)
          for (const member of pack?.members ?? []) {
            auto.add(member.value)
            autoOwners.set(member.value, packId)
          }
        }
        setAutoPanelValues(auto)
        setAutoPanelPacks(autoOwners)
        setToolCatalog(tools)
        setSkillCatalog(skills)
        const mcpServerValues = servers.map((server) =>
          mcpServerGroupValue(mcpNamespace(server.config.name))
        )
        setMcpCatalog(
          servers.map((server, index) => ({
            value: mcpServerValues[index],
            label: server.config.name
          }))
        )
        /**
         * Legacy "MCP" select-all marker (the tools panel used to have an `mcp` item, removed
         * 2026-11-27) → migrate to per-server group values for "all current servers", keeping the
         * same coverage; drop it entirely when there are no servers.
         */
        const migrateLegacyMcp = (names: string[]): string[] =>
          names.includes(MCP_TOOL_GROUP)
            ? names.flatMap((name) => (name === MCP_TOOL_GROUP ? mcpServerValues : [name]))
            : names
        setSelectedTools(
          Array.from(
            new Set(
              // Old sessions may store pre-merge web_fetch / web_search: normalize them to the
              // group item first, otherwise the panel check state is off (the group shows
              // unchecked while its tools are actually mounted).
              migrateLegacyMcp(topicSelection?.tools ?? main.tools ?? []).map((name) =>
                canonicalToolName(name)
              )
            )
          )
        )
        setSelectedSkills(topicSelection?.skills ?? [])
        setSelectedMcp(topicSelection?.mcpTools ?? [])
        emitSelection({
          tools: topicSelection?.tools
            ? Array.from(
                new Set(
                  migrateLegacyMcp(topicSelection.tools).map((name) => canonicalToolName(name))
                )
              )
            : null,
          skills: topicSelection?.skills ?? null,
          mcpTools: topicSelection?.mcpTools ?? null
        })
      } catch (err) {
        console.warn('[harness-input] Failed to load tools/skills/mcp:', err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [currentTopicId, emitSelection, sessionResetToken])

  /**
   * A model-loaded panel pack writes the session selection while the turn is running. Refresh the
   * local picker state when the turn ends, otherwise the next send would overwrite that selection.
   */
  const wasLoadingRef = useRef(false)
  useEffect(() => {
    if (isLoading) {
      wasLoadingRef.current = true
      return
    }
    if (!wasLoadingRef.current) return
    wasLoadingRef.current = false
    if (currentTopicId == null) return
    let cancelled = false
    void (async () => {
      try {
        const [selection, topicPacks, panelCatalog] = await Promise.all([
          harnessApi.harness.getTopicAgentSelection(currentTopicId),
          harnessApi.harness.getTopicToolPacks(currentTopicId).catch(() => null),
          harnessApi.harness.listPanelPacks().catch(() => [])
        ])
        if (cancelled) return
        const auto = new Set<string>()
        const owners = new Map<string, string>()
        for (const packId of topicPacks?.panelPacks ?? []) {
          const pack = panelCatalog.find((item) => item.id === packId)
          for (const member of pack?.members ?? []) {
            auto.add(member.value)
            owners.set(member.value, packId)
          }
        }
        setAutoPanelValues(auto)
        setAutoPanelPacks(owners)
        setSelectedTools(
          Array.from(new Set((selection?.tools ?? []).map((name) => canonicalToolName(name))))
        )
        setSelectedSkills(selection?.skills ?? [])
        setSelectedMcp(selection?.mcpTools ?? [])
        emitSelection({
          tools: selection?.tools ?? null,
          skills: selection?.skills ?? null,
          mcpTools: selection?.mcpTools ?? null
        })
      } catch (err) {
        console.warn('[harness-input] Failed to refresh selection after turn:', err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isLoading, currentTopicId, emitSelection])

  // Permission mode broadcast (default changed in settings, or switched in another window) →
  // sync the displayed value. The default is tracked even while a topic is open: switching to a
  // blank session must show the default, not the previous topic's mode.
  useEffect(() => {
    try {
      return harnessApi.harness.onPermissionUpdated((state) => {
        defaultPermissionModeRef.current = state.defaultMode
        if (state.topicId === (currentTopicIdRef.current ?? 0)) setPermissionMode(state.mode)
      })
    } catch (err) {
      // A failed subscription (plugin disabled / preload allowlist) must not let the exception
      // escape the effect: that would unmount the whole render tree
      console.warn('[harness-input] Failed to subscribe to permission mode:', err)
      return
    }
  }, [])

  /**
   * Mode shown in the selector: in a blank session the draft (falling back to the last known
   * default), otherwise the topic's own mode.
   */
  const effectivePermissionMode =
    currentTopicId == null
      ? (pendingPermissionMode ?? defaultPermissionModeRef.current ?? permissionMode)
      : permissionMode

  const applyPermissionMode = useCallback(
    async (mode: PermissionMode): Promise<void> => {
      if (currentTopicIdRef.current == null) {
        // Blank session: keep the choice as a draft. The page writes it onto the topic it creates
        // on the first send; the global "new session default" is set only in Settings → Agent.
        onPendingPermissionModeChange?.(mode)
        setPermissionOpen(false)
        return
      }
      setSavingPermission(true)
      try {
        const state = await harnessApi.harness.setPermission({
          topicId: currentTopicIdRef.current,
          mode,
          scope: 'topic'
        })
        setPermissionMode(state.mode)
        setPermissionOpen(false)
      } catch {
        message.error(t('harness.permission.switchFailed'))
      } finally {
        setSavingPermission(false)
      }
    },
    [message, t, onPendingPermissionModeChange]
  )

  /** Select a mode: full access needs an explicit risk confirmation, others switch directly */
  const selectPermissionMode = useCallback(
    (mode: PermissionMode): void => {
      if (mode === effectivePermissionMode) {
        setPermissionOpen(false)
        return
      }
      if (mode === 'danger-full-access') {
        setPermissionOpen(false)
        setConfirmFullAccess(true)
        return
      }
      void applyPermissionMode(mode)
    },
    [effectivePermissionMode, applyPermissionMode]
  )

  /** Persist a session-level selection: saved immediately for an existing session; for a new session the main process writes it with the first turn */
  const persistSelection = (selection: AgentSelectionView): void => {
    emitSelection(selection)
    if (currentTopicId == null) return
    void harnessApi.harness
      .setTopicAgentSelection(currentTopicId, selection)
      .catch(() => message.error(t('harness.input.pickerSaveFailed')))
  }

  /** Tools: enabled per session (defaults to following the main agent; changes apply to this session's next turn) */
  /** Unchecking an auto item drops its panel pack so the badge cannot return next turn. */
  const clearAutoPanelPack = async (value: string): Promise<void> => {
    const packId = autoPanelPacks.get(value)
    if (!packId || currentTopicId == null) return
    try {
      const current = await harnessApi.harness.getTopicToolPacks(currentTopicId)
      const next = (current?.panelPacks ?? []).filter((id) => id !== packId)
      await harnessApi.harness.setTopicPanelPacks(currentTopicId, next)
      setAutoPanelValues((prev) => {
        const copy = new Set(prev)
        for (const [member, owner] of autoPanelPacks) if (owner === packId) copy.delete(member)
        return copy
      })
      setAutoPanelPacks((prev) => {
        const copy = new Map(prev)
        for (const [member, owner] of copy) if (owner === packId) copy.delete(member)
        return copy
      })
    } catch (err) {
      console.warn('[harness-input] Failed to clear panel pack:', err)
    }
  }

  const toggleTool = (name: string): void => {
    const wasSelected = selectedTools.includes(name) || autoPanelValues.has(name)
    const next = wasSelected
      ? selectedTools.filter((item) => item !== name)
      : [...selectedTools, name]
    setSelectedTools(next)
    persistSelection({ tools: next, skills: selectedSkills, mcpTools: selectedMcp })
    if (wasSelected) void clearAutoPanelPack(name)
  }

  /** Skills: enabled per session (new skills are off by default and must be checked here) */
  const toggleSkill = (id: string): void => {
    const wasSelected = selectedSkills.includes(id) || autoPanelValues.has(id)
    const next = wasSelected
      ? selectedSkills.filter((item) => item !== id)
      : [...selectedSkills, id]
    setSelectedSkills(next)
    persistSelection({ tools: selectedTools, skills: next, mcpTools: selectedMcp })
    if (wasSelected) void clearAutoPanelPack(id)
  }

  /** MCP: check servers per session (stored as group values, expanded into concrete tools by the main process on mount) */
  const toggleMcp = (value: string): void => {
    const wasSelected = selectedMcp.includes(value) || autoPanelValues.has(value)
    const next = wasSelected
      ? selectedMcp.filter((item) => item !== value)
      : [...selectedMcp, value]
    setSelectedMcp(next)
    persistSelection({ tools: selectedTools, skills: selectedSkills, mcpTools: next })
    if (wasSelected) void clearAutoPanelPack(value)
  }

  /** Flattened options: shared by current-model lookup, keyboard navigation and search results */
  const flatOptions = useMemo(
    () =>
      groupedProviderOptions.flatMap((group) =>
        group.options.map((option) => ({ ...option, groupLabel: group.label }))
      ),
    [groupedProviderOptions]
  )

  const selectedOption = useMemo(
    () => flatOptions.find((option) => option.value === selectedProviderId) ?? null,
    [flatOptions, selectedProviderId]
  )

  /** Effort levels declared by the current model profile (empty = no thinking levels, so the "reasoning effort" row is hidden) */
  const effortLevels = selectedOption?.effortLevels ?? []
  const currentEffort = selectedOption?.reasoningEffort ?? null
  /**
   * Effectively applied level: the explicitly selected one if any, otherwise the model's default
   * "medium thinking" level (same algorithm as the fallback in the main process's thinking-params,
   * so what the UI shows is exactly what gets sent).
   */
  const effectiveEffort = currentEffort ?? defaultReasoningEffort(effortLevels)

  /** Model search: filter by display name and protocol name, keeping the grouping */
  const filteredGroups = useMemo(() => {
    const query = modelQuery.trim().toLowerCase()
    if (!query) return groupedProviderOptions
    return groupedProviderOptions
      .map((group) => ({
        label: group.label,
        options: group.options.filter(
          (option) =>
            option.label.toLowerCase().includes(query) ||
            option.providerType.toLowerCase().includes(query)
        )
      }))
      .filter((group) => group.options.length > 0)
  }, [groupedProviderOptions, modelQuery])

  /** Flatten the search results (the keyboard index uses it, matching render order) */
  const filteredOptions = useMemo(
    () => filteredGroups.flatMap((group) => group.options),
    [filteredGroups]
  )

  const closeMenu = useCallback((): void => {
    setMenuOpen(false)
    setMenuView('root')
    setModelQuery('')
  }, [])

  const openModelList = useCallback((): void => {
    setMenuView('model')
    setModelQuery('')
    // Highlight the current model on open (the query was just cleared, so index into the full list)
    setActiveIndex(
      Math.max(
        0,
        flatOptions.findIndex((o) => o.value === selectedProviderId)
      )
    )
  }, [flatOptions, selectedProviderId])

  const handleMenuOpenChange = useCallback((open: boolean): void => {
    setMenuOpen(open)
    if (open) {
      setMenuView('root')
      setModelQuery('')
    }
  }, [])

  const selectModel = useCallback(
    (value: number): void => {
      onSelectProvider(value)
      closeMenu()
    },
    [onSelectProvider, closeMenu]
  )

  /**
   * Write the reasoning effort into the model's own config column (provider.reasoning_effort); the
   * main process translates it per protocol family. After saving, the providers-changed broadcast
   * refreshes the list. Levels come only from the model profile (the panel no longer offers a
   * "default/unset" item), so only concrete levels are written here.
   */
  const selectEffort = useCallback(
    async (level: string): Promise<void> => {
      if (selectedProviderId == null) return
      setSavingEffort(true)
      try {
        await window.api.providers.update(selectedProviderId, { reasoning_effort: level })
      } catch {
        message.error(t('harness.input.effortSaveFailed'))
      } finally {
        setSavingEffort(false)
        closeMenu()
      }
    },
    [selectedProviderId, message, t, closeMenu]
  )

  /** Model list keyboard handling: ↑/↓ to move, Enter to select, Esc to go back one level */
  const handleModelListKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setMenuView('root')
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        if (filteredOptions.length === 0) return
        const delta = e.key === 'ArrowDown' ? 1 : -1
        setActiveIndex((prev) => {
          const next = prev + delta
          if (next < 0) return filteredOptions.length - 1
          if (next >= filteredOptions.length) return 0
          return next
        })
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const picked = filteredOptions[activeIndex]
        if (picked) selectModel(picked.value)
      }
    },
    [filteredOptions, activeIndex, selectModel]
  )

  const selectedProviderType = useMemo(() => {
    if (selectedProviderId == null) return ''
    for (const group of groupedProviderOptions) {
      for (const opt of group.options) {
        if (opt.value === selectedProviderId) return opt.providerType
      }
    }
    return ''
  }, [selectedProviderId, groupedProviderOptions])

  const SelectedIcon = providerIconMap[selectedProviderType]
  const selectedColor = getProviderColor(selectedProviderType, isDarkMode)

  // External callbacks go through refs: the editor is created once, so prop changes cannot rebuild it
  const onInputChangeRef = useRef(onInputChange)
  onInputChangeRef.current = onInputChange
  const onKeyDownRef = useRef(onKeyDown)
  onKeyDownRef.current = onKeyDown
  /** Pending quotes readable from the one-time TipTap update callback / history restore paths */
  const pendingQuotesRef = useRef(pendingQuotes)
  pendingQuotesRef.current = pendingQuotes
  const onRemoveQuoteRef = useRef(onRemoveQuote)
  onRemoveQuoteRef.current = onRemoveQuote
  /**
   * Suppresses the "chip disappeared" feedback while the composer itself is rewriting the chip
   * (insert / replace / external clear). Without it a programmatic removal would look like the user
   * deleted the chip and would clear the pending quote the page just attached.
   */
  const suppressQuoteRemovalRef = useRef(false)

  const editorRef = useRef<Editor | null>(null)

  // ── Input history (↑/↓ to switch): globally shared, persisted in localStorage, recorded into
  // inputHistoryRef by handleSend ──
  // historyIndexRef: -1 = not browsing, 0..n-1 = points at a history entry;
  // Trigger: ↑/↓ are only taken over when the input is empty (ed.isEmpty); once the user has typed
  // something, the default caret movement is kept.
  const historyIndexRef = useRef(-1)
  // Refresh the custom caret after switching entries (updateCaret is defined below; calling it via
  // ref avoids declaration-order issues)
  const updateCaretRef = useRef<() => void>(() => {})

  /** Text serialization matching onUpdate: hardBreak→newline, fileRef→path (folders get a `/`),
   * quoteRef→'' (the quote is carried by the page and composed at send time, not typed text) */
  const getEditorText = useCallback((ed: Editor): string => {
    return ed
      .getText({
        blockSeparator: '\n',
        textSerializers: {
          hardBreak: () => '\n',
          fileRef: ({ node }) => fileRefText(node.attrs.path ?? '', node.attrs.isDirectory),
          quoteRef: () => ''
        }
      })
      .replace(/\n+$/, '')
  }, [])

  /** Move the caret line by line, textarea style.
   * Every newline in the input is a hardBreak and the whole document is a single textblock, so
   * ProseMirror's default ↑/↓ is block-level movement (jumping to paragraph start/end); here the
   * caret is positioned per line using screen coordinates. */
  const moveCursorByLine = useCallback((view: EditorView, dir: -1 | 1): boolean => {
    const { state } = view
    if (!state.selection.empty) return false
    const lineHeight = parseFloat(getComputedStyle(view.dom).lineHeight) || 19
    const coords = view.coordsAtPos(state.selection.$head.pos)
    const hit = view.posAtCoords({ left: coords.left, top: coords.top + dir * lineHeight })
    if (!hit) return true // ↑ on the first line / ↓ on the last: consume but do not move, avoiding a jump to paragraph start/end
    // Height difference from the current line is under half a line → still the same line (coords
    // clamped) → do not move
    const hitCoords = view.coordsAtPos(hit.pos)
    if (Math.abs(hitCoords.top - coords.top) < lineHeight * 0.5) return true
    const bias = dir > 0 ? 1 : -1 // ↓ to line start, ↑ to line end (textarea convention)
    view.dispatch(
      state.tr.setSelection(TextSelection.near(state.doc.resolve(hit.pos), bias)).scrollIntoView()
    )
    return true
  }, [])

  /** Switch input history with ↑/↓ (caller guarantees the input is empty); returns whether the key was consumed */
  const navigateHistory = useCallback(
    (dir: -1 | 1): boolean => {
      const ed = editorRef.current
      if (!ed) return false
      const history = inputHistoryRef.current
      if (history.length === 0) return false

      let next = historyIndexRef.current
      if (dir === -1) {
        // ↑: step back one entry at a time when the input is empty (newest → older);
        // pressing ↑ again past the oldest entry cycles back to the empty draft (symmetric with ↓
        // going past the newest entry)
        if (next === -1) {
          next = history.length - 1
        } else {
          next -= 1
          if (next < 0) next = -1
        }
        if (next === historyIndexRef.current) return false
      } else {
        // ↓: move to a newer history entry; past the newest one, return to the empty draft
        if (next === -1) return false
        next += 1
        if (next >= history.length) next = -1
      }

      historyIndexRef.current = next
      const text = next === -1 ? '' : history[next]
      // Restore with `@` mentions recognized as chips (the history stores the serialized draft)
      const nodes = draftContentNodes(ed, text)
      // emitUpdate:false: keeps onUpdate from treating it as a user edit and resetting browse state
      ed.commands.setContent(
        {
          type: 'doc',
          content: [{ type: 'paragraph', content: nodes.map((n) => n.toJSON()) }]
        },
        { emitUpdate: false }
      )
      // History navigation replaces the doc, chips included; keep every pending quote visible
      const quotes = pendingQuotesRef.current
      if (quotes.length > 0) {
        suppressQuoteRemovalRef.current = true
        try {
          syncQuoteChips(ed, quotes)
        } finally {
          suppressQuoteRemovalRef.current = false
        }
      }
      ed.commands.focus('end')
      // setContent does not trigger onUpdate, so sync the parent's inputValue manually
      onInputChangeRef.current(getEditorText(ed))
      requestAnimationFrame(() => updateCaretRef.current())
      return true
    },
    [inputHistoryRef, getEditorText]
  )

  // ── Pasted attachments: convert clipboard files/images into attachments (the same Attachment
  // structure as the upload button) ──
  // Image: read the content as a dataUrl (matching the image branch of select-image-file)
  // Non-image: take the real disk path (matching the non-image branch: the dataUrl is the path);
  //            when no path is available (e.g. a diskless source copied from another app), suggest
  //            dragging or uploading instead.
  const handlePasteFiles = useCallback(
    async (files: File[]) => {
      const added: Attachment[] = []
      for (const file of files) {
        const isImage =
          file.type.startsWith('image/') || /\.(png|jpe?g|gif|bmp|webp|svg|ico)$/i.test(file.name)
        if (isImage) {
          // Same as the upload button: image attachments are rejected for non-vision models
          if (!modelSupportsVision) {
            message.warning(t('harness.input.visionUnsupported'))
            continue
          }
          try {
            const dataUrl = await readFileAsDataUrl(file)
            added.push({
              dataUrl,
              fileName: file.name || t('harness.input.pasteImageFallbackName'),
              isImage: true
            })
          } catch {
            message.error(t('harness.input.imageReadFailed', { name: file.name }))
          }
        } else {
          const realPath = window.api.file.getPathForFile(file)
          if (realPath) {
            added.push({ dataUrl: realPath, fileName: file.name, isImage: false })
          } else {
            message.warning(t('harness.input.filePathUnavailable', { name: file.name }))
          }
        }
      }
      if (added.length > 0) onAttachmentsChange([...attachments, ...added])
    },
    [attachments, onAttachmentsChange, modelSupportsVision, message, t]
  )
  // Same as above: the editor is created once, so handlePaste reads the latest implementation via ref
  const handlePasteFilesRef = useRef(handlePasteFiles)
  handlePasteFilesRef.current = handlePasteFiles

  // ── `/` command palette (goal / plan) ─────────────────────────────────────────────────────
  // Only opened when the input starts with `/`.
  const [slashOpen, setSlashOpen] = useState(false)
  const [slashQuery, setSlashQuery] = useState('')
  const [slashIndex, setSlashIndex] = useState(0)
  /** After the user closes it with Esc, do not reopen it until the text no longer starts with `/` */
  const [slashDismissed, setSlashDismissed] = useState(false)
  const slashMenuRef = useRef<HTMLDivElement | null>(null)
  /** Outer composer element (detects whether a click landed inside the input: clicking the input does not close the menu) */
  const composerRef = useRef<HTMLDivElement | null>(null)

  const slashRows = useMemo(() => filterSlashCommands((key) => t(key), slashQuery), [slashQuery, t])
  /** Read the latest state in key handlers (the editor is created once, so closures do not update on re-render) */
  const slashRef = useRef<{
    open: boolean
    index: number
    rows: HarnessSlashCommandDef[]
  }>({ open: false, index: 0, rows: [] })
  slashRef.current = { open: slashOpen, index: slashIndex, rows: slashRows }

  /** Previous query: reset the highlight to the first row when the query changes */
  const previousSlashQueryRef = useRef('')
  /**
   * Value `pickSlashCommand` wrote into the composer: the run of the effect below that this write
   * triggers is ours, not the user typing — the editor may still hold the old `/goal…` text and
   * would otherwise reopen the palette right after picking a row (seen with a draft behind the
   * caret, 2026-11-30).
   */
  const slashPickedTargetRef = useRef<string | null>(null)

  // ── `@` file reference picker ─────────────────────────────────────────────────────────────
  // Opened by typing `@` **anywhere** in the input (previously a file could only be referenced by
  // dragging it in — user request 2026-11-30). Files are filtered against a bounded workspace index
  // loaded once per workspace path.
  const [fileMenuOpen, setFileMenuOpen] = useState(false)
  const [fileQuery, setFileQuery] = useState('')
  const [fileIndex, setFileIndex] = useState(0)
  const [fileEntries, setFileEntries] = useState<WorkspaceFileIndexEntry[] | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  /** Bumped when the workspace filesystem changes so an open picker refetches the index */
  const [fileIndexRefresh, setFileIndexRefresh] = useState(0)
  const fileMenuRef = useRef<HTMLDivElement | null>(null)
  /** The editor is created once: the key handler reads the latest list/query through this ref */
  const fileStateRef = useRef<{
    open: boolean
    index: number
    query: string
    rows: WorkspaceFileIndexEntry[]
  }>({ open: false, index: 0, query: '', rows: [] })
  /** After Esc / an outside click, do not reopen until the caret leaves this mention token */
  const fileDismissedRef = useRef(false)
  /** Previous mention query: reset the highlight when the filter changes */
  const previousFileQueryRef = useRef('')
  /** File index cached per workspace path (one main-process walk per workspace) */
  const fileCacheRef = useRef<Map<string, WorkspaceFileIndexEntry[]>>(new Map())
  /**
   * Disk changes (model writes, command execution, external editors) invalidate the cached index:
   * otherwise deleted files/folders keep appearing in the `@` picker until the app restarts.
   * An open picker refetches immediately through the refresh counter.
   */
  useEffect(() => {
    const off = harnessApi.workspace.onFsChanged(() => {
      fileCacheRef.current.clear()
      setFileIndexRefresh((value) => value + 1)
    })
    return off
  }, [])
  /** Assigned once `pickFileMention` exists (it needs `insertFileRef`, defined further down) */
  const pickFileMentionRef = useRef<(entry: WorkspaceFileIndexEntry) => void>(() => {})
  /** Assigned once `enterFileMentionDirectory` exists (Tab on a folder) */
  const enterFileMentionDirectoryRef = useRef<(entry: WorkspaceFileIndexEntry) => void>(() => {})

  const fileRows = useMemo(
    () => rankWorkspaceFiles(fileEntries ?? [], fileQuery),
    [fileEntries, fileQuery]
  )
  fileStateRef.current = {
    open: fileMenuOpen,
    index: fileIndex,
    query: fileQuery,
    rows: fileRows
  }

  /**
   * Re-evaluate the mention under the caret.
   *
   * Called on text changes and on caret moves: the token is "text from the input start to the
   * caret", so moving the caret out of it must close the picker (otherwise Enter would reference a
   * file for text the caret is no longer in).
   */
  const syncFileMention = useCallback((): void => {
    if (simpleMode) {
      setFileMenuOpen(false)
      return
    }
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) {
      setFileMenuOpen(false)
      return
    }
    let before = ''
    try {
      before = mentionTextBeforeCaret(ed.state.doc, ed.state.selection.from)
    } catch {
      setFileMenuOpen(false)
      return
    }
    const query = parseMentionQuery(before)
    if (query === null) {
      setFileMenuOpen(false)
      fileDismissedRef.current = false
      previousFileQueryRef.current = ''
      return
    }
    if (fileDismissedRef.current) return
    if (previousFileQueryRef.current !== query) {
      previousFileQueryRef.current = query
      setFileIndex(0)
    }
    // Both palettes share the same host: only one can be open
    setSlashOpen(false)
    setFileQuery(query)
    setFileMenuOpen(true)
  }, [simpleMode])
  const syncFileMentionRef = useRef(syncFileMention)
  syncFileMentionRef.current = syncFileMention

  // Text changed (typing / paste / programmatic clear)
  useEffect(() => {
    syncFileMention()
  }, [inputValue, syncFileMention])

  // A different workspace: drop the previous index so the next open loads the right one
  useEffect(() => {
    setFileEntries(workspacePath ? (fileCacheRef.current.get(workspacePath) ?? null) : null)
  }, [workspacePath])

  // Load the bounded index when the picker opens and always revalidate it against disk (deleted or
  // renamed entries must disappear). Cached rows render immediately while the fresh walk runs.
  // The workspace path prop can still be empty right after a mode switch: the IPC resolves the
  // active workspace in the main process, so the request works and its `root` becomes the cache key.
  useEffect(() => {
    if (!fileMenuOpen) return
    const cached = workspacePath ? fileCacheRef.current.get(workspacePath) : undefined
    if (cached) {
      setFileEntries(cached)
      setFileLoading(false)
    } else {
      setFileLoading(true)
    }
    let cancelled = false
    void harnessApi.workspace
      .listFiles()
      .then((result) => {
        const key = result.root || workspacePath
        if (key) fileCacheRef.current.set(key, result.entries)
        if (workspacePath && key !== workspacePath) {
          fileCacheRef.current.set(workspacePath, result.entries)
        }
        if (!cancelled) setFileEntries(result.entries)
      })
      .catch(() => {
        if (!cancelled && !cached) setFileEntries([])
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [fileMenuOpen, workspacePath, fileIndexRefresh])

  // Click outside the panel and the composer: close, and do not reopen until the token changes
  useEffect(() => {
    if (!fileMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (fileMenuRef.current?.contains(target)) return
      if (composerRef.current?.contains(target)) return
      setFileMenuOpen(false)
      fileDismissedRef.current = true
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [fileMenuOpen])

  useEffect(() => {
    if (simpleMode) {
      setSlashOpen(false)
      return
    }
    if (slashPickedTargetRef.current !== null) {
      const target = slashPickedTargetRef.current
      slashPickedTargetRef.current = null
      if (inputValue === target) {
        setSlashOpen(false)
        return
      }
      // The page replaced the value again (goal compose prefilled a saved objective): fall through
      // and evaluate the new state normally
    }
    // The editor's first inline node must be **text starting with `/`**: a file-reference chip's
    // serialized path also starts with `/` (`/uploads/...`), so looking only at inputValue would
    // mistake "chip at the start" for command input.
    const ed = editorRef.current
    const firstInline = ed?.state.doc.firstChild?.firstChild
    const startsWithSlashText =
      !!firstInline && firstInline.isText && (firstInline.text ?? '').startsWith('/')
    /**
     * The query is the text from the start of the input up to the **caret**, not the whole input.
     *
     * With a draft after the caret (put the caret at the start of an existing line and type `/`),
     * the rest of the line used to be read as the command: it contains spaces, so `parseSlashQuery`
     * rejected it and the palette never opened (reported 2026-11-30: "typing / at the start does not work when there is
     * text after it"). Only what was actually typed before the caret can be a command.
     */
    const textBeforeCaret =
      ed && startsWithSlashText ? ed.state.doc.textBetween(0, ed.state.selection.from, '\n') : null
    const query =
      textBeforeCaret != null && !textBeforeCaret.includes('\n')
        ? parseSlashQuery(textBeforeCaret)
        : null
    if (query === null) {
      setSlashOpen(false)
      setSlashDismissed(false)
      previousSlashQueryRef.current = ''
      return
    }
    if (slashDismissed) return
    if (previousSlashQueryRef.current !== query) {
      previousSlashQueryRef.current = query
      setSlashIndex(0)
    }
    // Both palettes share the same host: only one can be open
    setFileMenuOpen(false)
    setSlashQuery(query)
    setSlashOpen(true)
  }, [inputValue, simpleMode, slashDismissed])

  // Close when clicking outside the menu and the composer
  useEffect(() => {
    if (!slashOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (slashMenuRef.current?.contains(target)) return
      if (composerRef.current?.contains(target)) return
      setSlashOpen(false)
      setSlashDismissed(true)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [slashOpen])

  /**
   * Pick a command: consume the `/` plus the query first (the palette is not a normal message),
   * then run the action.
   *
   * Only the prefix before the caret is consumed: `/plan` typed in front of a draft must keep that
   * draft (the palette itself never contains it), otherwise the command would silently delete text
   * the user had already written.
   *
   * The prefix is deleted **in the document**. Rebuilding the draft from plain text (the previous
   * approach) dropped every file-reference chip: `/plan` typed in front of `@file` turned the chip
   * into bare text (it even lost the path, because `textBetween` does not serialize atom nodes).
   * Deleting the range keeps the rest of the document — chips included — untouched.
   *
   * Goal and plan have both moved to the inline area above the input: this only hands the action to
   * the page, and the input no longer owns a goal dialog or a plan badge.
   */
  const pickSlashCommand = useCallback(
    (id: HarnessSlashCommandId): void => {
      setSlashOpen(false)
      setSlashDismissed(false)
      setSlashQuery('')
      setSlashIndex(0)
      previousSlashQueryRef.current = ''
      const ed = editorRef.current
      let remaining = ''
      if (ed && !ed.isDestroyed) {
        try {
          const { state } = ed
          let tr = state.tr.delete(0, state.selection.from)
          // Spaces between the command and the draft are not part of the command
          const firstInline = tr.doc.firstChild?.firstChild
          const leading = firstInline?.isText ? /^[ \t\u3000]+/.exec(firstInline.text ?? '') : null
          if (leading) tr = tr.delete(0, leading[0].length)
          // The parent value is synced below: the dispatch must not fire onUpdate on its own
          ed.view.dispatch(tr.setMeta('preventUpdate', true))
          remaining = getEditorText(ed)
          ed.commands.focus('start')
        } catch {
          // Editor tearing down: nothing after the caret to preserve
          remaining = ''
        }
      }
      // The write below must not be mistaken for typing: the editor still holds `/goal…` for this
      // render, and the palette would reopen (see slashPickedTargetRef)
      slashPickedTargetRef.current = remaining
      onInputChangeRef.current(remaining)
      // Goal / plan work in a blank session too: the page materializes the topic on demand, so
      // do not block the command here just because no topic exists yet.
      if (id === 'goal') {
        onGoalCommand?.(remaining)
        return
      }
      onPlanCommand?.()
    },
    [getEditorText, onGoalCommand, onPlanCommand]
  )
  // The editor's keydown handler is created once: read the latest implementation via ref
  const pickSlashRef = useRef(pickSlashCommand)
  pickSlashRef.current = pickSlashCommand

  const editor = useEditor(
    {
      extensions: [
        Document,
        Paragraph,
        Text,
        HardBreak,
        History,
        Placeholder.configure({ placeholder: placeholder ?? t('harness.input.placeholder') }),
        BaseKeymap,
        FileRef,
        QuoteRef
      ],
      content: '',
      editorProps: {
        // Enter sends (Shift+Enter inserts a line break via HardBreak); do not intercept during IME composition
        handleKeyDown: (view, event) => {
          if (event.isComposing || event.keyCode === 229) return false
          // While the `@` file picker is open it owns the navigation keys: ↑/↓ move the highlight,
          // Enter selects the highlighted entry (file or folder), Tab enters a folder (or selects a
          // file), Esc closes. Enter must not send the message while a row is highlighted.
          if (fileStateRef.current.open) {
            const rows = fileStateRef.current.rows
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              if (rows.length > 0) {
                const delta = event.key === 'ArrowDown' ? 1 : -1
                setFileIndex((fileStateRef.current.index + delta + rows.length) % rows.length)
              }
              return true
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              // The picker owns these keys even while its rows are still loading (or the filter has
              // no match): falling through would send the message with the raw `@query`, which is
              // exactly the "two references / full path in the prompt" report (2026-12-12).
              event.preventDefault()
              const row = rows[Math.min(fileStateRef.current.index, Math.max(0, rows.length - 1))]
              if (row) {
                // Tab walks into a folder and keeps the picker open at its children; Enter selects
                // the highlighted entry — folders included (a folder chip references the folder
                // itself). Tab on a file still accepts that file.
                if (event.key === 'Tab' && row.isDirectory) {
                  enterFileMentionDirectoryRef.current(row)
                } else {
                  pickFileMentionRef.current(row)
                }
              }
              return true
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              setFileMenuOpen(false)
              fileDismissedRef.current = true
              return true
            }
          }
          // While the `/` palette is open, handle keys first: ↑/↓ move the highlight, Enter / Tab
          // picks, Esc closes. Picking runs a command action rather than sending a message — the
          // palette is not plain text.
          if (slashRef.current.open) {
            const rows = slashRef.current.rows
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              if (rows.length > 0) {
                const delta = event.key === 'ArrowDown' ? 1 : -1
                setSlashIndex((slashRef.current.index + delta + rows.length) % rows.length)
              }
              return true
            }
            if ((event.key === 'Enter' || event.key === 'Tab') && rows.length > 0) {
              event.preventDefault()
              const row = rows[Math.min(slashRef.current.index, rows.length - 1)]
              if (row) pickSlashRef.current(row.id)
              return true
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              setSlashOpen(false)
              setSlashDismissed(true)
              return true
            }
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            onKeyDownRef.current(event as unknown as React.KeyboardEvent<HTMLDivElement>)
            return true
          }
          // ↑/↓ switch history: an empty input enters browsing (loads the newest entry), and in
          // browse state (content non-empty but not typed by the user) ↑/↓ keep stepping through
          // entries; manual editing leaves browse state. When the content is non-empty and not in
          // browse state, use textarea-style line-by-line caret movement instead (avoiding PM's
          // single-textblock jump to paragraph start/end).
          if (
            !event.shiftKey &&
            !event.altKey &&
            (event.key === 'ArrowUp' || event.key === 'ArrowDown')
          ) {
            const ed = editorRef.current
            if (!ed) return false
            const dir = event.key === 'ArrowUp' ? -1 : 1
            const browsing = historyIndexRef.current !== -1
            const takeHistory = (dir === -1 && (ed.isEmpty || browsing)) || (dir === 1 && browsing)
            if (takeHistory && navigateHistory(dir)) {
              event.preventDefault()
              return true
            }
            // Not in browse state (the user has typed content): move the caret line by line and
            // never switch history. If the view is unavailable (editor destroy race), give up and
            // fall back to default behavior.
            if (ed.isDestroyed) return false
            try {
              if (moveCursorByLine(ed.view, dir)) {
                event.preventDefault()
                return true
              }
            } catch {
              return false
            }
          }
          // With the caret right next to a file-reference chip, Backspace/Delete removes it in one
          // press (ProseMirror selects it first by default)
          if ((event.key === 'Backspace' || event.key === 'Delete') && view.state.selection.empty) {
            const { $from } = view.state.selection
            const node = event.key === 'Backspace' ? $from.nodeBefore : $from.nodeAfter
            if (node && node.isAtom && node.type.name === 'fileRef') {
              event.preventDefault()
              const from = event.key === 'Backspace' ? $from.pos - node.nodeSize : $from.pos
              view.dispatch(view.state.tr.deleteRange(from, from + node.nodeSize))
              return true
            }
          }
          // Left/Right arrows step straight over a chip (ProseMirror selects a selectable atom
          // first by default, requiring two presses; here one press crosses it when the caret is
          // adjacent; Shift+arrow keeps the default selection extension).
          if (
            !event.shiftKey &&
            (event.key === 'ArrowRight' || event.key === 'ArrowLeft') &&
            view.state.selection.empty
          ) {
            const { $from } = view.state.selection
            const node = event.key === 'ArrowRight' ? $from.nodeAfter : $from.nodeBefore
            if (node && node.isAtom && node.type.name === 'fileRef') {
              event.preventDefault()
              const delta = event.key === 'ArrowRight' ? node.nodeSize : -node.nodeSize
              view.dispatch(
                view.state.tr.setSelection(
                  TextSelection.near(view.state.doc.resolve($from.pos + delta))
                )
              )
              return true
            }
          }
          return false
        },
        // Fully take over drop: dragged file references are always inserted as chips by the
        // container's onDrop, avoiding ProseMirror's default text/plain insertion and double inserts.
        handleDrop: () => true,
        // When the clipboard holds files/images, convert them to attachments first (Ctrl+V paste
        // upload); only plain text falls through to text paste.
        // Paste plain text: split on \n and insert line by line (line breaks as hardBreak, keeping
        // the DOM flat).
        // Note: do not use insertContent(array) (it drops hardBreak); use the native tr.insert.
        handlePaste: (_view, event) => {
          const pastedFiles = Array.from(event.clipboardData?.files ?? [])
          if (pastedFiles.length > 0) {
            event.preventDefault()
            void handlePasteFilesRef.current(pastedFiles)
            return true
          }
          const text = event.clipboardData?.getData('text/plain')
          if (text === undefined) return false
          event.preventDefault()
          const ed = editorRef.current
          if (!ed || !text) return true
          const lines = text.replace(/\r\n?/g, '\n').split('\n')
          const content: ProseMirrorNode[] = []
          lines.forEach((line, i) => {
            if (i > 0) content.push(ed.schema.nodes.hardBreak.create())
            if (line) content.push(ed.schema.text(line))
          })
          let tr = ed.state.tr
          if (!ed.state.selection.empty) tr = tr.deleteSelection()
          tr = tr.insert(tr.selection.from, content)
          // Dispatch through the event's own view (the real one) to avoid the editor.view proxy,
          // which may be in a destroy race
          _view.dispatch(tr)
          return true
        }
      },
      onUpdate: ({ editor, transaction }) => {
        // A stale editor instance (the previous topic's composer being torn down, or its queued
        // clearContent) must not write into the composer of the topic that is now open. That late
        // empty update was resetting the freshly restored draft to '' right after it was loaded.
        if (editor.isDestroyed) return
        if (editorRef.current && editorRef.current !== editor) return
        // TipTap also emits `update` for non-content changes: `setEditable` emits an unchanged
        // transaction explicitly. On composer mount that event carries the empty initial document
        // and overwrote the page's restored draft with '' (the draft loss when the inline approval
        // panel unmounted the input and then restored it). Only real document changes are user
        // content updates / quote-chip removals.
        if (transaction && !transaction.docChanged) return
        // textSerializers: hardBreak outputs a newline and fileRef outputs its path, so the sent text
        // matches what is on screen. Note: the v3 serializer argument is a `{ node }` object, not
        // the node itself.
        const text = getEditorText(editor)
        // Manual edit while browsing history: leave browse state (after editing, the content is
        // non-empty and not in browse state, so ↑/↓ no longer switch). Programmatic switches use
        // setContent(emitUpdate:false) and never reach here.
        if (historyIndexRef.current !== -1) {
          historyIndexRef.current = -1
        }
        onInputChangeRef.current(text)
        // Quote chips are not editor text, so removing one does not change `text`. Report every
        // chip that disappeared separately; programmatic chip rewrites are suppressed by the sync
        // effect, so a report here can only come from a user deletion.
        if (!suppressQuoteRemovalRef.current) {
          const expected = pendingQuotesRef.current
          if (expected.length > 0) {
            const present = new Set(quoteChipIds(editor))
            for (const quote of expected) {
              if (!present.has(quote.id)) onRemoveQuoteRef.current(quote.id)
            }
          }
        }
      },
      onSelectionUpdate: ({ editor: current }) => {
        // The `@` token is defined the same way ("text from the input start to the caret"), so a
        // caret move must re-evaluate it: leaving the token closes the picker, entering one opens it.
        syncFileMentionRef.current()
        // The `/` query is defined as "text from the input start to the caret". Moving the caret out
        // of that prefix (e.g. to the end of a long draft) leaves no command behind, so close the
        // palette — otherwise Enter would still pick a row for text the user is no longer editing.
        if (!slashRef.current.open) return
        const textBefore = current.state.doc.textBetween(0, current.state.selection.from, '\n')
        if (textBefore.includes('\n') || parseSlashQuery(textBefore) === null) {
          setSlashOpen(false)
        }
      }
      // deps=[]: the editor is created only once. @tiptap/react v3's useEditor re-schedules a 1ms
      // delayed destroy timer (scheduleDestroy) on every render; if two renders are more than 1ms
      // apart (e.g. heavy work such as evaluating the editor chunk during a page switch occupies the
      // main thread), the timer fires before the next render and destroys the editor, after which any
      // view access throws "The editor view is not available" and the whole React tree unmounts and
      // crashes. Passing an explicit empty dependency array schedules that timer only on real
      // unmount, removing the race at its source.
    },
    []
  )
  editorRef.current = editor ?? null

  /**
   * Hand the page a live serializer for the current document.
   *
   * It reads `editorRef` at call time, so the send path always sees the latest document (including
   * a quote chip that was just inserted) without recomputing the content on every keystroke. The
   * draft text comes from the same document, so the send path can clear the composer without racing
   * the React `inputValue` state.
   */
  useEffect(() => {
    const ref = sendContentRef
    if (!ref) return
    ref.current = () => {
      const ed = editorRef.current
      if (!ed || ed.isDestroyed) return { content: '', draftText: '' }
      return {
        content: composeEditorContent(ed.state.doc),
        draftText: getEditorText(ed)
      }
    }
    return () => {
      ref.current = null
    }
  }, [sendContentRef, getEditorText])

  /**
   * Clear the composer synchronously for a send.
   *
   * `clearContent(false)` avoids feeding a programmatic deletion through onUpdate; the page's
   * `inputValue` is reset explicitly, and the pending quote removal feedback is suppressed (the
   * page clears the quote list itself). Doing this before the async send is what prevents the last
   * keystroke's `onInputChange` from restoring the sent text in the box.
   */
  useEffect(() => {
    const ref = clearContentRef
    if (!ref) return
    ref.current = () => {
      const ed = editorRef.current
      if (!ed || ed.isDestroyed) return
      suppressQuoteRemovalRef.current = true
      try {
        ed.commands.clearContent(false)
      } finally {
        suppressQuoteRemovalRef.current = false
      }
      historyIndexRef.current = -1
      onInputChangeRef.current('')
      updateCaretRef.current()
    }
    return () => {
      ref.current = null
    }
  }, [clearContentRef])

  /**
   * Keep the editor chips in sync with the page's pending quotes.
   *
   * The page is the owner (it also composes the quotes into the message); this effect is the view
   * side: a newly attached quote becomes a chip at the caret (so it no longer always lands at the
   * start), a removed quote loses exactly its chip, and the others stay where the user put them.
   * Removal feedback is suppressed because `onUpdate` cannot tell a programmatic rewrite from a
   * user deleting a chip.
   */
  useEffect(() => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    suppressQuoteRemovalRef.current = true
    try {
      syncQuoteChips(ed, pendingQuotes)
    } finally {
      suppressQuoteRemovalRef.current = false
    }
    requestAnimationFrame(() => updateCaretRef.current())
  }, [editor, pendingQuotes])

  // Lock the input while plan review is pending: no editing, no sending; review feedback stays in the plan card.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    // emitUpdate=false: editable is not content; emitting an update for it would report an empty
    // text on mount and clear the controlled draft before the restore effect runs.
    editor.setEditable(!locked, false)
  }, [editor, locked])

  // The placeholder must follow external mode changes (normal chat ↔ goal compose): TipTap's
  // Placeholder reads the string only once at creation, so switching into goal mode needs a manual
  // update plus a decoration redraw.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const extension = editor.extensionManager.extensions.find(
      (item) => item.name === 'placeholder'
    ) as { options?: { placeholder?: string } } | undefined
    if (!extension?.options) return
    extension.options.placeholder = placeholder ?? t('harness.input.placeholder')
    editor.view.dispatch(editor.state.tr)
  }, [editor, placeholder, t])
  /**
   * Safely read the editor view DOM.
   * When the view is not mounted or the editor is destroyed, TipTap v3.30's view returns a Proxy
   * with only a few stub fields, and accessing properties such as dom throws (rather than returning
   * null); this uniformly reduces that to "return null when unavailable".
   */
  const getViewDom = useCallback((ed: Editor): HTMLElement | null => {
    if (ed.isDestroyed) return null
    try {
      return ed.view.dom as HTMLElement
    } catch {
      return null
    }
  }, [])

  // ── Custom caret: follows the collapsed selection, fixed CARET_HEIGHT height ──
  // The native contentEditable caret height equals the line height (19px), while a normal input
  // caret is about the font size (14px); with the native caret hidden via caret-color: transparent,
  // a fixed-height caret is drawn here.
  const updateCaret = useCallback(() => {
    const ed = editorRef.current
    const caret = caretRef.current
    if (!ed || !caret) return
    const el = getViewDom(ed)
    if (!el) return

    const sel = window.getSelection()
    const show =
      document.activeElement === el &&
      !!sel &&
      sel.rangeCount > 0 &&
      sel.isCollapsed &&
      el.contains(sel.getRangeAt(0).commonAncestorContainer)
    if (!show) {
      caret.style.display = 'none'
      return
    }

    const range = sel.getRangeAt(0)
    const wrap = caret.parentElement
    if (!wrap) return
    const wrapRect = wrap.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 19
    // Empty content: position at the top-left of the content area (start of the first line), aligned
    // with the placeholder text (same font size, vertically centered in the line)
    const caretAtContentStart = (): { top: number; left: number } => ({
      top: elRect.top - wrapRect.top + (lineHeight - CARET_HEIGHT) / 2,
      left: elRect.left - wrapRect.left
    })

    // Whether the document is truly "empty" is decided by editor.isEmpty
    const isEmpty = ed.isEmpty

    // For a collapsed range right after an inline atom (chip), Chromium returns a zero-height rect;
    // in that case locate the caret at the right edge of the previous measurable element (the chip)
    const measurePrev = (r: Range): { right: number; top: number; height: number } | null => {
      const node = r.startContainer
      const offset = r.startOffset
      if (node.nodeType !== Node.ELEMENT_NODE) return null
      const children = node.childNodes
      for (let i = offset - 1; i >= 0; i--) {
        const c = children[i]
        if (c.nodeType === Node.TEXT_NODE) {
          if (c.textContent && c.textContent.length > 0) {
            const tr = document.createRange()
            tr.setStart(c, c.textContent.length)
            tr.collapse(true)
            const cr = tr.getBoundingClientRect()
            if (cr.height > 0) return { right: cr.left, top: cr.top, height: cr.height }
          }
        } else if (c instanceof HTMLElement) {
          const cr = c.getBoundingClientRect()
          if (cr.width > 0 || cr.height > 0) {
            return { right: cr.right, top: cr.top, height: cr.height }
          }
        }
      }
      return null
    }

    /**
     * Caret right after a hard break (Shift+Enter).
     *
     * Chromium returns no rect for a collapsed range at the start of the line a `<br>` opened, and
     * walking back from there lands on the end of the **previous** line — so the caret appeared to
     * stay on the old line until the first character was typed (reported 2026-11-30). The node after
     * the break is the first thing on the caret's line (for an empty line that is ProseMirror's
     * trailing `<br>`, which does carry a line box), so measure that instead.
     */
    const measureLineAfterBreak = (
      r: Range
    ): { top: number; left: number; height: number } | null => {
      const node = r.startContainer
      const offset = r.startOffset
      let previous: Node | null = null
      if (node.nodeType === Node.ELEMENT_NODE) {
        previous = node.childNodes[offset - 1] ?? null
      } else if (node.nodeType === Node.TEXT_NODE && offset === 0) {
        previous = node.previousSibling
      }
      if (!(previous instanceof HTMLElement) || previous.tagName !== 'BR') return null

      const next =
        node.nodeType === Node.ELEMENT_NODE ? (node.childNodes[offset] ?? null) : node.nextSibling

      let lineRect: DOMRect | null = null
      if (next && next.nodeType === Node.TEXT_NODE) {
        const tr = document.createRange()
        tr.setStart(next, 0)
        tr.collapse(true)
        lineRect = tr.getBoundingClientRect()
      } else if (next instanceof HTMLElement) {
        lineRect = next.getBoundingClientRect()
      }
      if (!lineRect || lineRect.height <= 0) return null
      return { top: lineRect.top, left: lineRect.left, height: lineRect.height }
    }

    let top: number
    let left: number
    const rect = range.getBoundingClientRect()
    if (isEmpty) {
      const p = caretAtContentStart()
      top = p.top
      left = p.left
    } else if (rect.height > 0) {
      // Normal path: use the selection rect; the short caret is vertically centered in the line
      top = rect.top - wrapRect.top
      if (rect.height > CARET_HEIGHT) {
        top += (rect.height - CARET_HEIGHT) / 2
      }
      left = rect.left - wrapRect.left
    } else {
      const afterBreak = measureLineAfterBreak(range)
      if (afterBreak) {
        // The line the hard break opened: its top is the caret's line (not the line above it)
        top = afterBreak.top - wrapRect.top
        if (afterBreak.height > CARET_HEIGHT) {
          top += (afterBreak.height - CARET_HEIGHT) / 2
        }
        left = afterBreak.left - wrapRect.left
      } else {
        // rect invalid (right next to an atom): use the right edge of the previous measurable element (the chip)
        const prev = measurePrev(range)
        if (prev) {
          top = prev.top - wrapRect.top + (prev.height - CARET_HEIGHT) / 2
          left = prev.right - wrapRect.left
        } else {
          const p = caretAtContentStart()
          top = p.top
          left = p.left
        }
      }
    }
    caret.style.display = 'block'
    caret.style.top = `${Math.round(top)}px`
    caret.style.left = `${Math.round(left)}px`
  }, [getViewDom])
  updateCaretRef.current = updateCaret

  /** Restore a serialized draft into the editor (`@` mentions become file chips again) */
  const restorePlainText = useCallback((ed: Editor, text: string): void => {
    const nodes = draftContentNodes(ed, text)
    ed.commands.setContent(
      {
        type: 'doc',
        content: [{ type: 'paragraph', content: nodes.map((n) => n.toJSON()) }]
      },
      { emitUpdate: false }
    )
    // setContent replaces the whole doc, chips included; give every pending quote its chip back
    const quotes = pendingQuotesRef.current
    if (quotes.length > 0) {
      suppressQuoteRemovalRef.current = true
      try {
        syncQuoteChips(ed, quotes)
      } finally {
        suppressQuoteRemovalRef.current = false
      }
    }
    // Re-assert the restored text as the controlled value: a transient empty update emitted while
    // the composer mounts must not leave the page's inputValue pointing at an empty draft.
    onInputChangeRef.current(getEditorText(ed))
  }, [getEditorText])

  // Sync the editor when the parent's inputValue changes (fix: previously only the "became empty →
  // clear editor" direction was handled, so restoring a non-empty cached draft left the editor
  // showing the previous topic's content or blank — a hidden draft that could even be sent blindly):
  // - becomes empty (after sending / on topic switch): clear the typed text (a quote chip is not
  //   text: a quote-only draft keeps its chip until the page clears the quote);
  // - becomes non-empty and differs from the editor content (restoring a cached draft): restore the
  //   editor content, then re-attach the pending quote's chip.
  useEffect(() => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    const currentText = getEditorText(ed)
    if (inputValue === '') {
      if (currentText !== '') {
        // emitUpdate: false — clearing is driven by external state, so do not feed it back through onInputChange
        ed.commands.clearContent(false)
        ed.commands.focus()
        // Reset the history browse position when the input is cleared externally (send/new chat/topic switch)
        historyIndexRef.current = -1
        const quotes = pendingQuotesRef.current
        if (quotes.length > 0) {
          suppressQuoteRemovalRef.current = true
          try {
            syncQuoteChips(ed, quotes)
          } finally {
            suppressQuoteRemovalRef.current = false
          }
        }
      }
    } else if (currentText !== inputValue) {
      restorePlainText(ed, inputValue)
      historyIndexRef.current = -1
    }
    updateCaret()
  }, [editor, inputValue, updateCaret, getEditorText, restorePlainText])

  /**
   * External focus request (plugin row + "new session"): put the caret in the input and **write no
   * content at all**.
   *
   * Why a separate effect: the sync effect above only mirrors "external value → editor" text and
   * never touches focus. This calls only `focus('end')` — on an empty editor that equals "focus and
   * place the caret at the start", so after clicking + the user can just start typing.
   */
  useEffect(() => {
    if (!focusInputToken) return
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    ed.commands.focus('end')
    historyIndexRef.current = -1
    updateCaret()
  }, [focusInputToken, updateCaret])

  /**
   * Proposal chip click: the page has already written the new value; the sync effect above mirrors
   * it into the editor. This effect runs after that one (declaration order), so focusing here lands
   * the caret at the end of the freshly inserted text — the user can edit and send it themselves.
   */
  useEffect(() => {
    if (!prefillFocusToken) return
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    ed.commands.focus('end')
    historyIndexRef.current = -1
    updateCaret()
  }, [prefillFocusToken, updateCaret])

  // Update the caret position when the selection or window size changes
  useEffect(() => {
    const onSelectionChange = (): void => updateCaret()
    const onResize = (): void => updateCaret()
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('resize', onResize)
    updateCaret()
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('resize', onResize)
    }
  }, [updateCaret])

  // Update the caret position when the editor scrolls internally
  useEffect(() => {
    const ed = editor
    if (!ed) return
    const dom = getViewDom(ed)
    if (!dom) return
    dom.addEventListener('scroll', updateCaret)
    return () => dom.removeEventListener('scroll', updateCaret)
  }, [editor, updateCaret, getViewDom])

  /**
   * Insert a file-reference chip with a single transaction.
   *
   * One dispatch matters here: inserting the atom through `insertContent` reported success while
   * the document only kept the surrounding text (the following space write then left a dangling
   * space instead of a chip). A direct `replaceWith` + space + selection is deterministic, and the
   * parent's value sync sees exactly one new text state — no intermediate value that could be
   * restored over the chip.
   *
   * `range` replaces the `@query` token in one step (mention pick); without it the chip goes in at
   * the caret (drag & drop).
   */
  const insertFileRef = useCallback(
    (
      path: string,
      labelOverride?: string,
      isDirectory?: boolean,
      range?: { from: number; to: number }
    ): void => {
      const ed = editorRef.current
      if (!ed || ed.isDestroyed) return
      const chip = fileRefChip(path, labelOverride, isDirectory)
      const { from, to } = range ?? {
        from: ed.state.selection.from,
        to: ed.state.selection.from
      }
      if (from < 0 || to < from || to > ed.state.doc.content.size) return
      const node = ed.schema.nodes.fileRef.create(chip)
      const tr = ed.state.tr.replaceWith(from, to, node)
      const afterChip = from + node.nodeSize
      // A trailing space separates the chip from what follows and lets typing continue naturally
      tr.insert(afterChip, ed.schema.text(' '))
      tr.setSelection(TextSelection.near(tr.doc.resolve(afterChip + 1)))
      ed.view.dispatch(tr)
      ed.commands.focus()
      // Refresh the custom caret: the chip is rendered asynchronously by a React NodeView, so
      // reading the rect immediately after insertion yields the placeholder width (0); wait for
      // rendering to finish (double rAF) before refreshing.
      updateCaret()
      requestAnimationFrame(() => {
        updateCaret()
        requestAnimationFrame(updateCaret)
      })
    },
    [updateCaret]
  )

  /**
   * Replace the `@query` token with a chip for the picked workspace entry.
   *
   * The mention can sit anywhere in the draft, so the token range is derived from the caret
   * (`query.length + 1` includes the `@`). The token is measured live: a keystroke may still be in
   * flight when Enter lands.
   *
   * The chip stores the **virtual** path (`/relPath`), not the index's absolute `path`: that is what
   * drag & drop writes, what the agent mount resolves and what the user expects to read in the
   * prompt (`@/src/a.ts`). Folders reach this path through Enter/click (Tab enters the folder
   * instead).
   */
  const pickFileMention = useCallback(
    (entry: WorkspaceFileIndexEntry): void => {
      const ed = editorRef.current
      setFileMenuOpen(false)
      fileDismissedRef.current = false
      previousFileQueryRef.current = ''
      if (!ed || ed.isDestroyed) return
      const { from } = ed.state.selection
      const liveQuery = parseMentionQuery(mentionTextBeforeCaret(ed.state.doc, from))
      const query = liveQuery ?? fileStateRef.current.query
      const start = Math.max(0, from - query.length - 1)
      const virtualPath = virtualWorkspacePath(entry.relPath)
      insertFileRef(
        virtualPath,
        entry.name,
        entry.isDirectory,
        { from: start, to: from }
      )
    },
    [insertFileRef]
  )
  pickFileMentionRef.current = pickFileMention

  /**
   * Tab on a folder: rewrite the mention to `@<folder relPath>/` and keep the picker open.
   *
   * This is what makes the picker walkable level by level (user request 2026-11-30: "folder files,
   * tab into a directory level by level"): the query's trailing `/` switches the ranking to "direct children of
   * that folder", so each Tab goes one level deeper and Backspace goes one level back to search.
   * The text after the caret is untouched.
   */
  const enterFileMentionDirectory = useCallback(
    (entry: WorkspaceFileIndexEntry): void => {
      const ed = editorRef.current
      if (!ed || ed.isDestroyed) return
      const { from } = ed.state.selection
      const liveQuery = parseMentionQuery(mentionTextBeforeCaret(ed.state.doc, from))
      const query = liveQuery ?? fileStateRef.current.query
      const start = Math.max(0, from - query.length - 1)
      const next = `@${entry.relPath}/`
      const tr = ed.state.tr.insertText(next, start, from)
      tr.setSelection(TextSelection.near(tr.doc.resolve(start + next.length)))
      ed.view.dispatch(tr)
      ed.commands.focus()
      updateCaret()
      requestAnimationFrame(updateCaret)
    },
    [updateCaret]
  )
  enterFileMentionDirectoryRef.current = enterFileMentionDirectory

  // ── Drag and drop handling ──
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setIsDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
  }, [])

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setIsDragOver(false)
      // The workspace explorer also writes `{ path, isDirectory }`: without the kind a dragged
      // folder would serialize as `@path` (no trailing slash) and come back as a file chip.
      const dropped = parseDroppedFileRef(e.dataTransfer)
      if (!dropped) return
      insertFileRef(dropped.path, undefined, dropped.isDirectory ?? undefined)
    },
    [insertFileRef]
  )

  // ── Clicking blank space in the input focuses it and moves the caret to the end (like a normal input) ──
  const handleContainerClick = useCallback(
    (e: React.MouseEvent) => {
      const ed = editorRef.current
      if (!ed) return
      const dom = getViewDom(ed)
      if (!dom) return
      if (dom.contains(e.target as Node)) return
      ed.commands.focus('end')
    },
    [getViewDom]
  )

  // Attachments are content too: an image/document with no text is a valid message. Previously
  // only text counted, so the primary button stayed disabled after an upload and the attachment
  // could never be sent. A quote is content as well: a message that only carries quoted context
  // is valid and must be sendable.
  const hasContent =
    inputValue.trim().length > 0 || attachments.length > 0 || pendingQuotes.length > 0

  /**
   * Primary button semantics (one control, see resolveComposerPrimaryAction):
   * - text/attachments/quote present → send (while generating this joins the interjection queue);
   * - goal running + empty composer → pause the goal;
   * - goal paused/stopped + empty composer → start the goal;
   * - no goal → stop while generating, otherwise send.
   */
  const primaryAction = resolveComposerPrimaryAction({
    hasContent,
    loading: isLoading,
    goal,
    planActive,
    planReviewPending
  })
  const onPrimary =
    primaryAction === 'pause-goal'
      ? (onPauseGoal ?? onStop)
      : primaryAction === 'start-goal' || primaryAction === 'start-plan'
        ? (onStartGoal ?? onSend)
        : primaryAction === 'stop'
          ? onStop
          : onSend
  const primaryHint =
    primaryAction === 'pause-goal'
      ? t('harness.input.pauseGoalTooltip')
      : primaryAction === 'start-goal'
        ? t('harness.input.startGoalTooltip')
        : primaryAction === 'start-plan'
          ? t('harness.input.startPlanTooltip')
          : primaryAction === 'stop'
            ? t('harness.input.stopTooltip')
            : isLoading
              ? t('harness.input.queueTooltip')
              : ''
  /**
   * Only "send" requires content. Stop/pause/start must stay clickable with an empty composer:
   * clearing the input while generating is exactly when the user wants to stop, and the goal
   * controls exist precisely for the empty-composer state. A locked policy disables everything.
   */
  const primaryDisabled =
    locked || primaryAction === 'locked' || (primaryAction === 'send' && !hasContent)

  // Chip theme colors are injected into the FileRef NodeView via CSS variables.
  // Neutral on purpose: the app's chrome is monochrome, and the former blue chip (#93c5fd on
  // #1a2744) was the same foreign accent the goal card had (user feedback 2026-11-30).
  const chipCssVars = useMemo(
    () =>
      ({
        '--file-chip-bg': token.colorFillSecondary,
        '--file-chip-bg-hover': token.colorFill,
        '--file-chip-color': token.colorText,
        '--file-chip-muted': token.colorTextTertiary,
        '--file-chip-border': token.colorBorder,
        '--file-chip-border-hover': token.colorTextQuaternary,
        '--file-chip-ring': token.colorTextQuaternary
      }) as React.CSSProperties,
    [token]
  )

  // ── Model / reasoning effort panel ───────────────────────────────────────────────────────
  // The panel lives in the Popover layer (a portal, outside the input container), so theme
  // variables are written directly on the panel root node.
  const menuVars = {
    '--hmm-bg': token.colorBgElevated,
    '--hmm-border': token.colorBorderSecondary,
    '--hmm-text': token.colorText,
    '--hmm-secondary': token.colorTextSecondary,
    '--hmm-tertiary': token.colorTextTertiary,
    '--hmm-hover': token.colorFillTertiary,
    '--hmm-accent': token.colorPrimary
  } as React.CSSProperties

  const providerOptionIcon = (providerType: string, size: number): React.ReactNode => {
    const Icon = providerIconMap[providerType]
    // Only brand icons take the brand color; without an icon, fall back to ProviderMark's own custom-endpoint primary scale
    const color = getProviderColor(providerType, isDarkMode)
    return Icon ? (
      <Icon style={{ fontSize: size, color: color ?? '#888888' }} />
    ) : (
      <ProviderMark providerType={providerType} size={size} color={color} />
    )
  }

  /**
   * Panel header row (subpage: back + title).
   * **The whole row is the back hit area** (2026-09-27 request: do not make only the small arrow
   * clickable), so this is a full-width button and the arrow is just an icon inside it.
   */
  const menuHeader = (title: string, onBack: () => void): React.ReactNode => (
    <button
      type="button"
      className="hmm-head"
      onClick={onBack}
      aria-label={t('harness.input.back')}
    >
      <RiArrowLeftSLine size={16} className="hmm-back-icon" />
      <span className="hmm-title">{title}</span>
    </button>
  )

  /** One reasoning effort row (a level from the table; "default" is no longer an option — whenever levels exist, one is always in effect) */
  const effortItem = (value: string, label: string): React.ReactNode => {
    const active = effectiveEffort === value
    return (
      <button
        key={value}
        type="button"
        className={`hmm-item${active ? ' is-active' : ''}`}
        disabled={savingEffort}
        onClick={() => void selectEffort(value)}
      >
        <span className="hmm-item-label">{label}</span>
        {active ? <RiCheckLine size={14} className="hmm-item-check" /> : null}
      </button>
    )
  }

  const modelMenu = (
    <div className="harness-model-menu" style={menuVars} data-menu-view={menuView}>
      {menuView === 'root' && (
        <>
          <button type="button" className="hmm-row" onClick={openModelList}>
            <span className="hmm-row-label">{t('harness.input.modelLabel')}</span>
            <span className="hmm-row-value">
              {selectedOption?.label ?? t('harness.input.modelPlaceholder')}
            </span>
            <RiArrowRightSLine size={16} className="hmm-row-chev" />
          </button>
          {/* This row exists only when thinking levels do: with no level table the whole row is absent (not greyed out, no "—") */}
          {effortLevels.length > 0 ? (
            <button type="button" className="hmm-row" onClick={() => setMenuView('effort')}>
              <span className="hmm-row-label">{t('harness.input.effortLabel')}</span>
              <span className="hmm-row-value">
                {effectiveEffort ? reasoningEffortLabel(effectiveEffort) : ''}
              </span>
              <RiArrowRightSLine size={16} className="hmm-row-chev" />
            </button>
          ) : null}
          {/* Team collaboration opt-in: with a topic, read and write the topic's value; a blank
              session keeps a draft that is saved when the first message creates the topic. Both
              states look identical (no badge, no extra emphasis). */}
          {simpleMode ? null : (
            <div className="hmm-row hmm-row-switch">
              <span className="hmm-row-label">
                {t('harness.input.teamModeLabel')}
                <Tooltip title={t('harness.input.teamModeHint')}>
                  <RiInformationLine size={13} className="hmm-row-info" />
                </Tooltip>
              </span>
              <span className="hmm-row-control">
                <Switch
                  size="small"
                  checked={currentTopicId == null ? pendingTeamMode : teamModeEnabled}
                  loading={currentTopicId == null ? false : teamModeBusy}
                  disabled={currentTopicId == null ? false : teamModeBusy}
                  aria-label={t('harness.input.teamModeLabel')}
                  onChange={(checked) => {
                    // Blank session with no topic to write yet: only update the draft (no delay, no IPC)
                    if (currentTopicId == null) {
                      onPendingTeamModeChange?.(checked)
                      return
                    }
                    void handleToggleTeamMode(checked)
                  }}
                />
              </span>
            </div>
          )}
        </>
      )}

      {menuView === 'model' && (
        <>
          {menuHeader(t('harness.input.modelLabel'), () => setMenuView('root'))}
          <div className="hmm-search">
            <Input
              size="small"
              autoFocus
              allowClear
              value={modelQuery}
              onChange={(e) => {
                setModelQuery(e.target.value)
                setActiveIndex(0)
              }}
              onKeyDown={handleModelListKeyDown}
              prefix={<RiSearchLine size={13} className="hmm-search-icon" />}
              placeholder={t('harness.input.modelSearchPlaceholder')}
            />
          </div>
          <div className="hmm-list">
            {filteredGroups.length === 0 ? (
              <div className="hmm-empty">{t('harness.input.modelEmpty')}</div>
            ) : (
              filteredGroups.map((group) => (
                <div key={group.label} className="hmm-group">
                  <div className="hmm-group-label">{group.label}</div>
                  {group.options.map((option) => {
                    const active = option.value === selectedProviderId
                    const focused = filteredOptions[activeIndex]?.value === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        className={`hmm-item${active ? ' is-active' : ''}${focused ? ' is-focused' : ''}`}
                        onClick={() => selectModel(option.value)}
                        onMouseEnter={() => setActiveIndex(filteredOptions.indexOf(option))}
                      >
                        {providerOptionIcon(option.providerType, 16)}
                        <span className="hmm-item-label">{option.label}</span>
                        {active ? <RiCheckLine size={14} className="hmm-item-check" /> : null}
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        </>
      )}

      {menuView === 'effort' && (
        <>
          {menuHeader(t('harness.input.effortLabel'), () => setMenuView('root'))}
          <div className="hmm-list">
            {effortLevels.map((level) => effortItem(level, reasoningEffortLabel(level)))}
          </div>
          {selectedOption?.effortControllable ? null : (
            <div className="hmm-note">{t('harness.input.effortNotSentHint')}</div>
          )}
        </>
      )}
    </div>
  )

  const effortTriggerText = effectiveEffort ? reasoningEffortLabel(effectiveEffort) : ''

  /** Mode icon coloring: neutral → blue → warning; color carries only the "broader = riskier" signal */
  const permissionToneColor = (tone: 'neutral' | 'primary' | 'warning'): string =>
    tone === 'primary'
      ? 'var(--rb-accent-blue)'
      : tone === 'warning'
        ? token.colorWarning
        : token.colorTextTertiary

  const activePermission =
    PERMISSION_OPTIONS.find((option) => option.mode === effectivePermissionMode) ??
    PERMISSION_OPTIONS[1]
  const ActivePermissionIcon = activePermission.icon

  /** Permission mode panel: three items, no group title, no badges and no description row */
  const permissionMenu = (
    <div className="harness-model-menu harness-permission-menu" style={menuVars}>
      <div className="hmm-list">
        {PERMISSION_OPTIONS.map((option) => {
          const active = option.mode === effectivePermissionMode
          const Icon = option.icon
          return (
            <button
              key={option.mode}
              type="button"
              className={`hmm-item${active ? ' is-active' : ''}`}
              disabled={savingPermission}
              onClick={() => selectPermissionMode(option.mode)}
            >
              <Icon size={16} style={{ color: permissionToneColor(option.tone), flexShrink: 0 }} />
              <span className="hmm-item-label">{t(option.labelKey)}</span>
              {active ? <RiCheckLine size={14} className="hmm-item-check" /> : null}
            </button>
          )
        })}
      </div>
    </div>
  )

  /**
   * Multi-select panel for tools / skills: a search box on top and one row per item (a check on the
   * right means selected; picking does not close the panel so several can be picked in a row).
   *
   * Search filters the current panel only (both the display name and the real id match: a tool's
   * name may be an English identifier such as `read_file` while its label is localized, and either
   * input hits), and is cleared when the panel closes. The list can hold dozens of items, so finding
   * one without a search box is hard. Enter = toggle the first match (no need to move hands while
   * checking items with the keyboard).
   */
  const pickerMenu = (
    items: {
      key: string
      label: string
      active: boolean
      onToggle: () => void
      /** Trailing slot (the tools list uses it for the "system / plugin / MCP" source tag; the skills and MCP panels do not) */
      tag?: React.ReactNode
    }[],
    options: {
      empty: string
      placeholder: string
      query: string
      onQueryChange: (next: string) => void
      inputRef: React.RefObject<InputRef | null>
      onClose: () => void
    }
  ): React.ReactNode => {
    const keyword = options.query.trim().toLowerCase()
    const filtered = keyword
      ? items.filter(
          (item) =>
            item.label.toLowerCase().includes(keyword) || item.key.toLowerCase().includes(keyword)
        )
      : items
    return (
      <div className="harness-model-menu" style={{ ...menuVars, width: 260 }}>
        <div className="hmm-search">
          <Input
            ref={options.inputRef}
            size="small"
            allowClear
            value={options.query}
            onChange={(e) => options.onQueryChange(e.target.value)}
            prefix={<RiSearchLine size={13} className="hmm-search-icon" />}
            placeholder={options.placeholder}
            aria-label={options.placeholder}
            onKeyDown={(e) => {
              // Enter / Esc while choosing candidates in an IME belong to the IME, not to "toggle / clear"
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') {
                e.stopPropagation()
                if (options.query) options.onQueryChange('')
                else options.onClose()
                return
              }
              if (e.key === 'Enter' && filtered.length > 0) {
                e.preventDefault()
                filtered[0].onToggle()
              }
            }}
          />
        </div>
        <div className="hmm-list" style={{ maxHeight: 300, overflowY: 'auto' }}>
          {items.length === 0 ? (
            <div className="hmm-empty">{options.empty}</div>
          ) : filtered.length === 0 ? (
            <div className="hmm-empty">{t('harness.input.pickerNoMatch')}</div>
          ) : (
            filtered.map((item) => (
              <button key={item.key} type="button" className="hmm-item" onClick={item.onToggle}>
                <span className="hmm-item-label">{item.label}</span>
                {item.tag}
                {item.active ? <RiCheckLine size={14} className="hmm-item-check" /> : null}
              </button>
            ))
          )}
        </div>
      </div>
    )
  }

  const autoBadge = (value: string): React.ReactNode =>
    autoPanelValues.has(value) ? (
      <span className="harness-picker-auto">{t('harness.input.autoBadge')}</span>
    ) : null

  const toolMenu = pickerMenu(
    toolCatalog.map((tool) => ({
      key: tool.name,
      label: tool.label || tool.name,
      // Source tag after the name: system / plugin / MCP (2026-11-27 request: add a tag to tell system tools apart from plugin tools)
      tag: (
        <>
          <ToolSourceTag source={tool.source} />
          {autoBadge(tool.name)}
        </>
      ),
      active: selectedTools.includes(tool.name) || autoPanelValues.has(tool.name),
      onToggle: () => toggleTool(tool.name)
    })),
    {
      empty: t('harness.input.toolsEmpty'),
      placeholder: t('harness.input.toolsSearchPlaceholder'),
      query: toolQuery,
      onQueryChange: setToolQuery,
      inputRef: toolSearchRef,
      onClose: () => setToolsOpen(false)
    }
  )

  const skillMenu = pickerMenu(
    skillCatalog.map((skill) => ({
      key: skill.id,
      label: skill.name,
      tag: autoBadge(skill.id),
      active: selectedSkills.includes(skill.id) || autoPanelValues.has(skill.id),
      onToggle: () => toggleSkill(skill.id)
    })),
    {
      empty: t('harness.input.skillsEmpty'),
      placeholder: t('harness.input.skillsSearchPlaceholder'),
      query: skillQuery,
      onQueryChange: setSkillQuery,
      inputRef: skillSearchRef,
      onClose: () => setSkillsOpen(false)
    }
  )

  const mcpMenu = pickerMenu(
    mcpCatalog.map((server) => ({
      key: server.value,
      label: server.label,
      tag: autoBadge(server.value),
      active: selectedMcp.includes(server.value) || autoPanelValues.has(server.value),
      onToggle: () => toggleMcp(server.value)
    })),
    {
      empty: t('harness.input.mcpEmpty'),
      placeholder: t('harness.input.mcpSearchPlaceholder'),
      query: mcpQuery,
      onQueryChange: setMcpQuery,
      inputRef: mcpSearchRef,
      onClose: () => setMcpOpen(false)
    }
  )

  /** Selectors below the input card: permission / tools / skills */
  /** Permission mode stays inside the input card (it should not go into the bottom row) */
  const permissionSelector = (
    <>
      {/* Permission mode: how far the model may act (sandbox blocking and approval dialogs are
              decided by it). Placed before the model picker: decide the scope of action first, then
              the model. */}
      <Popover
        open={permissionOpen}
        onOpenChange={setPermissionOpen}
        trigger="click"
        placement="topLeft"
        arrow={false}
        content={permissionMenu}
        styles={{
          container: { padding: 0 },
          content: { padding: 0, background: 'transparent', boxShadow: 'none' }
        }}
      >
        <button
          type="button"
          className="harness-permission-trigger"
          aria-label={t('harness.input.permissionAria')}
          aria-expanded={permissionOpen}
          disabled={savingPermission}
        >
          <ActivePermissionIcon
            size={14}
            style={{ color: permissionToneColor(activePermission.tone) }}
          />
          <span className="harness-permission-trigger-name">{t(activePermission.labelKey)}</span>
          {permissionOpen ? (
            <RiArrowUpSLine size={14} className="harness-permission-trigger-chev" />
          ) : (
            <RiArrowDownSLine size={14} className="harness-permission-trigger-chev" />
          )}
        </button>
      </Popover>
    </>
  )

  /** Selectors below the input card: tools / skills */
  const inputSelectors = (
    <>
      {/* Tools / skills: main-agent defaults (moved here after leaving settings; a pick takes effect next turn) */}
      <Popover
        open={toolsOpen}
        onOpenChange={(open) => {
          setToolsOpen(open)
          // Clear the search term on close: the next open shows the full list
          if (!open) setToolQuery('')
        }}
        trigger="click"
        placement="topLeft"
        arrow={false}
        content={toolMenu}
        styles={{
          container: { padding: 0 },
          content: { padding: 0, background: 'transparent', boxShadow: 'none' }
        }}
      >
        <button
          type="button"
          className="harness-permission-trigger"
          aria-label={t('harness.input.toolsAria')}
          aria-expanded={toolsOpen}
        >
          <RiToolsLine size={14} style={{ color: token.colorTextTertiary }} />
          <span className="harness-permission-trigger-name">{t('harness.input.toolsLabel')}</span>
          <span style={{ fontSize: 11, color: token.colorTextTertiary }}>
            {visibleSelectedTools}
          </span>
          {toolsOpen ? (
            <RiArrowUpSLine size={14} className="harness-permission-trigger-chev" />
          ) : (
            <RiArrowDownSLine size={14} className="harness-permission-trigger-chev" />
          )}
        </button>
      </Popover>
      <Popover
        open={skillsOpen}
        onOpenChange={(open) => {
          setSkillsOpen(open)
          if (!open) setSkillQuery('')
        }}
        trigger="click"
        placement="topLeft"
        arrow={false}
        content={skillMenu}
        styles={{
          container: { padding: 0 },
          content: { padding: 0, background: 'transparent', boxShadow: 'none' }
        }}
      >
        <button
          type="button"
          className="harness-permission-trigger"
          aria-label={t('harness.input.skillsAria')}
          aria-expanded={skillsOpen}
        >
          <RiFileAi2Line size={14} style={{ color: token.colorTextTertiary }} />
          <span className="harness-permission-trigger-name">{t('harness.input.skillsLabel')}</span>
          <span style={{ fontSize: 11, color: token.colorTextTertiary }}>
            {visibleSelectedSkills}
          </span>
          {skillsOpen ? (
            <RiArrowUpSLine size={14} className="harness-permission-trigger-chev" />
          ) : (
            <RiArrowDownSLine size={14} className="harness-permission-trigger-chev" />
          )}
        </button>
      </Popover>
      <Popover
        open={mcpOpen}
        onOpenChange={(open) => {
          setMcpOpen(open)
          if (!open) setMcpQuery('')
        }}
        trigger="click"
        placement="topLeft"
        arrow={false}
        content={mcpMenu}
        styles={{
          container: { padding: 0 },
          content: { padding: 0, background: 'transparent', boxShadow: 'none' }
        }}
      >
        <button
          type="button"
          className="harness-permission-trigger"
          aria-label={t('harness.input.mcpAria')}
          aria-expanded={mcpOpen}
        >
          <RiPlug2Line size={14} style={{ color: token.colorTextTertiary }} />
          <span className="harness-permission-trigger-name">{t('harness.input.mcpLabel')}</span>
          <span style={{ fontSize: 11, color: token.colorTextTertiary }}>{visibleSelectedMcp}</span>
          {mcpOpen ? (
            <RiArrowUpSLine size={14} className="harness-permission-trigger-chev" />
          ) : (
            <RiArrowDownSLine size={14} className="harness-permission-trigger-chev" />
          )}
        </button>
      </Popover>
    </>
  )

  return (
    <div
      ref={composerRef}
      /* Outer backing: wraps the input card and the selector row below into one block (the card
      floats on a slightly lighter background) */
      style={{
        ...menuVars,
        position: 'relative',
        background: colorBgLayout,
        borderRadius: 20,
        padding: 6,
        boxShadow: '0 1px 3px rgba(0, 0, 0, 0.06)'
      }}
    >
      {/* `@` file reference picker: same in-flow slot as the `/` palette (it grows the stack
          upwards instead of covering the cards). Opens anywhere in the input, closes on Esc or an
          outside click. */}
      {!simpleMode && fileMenuOpen && slashMenuHost
        ? createPortal(
            <div style={{ marginBottom: 8 }}>
              <HarnessFileMentionMenu
                query={fileQuery}
                rows={fileRows}
                total={fileEntries?.length ?? 0}
                loading={fileLoading}
                activeIndex={fileIndex}
                onActiveIndexChange={setFileIndex}
                onPick={(entry) =>
                  entry.isDirectory
                    ? enterFileMentionDirectoryRef.current(entry)
                    : pickFileMentionRef.current(entry)
                }
                menuRef={fileMenuRef}
              />
            </div>,
            slashMenuHost
          )
        : null}
      {/* `/` command palette: a normal row of the input stack, portaled into the slot the page
          renders above the goal / plan / task cards. It therefore *stacks* instead of overlaying:
          opening it grows the footer upwards, and it never covers the cards or the input. Only
          appears when `/` is typed at the start of the input; closes on Esc or an outside click. */}
      {!simpleMode && slashOpen && slashMenuHost
        ? createPortal(
            <div style={{ marginBottom: 8 }}>
              <HarnessSlashMenu
                query={slashQuery}
                activeIndex={slashIndex}
                onActiveIndexChange={setSlashIndex}
                onPick={pickSlashCommand}
                menuRef={slashMenuRef}
              />
            </div>,
            slashMenuHost
          )
        : null}
      {/* Assistant mascot: welcome decoration. It stays while the user types (user request
          2026-11-30: "do not move the mascot away while typing"); only when the composer gets a panel above
          the input (goal card / plan tray / task card / `/` or `@` palette) does it duck away,
          because that content would cover it. It peeks out from behind the input card and ducks
          back behind it (`z-index: 0` here, the card is `z-index: 1`).
          Typing instead animates the two red accent strokes: they live in their own layer
          (`mascot-marks.png`) so each keystroke can bounce/tilt them without moving the fox. */}
      {mascotMounted && (
        <div
          className={`harness-welcome-mascot${showMascot ? ' is-entering' : ' is-leaving'}`}
          aria-hidden
        >
          <img className="harness-mascot-base" src={mascotBase} alt="" draggable={false} />
          <img
            ref={mascotMarksRef}
            className="harness-mascot-marks"
            src={mascotMarks}
            alt=""
            draggable={false}
          />
        </div>
      )}
      {/* Transient confirmation for a suggestion chip: it sits above the composer (absolutely,
          so showing it never shifts the input) and disappears as soon as the text is edited/sent. */}
      {prefillNotice ? (
        <div
          data-prefill-notice="1"
          role="status"
          aria-live="polite"
          style={{
            position: 'absolute',
            left: 10,
            bottom: 'calc(100% + 4px)',
            zIndex: 3,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            maxWidth: '100%',
            padding: '1px 4px',
            borderRadius: 6,
            fontSize: 11.5,
            lineHeight: '18px',
            color: token.colorPrimaryText,
            background: colorBgLayout,
            boxShadow: `0 0 0 3px ${colorBgLayout}`,
            pointerEvents: 'none',
            whiteSpace: 'nowrap'
          }}
        >
          <RiCheckLine size={12} style={{ flex: '0 0 auto' }} aria-hidden="true" />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{prefillNotice}</span>
        </div>
      ) : null}
      <div
        className="harness-composer-card rounded-2xl input-scrollbar"
        style={{
          position: 'relative',
          /* Above the mascot: the fox must duck *behind* the input card, not slide over it.
             Both are positioned siblings; without this the mascot's `z-index: 0` still painted
             over the card's `auto` (reported 2026-11-30: "it still looks like it is in front"). */
          zIndex: 1,
          background: token.colorBgContainer,
          /* Goal compose highlight in the neutral palette (the app's primary is white/black, so the
             former blue border + glow read as a foreign accent). A brighter neutral border plus a
             faint halo marks the mode without introducing a color. */
          border: `1px solid ${isDragOver ? '#4d6bfe' : goalCompose ? token.colorTextQuaternary : colorBorder}`,
          boxShadow: goalCompose ? `0 0 0 3px ${token.colorFillQuaternary}` : undefined,
          transition: 'border-color 0.2s, box-shadow 0.2s',
          ...chipCssVars,
          // The trigger is inside the container and the panel is in a portal; both share the same --hmm-* theme variables
          ...menuVars
        }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* The pending quote is an inline chip inside the editor (see QuoteRefNode), so there is no
            separate strip above the input any more. */}
        {/* overflow hidden: clips the caret when it scrolls outside the visible editor area */}
        <div
          className={`p-4 relative overflow-hidden${goalCompose ? ' is-goal-compose' : ''}`}
          onClick={handleContainerClick}
          ref={textareaRef}
        >
          <EditorContent editor={editor} className="harness-input-editor" />
          {goalCompose && !inputValue ? (
            <span
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: 16,
                top: 16,
                zIndex: 1,
                pointerEvents: 'none',
                fontSize: 13.5,
                lineHeight: '19px',
                color: token.colorTextTertiary
              }}
            >
              {t('harness.goalInline.composePlaceholder')}
            </span>
          ) : null}
          {/* Custom caret: fixed height, moves with the caret position, blinking animation */}
          <span
            ref={caretRef}
            className="harness-input-caret"
            style={{
              position: 'absolute',
              width: 2,
              height: CARET_HEIGHT,
              borderRadius: 1,
              background: colorText,
              pointerEvents: 'none',
              display: 'none',
              zIndex: 1
            }}
          />
          <style>{`
          .harness-input-editor .ProseMirror {
            outline: none;
            white-space: pre-wrap;
            word-break: break-word;
            min-height: 24px;
            /* 11 lines × 19px line-height: the scroll boundary stays on a whole line, so a long
               goal draft never shows a half-clipped first/last line. */
            max-height: 209px;
            overflow-y: auto;
            font-size: 14px;
            line-height: 19px;
            caret-color: transparent;
          }
          .harness-input-editor .ProseMirror p { margin: 0; }
          .is-goal-compose .harness-input-editor .ProseMirror p.is-editor-empty:first-child::before { content: none; }
          .harness-input-editor .ProseMirror p.is-editor-empty:first-child::before {
            content: attr(data-placeholder);
            color: #bfbfbf;
            pointer-events: none;
            float: left;
            height: 0;
          }
          .harness-input-editor .ProseMirror::-webkit-scrollbar { width: 4px; }
          .harness-input-editor .ProseMirror::-webkit-scrollbar-track { background: transparent; }
          .harness-input-editor .ProseMirror::-webkit-scrollbar-thumb {
            background: rgba(128, 128, 128, 0.4);
            border-radius: 2px;
          }
          /* The chip is exactly one line tall (19px = the editor's line-height) and aligned to the
             line box top, so its center matches the text's optical center and the custom caret
             (14px, centered in the same line). Baseline alignment used to hang the pill below the
             text baseline and grow the line to 20px, which read as "not vertically centered". */
          .file-ref-chip {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            height: 19px;
            padding: 0 5px;
            font-size: 12.5px;
            line-height: 1;
            border-radius: 6px;
            vertical-align: top;
            margin: 0 2px;
            max-width: 240px;
            white-space: nowrap;
            cursor: default;
            user-select: none;
            background: var(--file-chip-bg);
            color: var(--file-chip-color);
            border: 1px solid var(--file-chip-border);
            transition: background 0.15s ease, border-color 0.15s ease;
          }
          .file-ref-chip:hover {
            background: var(--file-chip-bg-hover);
            border-color: var(--file-chip-border-hover);
          }
          .file-ref-chip .file-ref-icon {
            display: inline-flex;
            align-items: center;
            flex-shrink: 0;
            line-height: 0;
            color: var(--file-chip-muted);
          }
          .file-ref-chip .file-ref-label {
            min-width: 0;
            /* Belt and braces: Tiptap injects white-space: normal inline on the wrapper, so the
               label states nowrap itself rather than relying on inheritance. */
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          /* Quote chip: same pill as a file reference, with the selected line range kept outside
             the truncating label so the address stays readable in a narrow composer */
          .quote-ref-chip .quote-ref-range {
            flex: 0 0 auto;
            margin-left: 2px;
            font-size: 11px;
            font-variant-numeric: tabular-nums;
            color: var(--file-chip-muted);
          }
          .file-ref-chip .file-ref-close {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            height: 14px;
            margin-left: 1px;
            border-radius: 4px;
            cursor: pointer;
            line-height: 0;
            color: var(--file-chip-muted);
            opacity: 0.55;
            transition: opacity 0.15s ease, background 0.15s ease, color 0.15s ease;
          }
          .file-ref-chip:hover .file-ref-close { opacity: 0.95; }
          .file-ref-chip .file-ref-close:hover {
            background: rgba(255, 77, 79, 0.16);
            color: #ff7875;
            opacity: 1;
          }
          .file-ref-chip.ProseMirror-selectednode {
            box-shadow: 0 0 0 2px var(--file-chip-ring);
          }
          .harness-input-caret {
            animation: harness-input-caret-blink 1.06s steps(1) infinite;
          }
          /* ── Model / reasoning effort: collapsed single-row trigger ── */
          .harness-model-trigger {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
            max-width: 100%;
            height: 26px;
            padding: 0 8px;
            border: 1px solid transparent;
            border-radius: 8px;
            background: transparent;
            color: var(--hmm-text);
            font-size: 13px;
            line-height: 1;
            cursor: pointer;
            transition: background 0.15s, border-color 0.15s;
          }
          .harness-model-trigger:hover { background: var(--hmm-hover); }
          .harness-model-trigger[aria-expanded='true'] {
            background: var(--hmm-hover);
            border-color: var(--hmm-border);
          }
          /* After the 13px line box is centered by font ascent/descent, the glyphs still sit about
             1px lower than the icons / badges (Segoe UI's ascent is noticeably larger than its
             descent, and the CJK fallback glyphs follow it down). Adding 1px of bottom padding moves
             the whole block up 0.5px when flex-centered: no glyph scaling, no re-render blur, and at
             125% scaling it exactly cancels the one device pixel the user sees. */
          .harness-model-trigger-name,
          .harness-permission-trigger-name,
          .harness-model-trigger-effort {
            padding-bottom: 1px;
          }
          .harness-model-trigger-name {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .harness-model-trigger-effort { color: var(--hmm-tertiary); }
          .harness-model-trigger-chev { color: var(--hmm-tertiary); flex-shrink: 0; }

          /* ── Permission mode (sandbox): same shape as the model trigger; collapsed it shows only the current mode ── */
          .harness-permission-trigger {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
            max-width: 100%;
            height: 26px;
            padding: 0 8px;
            border: 1px solid transparent;
            border-radius: 8px;
            background: transparent;
            color: var(--hmm-text);
            font-size: 13px;
            line-height: 1;
            cursor: pointer;
            transition: background 0.15s, border-color 0.15s;
          }
          .harness-permission-trigger:hover { background: var(--hmm-hover); }
          .harness-permission-trigger[aria-expanded='true'] {
            background: var(--hmm-hover);
            border-color: var(--hmm-border);
          }
          .harness-permission-trigger:disabled { cursor: default; opacity: 0.6; }
          .harness-permission-trigger-name {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .harness-permission-trigger-chev { color: var(--hmm-tertiary); flex-shrink: 0; }
          .harness-picker-auto {
            margin-left: 4px;
            padding: 0 4px;
            border-radius: 4px;
            background: var(--hmm-hover);
            color: var(--hmm-tertiary);
            font-size: 10px;
            line-height: 1.5;
          }
          .harness-permission-menu .hmm-list { max-height: none; }

          /*
           * The input card is a size container: when the conversation column gets narrow, the
           * permission ("authorization") selector drops its text and keeps only the shield icon,
           * so the model picker stays on the same row instead of wrapping to a second line.
           * The trigger keeps its aria-label / tooltip, so the meaning is not lost.
           */
          .harness-composer-card { container-type: inline-size; container-name: composer; }

          @container composer (max-width: 520px) {
            .harness-permission-trigger { gap: 2px; padding: 0 6px; }
            .harness-permission-trigger-name { display: none; }
            .harness-model-trigger-effort { display: none; }
          }
          @container composer (max-width: 430px) {
            .harness-model-trigger { gap: 4px; padding: 0 6px; }
            .harness-model-trigger-name { max-width: 132px; }
          }
          @container composer (max-width: 360px) {
            .harness-model-trigger-name { max-width: 96px; }
          }

          /* ── Model / reasoning effort: expanded panel ── */
          .harness-model-menu {
            min-width: 260px;
            padding: 6px;
            border: 1px solid var(--hmm-border);
            border-radius: 14px;
            background: var(--hmm-bg);
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18);
            font-size: 13px;
          }
          /* The permission panel does not follow the model panel's 260px: all three labels are
             short, so it is fixed at 160px, and the description wraps inside the panel (width does
             not jump with the mode) */
          .harness-model-menu.harness-permission-menu {
            width: 160px;
            min-width: 160px;
          }
          .harness-model-menu .hmm-row {
            display: flex;
            align-items: center;
            gap: 16px;
            width: 100%;
            height: 38px;
            padding: 0 12px;
            border: 0;
            border-radius: 10px;
            background: transparent;
            font-size: 13px;
            text-align: left;
            cursor: pointer;
          }
          .harness-model-menu .hmm-row:hover { background: var(--hmm-hover); }
          /* The team switch row is a config item, not a clickable entry: no hover highlight; the switch handles interaction itself */
          .harness-model-menu .hmm-row.hmm-row-switch { cursor: default; }
          .harness-model-menu .hmm-row.hmm-row-switch:hover { background: transparent; }
          .harness-model-menu .hmm-row-switch .hmm-row-label {
            display: inline-flex;
            align-items: center;
            gap: 5px;
          }
          .harness-model-menu .hmm-row-info { color: var(--hmm-tertiary); }
          .harness-model-menu .hmm-row-control {
            margin-left: auto;
            display: inline-flex;
            align-items: center;
          }
          .harness-model-menu .hmm-row.is-disabled { cursor: default; }
          .harness-model-menu .hmm-row.is-disabled:hover { background: transparent; }
          .harness-model-menu .hmm-row-label { color: var(--hmm-text); }
          .harness-model-menu .hmm-row-value {
            margin-left: auto;
            max-width: 156px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            /* The value is one step dimmer than the label: hierarchy in one row is shown by lightness */
            color: var(--hmm-tertiary);
          }
          .harness-model-menu .hmm-row-chev { flex-shrink: 0; color: var(--hmm-tertiary); }
          .harness-model-menu .hmm-head {
            display: flex;
            align-items: center;
            gap: 4px;
            width: 100%;
            height: 30px;
            /* Leave 3px above the list below (requested; the list's first item has a rounded highlight that would merge if too close) */
            margin: 0 0 3px;
            padding: 0 8px 0 4px;
            border: 0;
            border-radius: 8px;
            background: transparent;
            text-align: left;
            cursor: pointer;
            /* The whole row is clickable to go back: hover tints the whole row instead of only the small arrow */
          }
          .harness-model-menu .hmm-head:hover { background: var(--hmm-hover); }
          .harness-model-menu .hmm-back-icon { flex-shrink: 0; color: var(--hmm-secondary); }
          .harness-model-menu .hmm-title { font-size: 12px; color: var(--hmm-tertiary); }
          .harness-model-menu .hmm-search { padding: 0 4px 6px; }
          .harness-model-menu .hmm-search-icon { color: var(--hmm-tertiary); }
          .harness-model-menu .hmm-list {
            max-height: 264px;
            overflow-y: auto;
            overscroll-behavior: contain;
          }
          .harness-model-menu .hmm-list::-webkit-scrollbar { width: 4px; }
          .harness-model-menu .hmm-list::-webkit-scrollbar-track { background: transparent; }
          .harness-model-menu .hmm-list::-webkit-scrollbar-thumb {
            background: rgba(128, 128, 128, 0.4);
            border-radius: 2px;
          }
          .harness-model-menu .hmm-group-label {
            padding: 6px 10px 2px;
            font-size: 11px;
            color: var(--hmm-tertiary);
          }
          .harness-model-menu .hmm-item {
            display: flex;
            align-items: center;
            gap: 8px;
            width: 100%;
            height: 30px;
            padding: 0 8px;
            border: 0;
            border-radius: 8px;
            background: transparent;
            color: var(--hmm-text);
            font-size: 13px;
            text-align: left;
            cursor: pointer;
          }
          .harness-model-menu .hmm-item:hover,
          .harness-model-menu .hmm-item.is-focused { background: var(--hmm-hover); }
          .harness-model-menu .hmm-item.is-active { color: var(--hmm-accent); }
          .harness-model-menu .hmm-item-label {
            /* A source tag follows the name, so do not claim the remaining width; leave the rest for the trailing check */
            flex: 0 1 auto;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .harness-model-menu .hmm-item-check {
            flex-shrink: 0;
            /* The trailing check hugs the right: name + tag form one left-aligned group (2026-11-27 request: put the tag after the name) */
            margin-left: auto;
            color: var(--hmm-accent);
          }
          .harness-model-menu .hmm-empty,
          .harness-model-menu .hmm-note {
            padding: 8px 10px;
            font-size: 12px;
            line-height: 1.5;
            color: var(--hmm-tertiary);
          }
          @keyframes harness-input-caret-blink {
            0%, 45% { opacity: 1; }
            50%, 95% { opacity: 0; }
          }
        `}</style>
        </div>
        {attachments.length > 0 && (
          <HarnessAttachmentBar
            attachments={attachments}
            onAttachmentsChange={onAttachmentsChange}
            isDarkMode={isDarkMode}
            colorBorderSecondary={colorBorderSecondary}
          />
        )}
        <div className="flex items-center justify-between px-4 pb-4">
          <div className="flex min-w-0 items-center gap-2">
            {simpleMode ? null : (
              <Tooltip title={t('harness.input.attachTooltip')}>
                <Button
                  type="dashed"
                  shape="circle"
                  aria-label={t('harness.input.attachTooltip')}
                  icon={<RiAttachment2 size={16} />}
                  onClick={async () => {
                    const result = await window.api.file.selectImageFile(modelSupportsVision)
                    if (result) {
                      onAttachmentsChange([
                        ...attachments,
                        {
                          dataUrl: result.dataUrl,
                          fileName: result.fileName,
                          isImage: result.isImage
                        }
                      ])
                    }
                  }}
                />
              </Tooltip>
            )}
            {simpleMode ? null : permissionSelector}
            {/* Model picker: collapsed it is one row (model name + reasoning effort); expanded it is
              the two entry rows "model / reasoning effort". The effort is written into the model's
              own config column, and the next request translates it per protocol family into
              provider fields. */}
            {simpleMode ? null : (
              <Popover
                open={menuOpen}
                onOpenChange={handleMenuOpenChange}
                trigger="click"
                placement="topLeft"
                arrow={false}
                content={modelMenu}
                styles={{
                  container: { padding: 0 },
                  content: { padding: 0, background: 'transparent', boxShadow: 'none' }
                }}
              >
                <button
                  type="button"
                  className="harness-model-trigger"
                  aria-label={t('harness.input.modelMenuAria')}
                  aria-expanded={menuOpen}
                >
                  {SelectedIcon ? (
                    <SelectedIcon style={{ fontSize: 14, color: selectedColor }} />
                  ) : selectedProviderType ? (
                    <ProviderMark
                      providerType={selectedProviderType}
                      size={16}
                      color={selectedColor}
                    />
                  ) : null}
                  <span className="harness-model-trigger-name">
                    {selectedOption?.label ?? t('harness.input.modelPlaceholder')}
                  </span>
                  {effortTriggerText ? (
                    <span className="harness-model-trigger-effort">{effortTriggerText}</span>
                  ) : null}
                  {menuOpen ? (
                    <RiArrowUpSLine size={14} className="harness-model-trigger-chev" />
                  ) : (
                    <RiArrowDownSLine size={14} className="harness-model-trigger-chev" />
                  )}
                </button>
              </Popover>
            )}
          </div>
          <div className="flex items-center gap-2">
            {/* One primary button whose meaning follows the shared interaction policy (see
              resolveComposerPrimaryAction): send when there is content, pause/start for an empty
              composer with a goal, start planning while plan mode gates the goal, and stop while
              generating without a goal. Non-send actions are never disabled by an empty composer. */}
            <Tooltip title={primaryHint}>
              <Button
                type="primary"
                shape="circle"
                data-composer-primary={primaryAction}
                aria-label={primaryHint}
                icon={
                  primaryAction === 'stop' ? (
                    <RiStopFill size={16} />
                  ) : primaryAction === 'pause-goal' ? (
                    <RiPauseFill size={16} />
                  ) : primaryAction === 'start-goal' || primaryAction === 'start-plan' ? (
                    <RiPlayFill size={16} />
                  ) : (
                    <RiArrowUpLine size={16} />
                  )
                }
                onClick={onPrimary}
                disabled={primaryDisabled}
              />
            </Tooltip>
          </div>
        </div>

        {/* Full access: the mode itself has no interception, so switching requires an explicit risk confirmation first */}
        <RiskConfirmDialog
          open={confirmFullAccess}
          title={t('harness.permission.confirmTitle')}
          okText={t('harness.permission.confirmOk')}
          cancelText={t('harness.permission.confirmCancel')}
          danger
          loading={savingPermission}
          onOk={() => {
            setConfirmFullAccess(false)
            void applyPermissionMode('danger-full-access')
          }}
          onCancel={() => setConfirmFullAccess(false)}
        >
          {t('harness.permission.confirmBody')}
        </RiskConfirmDialog>
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          padding: '6px 6px 2px'
        }}
      >
        {simpleMode ? null : (
          <>
            {inputSelectors}
            {/* Session usage meter: right-aligned (same row as tools / skills, with symmetrical
            padding). All data comes from harness_dialogue_usage; unavailable items are not drawn. */}
            <HarnessUsageMeter
              topicId={currentTopicId}
              contextWindow={modelContextWindow}
              streaming={isLoading}
              isDarkMode={isDarkMode}
            />
          </>
        )}
      </div>
    </div>
  )
}

export default HarnessInput
