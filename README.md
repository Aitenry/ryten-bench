<p align="center">
  <img src="./resources/logo.png" alt="RytenBench logo" width="120" />
</p>

<h1 align="center">RytenBench</h1>

<p align="center">An AI-powered personal desktop workspace — documents, knowledge bases, todos, knowledge graphs, an agent workbench and a plugin hub, in one Electron app.</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Platform" />
  <img src="https://img.shields.io/badge/electron-44.x-9feaf9" alt="Electron" />
  <img src="https://img.shields.io/badge/react-19.x-61dafb" alt="React" />
  <img src="https://img.shields.io/badge/typescript-5.9-3178c6" alt="TypeScript" />
  <img src="https://img.shields.io/badge/vite-8.x-646cff" alt="Vite" />
  <img src="https://img.shields.io/badge/license-Apache%202.0-blue" alt="License" />
</p>

---

## Overview

RytenBench is a cross-platform Electron desktop application that puts three things side by side:

- a **notes workspace** — Markdown documents, knowledge bases with a directory tree, todos, and an
  LLM-built knowledge graph;
- an **AI assistant workbench** — multiple workspaces, per-workspace conversations driven by an
  in-house agent runtime with streaming, tool calling, sub-agents, background jobs, OS-level sandboxed
  command execution and a three-layer memory system;
- a **plugin hub** — an optional Lattice account for browsing, installing, publishing and syncing
  plugin state across machines, where each published version also carries its source so the
  assistant can modify the plugin.

The flagship surfaces — **Notes**, the **AI assistant** and the **plugin hub** — are **core
features**, not plugins: their code is part of the main and renderer trees themselves
(`src/main/**`, `src/renderer/src/**`) and is compiled into the application. They never enter the
plugin registry and have no install, enable or uninstall step. Notes and the assistant register the
ordinary `harness:*` / `notes:*` namespaces from `src/main/system/` and are reached through
`window.api.system`; the hub registers the core `lattice:*` namespace from `registerCoreIpc()` and
is reached through `window.api.lattice`. The core process owns the window / tray / theme / i18n
shell, the system-feature wiring, the Lattice client (account, catalog, publishing, sync), the
PGlite database engine, the model provider factory and the generic preload bridge. Everything else
is a **plugin** — third-party extensions loaded from on-disk packages (`userData/plugins/<id>/`)
through the plugin host, which can be enabled, disabled or uninstalled at any time. Plugins arrive
from the hub or from a local package, and both paths end in the same host installer.

---

## Features

### Notes — system feature

- **Dashboard** — a landing view with a time-aware greeting, recent documents, open todos and
  overdue counts, plus quick entry points into the document tree.
- **Document tree** — hierarchical documents and directories with in-tree search across documents,
  todos and knowledge bases; create, import, delete and archive documents.
- **WYSIWYG Markdown editor** — built on TipTap v3 with bidirectional Markdown conversion:
  a slash (`/`) block menu, an insert menu for **images, video, audio and embedded pages**, image
  width presets (auto/25/50/75/100%) and captions (`<figure>` round-trip), table controls
  (add/remove rows and columns), find/replace (`Ctrl+F`), a raw Markdown source mode, task lists,
  code blocks with syntax highlighting, KaTeX math and Mermaid diagrams with pan/zoom controls and
  a full-screen preview window. MDX constructs (`import` / `export` /
  JSX) survive both editing and preview untouched. Pasted and dropped images are compressed on the
  fly (screenshots stay PNG, other formats become JPEG q0.85, GIF is passed through); small
  audio/video files are inlined, larger ones should use a URL. The read-only preview accepts the
  same media HTML, including inline data-URL images. Debounced auto-save plus `Ctrl+S`, a
  save-state indicator, a breadcrumb bar and an outline panel that scrolls in sync with the document.
- **Documents** — title, summary, tags and per-document properties; import from `txt` / `md` /
  `docx` / `html` (DOCX via mammoth, HTML article extraction via Readability, both converted to
  Markdown) and export a document back to Markdown from its document actions.
- **Knowledge bases** — wikis with a nested directory tree, summaries, tags and cover images.
  Documents are linked into directories through a many-to-many model, so one document can live in
  several knowledge bases; an archive dialog moves a document straight into a chosen directory.
- **Todos** — priority, status, category and Markdown body, plus dependency links between tasks
  (editable from the task detail, with the resulting dependency graph available in the todo pane).
  The notes view has a dedicated todo pane next to the outline panel.
- **Knowledge graph** — extracted from the documents of a knowledge base by the configured model:
  heading-aware chunking, entity and relation extraction with a persistent prompt cache (an
  unchanged document is not re-extracted on rebuild), cross-chunk entity merging, an optional
  gleaning second pass whose prompt only receives names present in the current chunk, and
  incremental appends when new documents are added. Entity search runs across all knowledge bases
  in one query, batches source-document titles, and (when an embedding model is configured) fuses
  lexical ranking with entity vectors built from names, aliases and descriptions. Rendered on an ECharts canvas with an entity
  detail panel and persisted node positions; build progress streams into a floating progress
  overlay. Build parameters (concurrency, chunk size, gleaning threshold) and the graph / embedding
  models are configured in Settings → Graph.
- **Knowledge index & hybrid search** — when an embedding model is configured, documents are
  split into heading-aware chunks and embedded incrementally (unchanged chunks are served from a
  content-addressed cache). `materials_docs_search` fuses keyword ranking with semantic recall,
  returns the matching snippet and match reason, and narrows by knowledge base. The Settings →
  Graph page shows index coverage and offers a rebuild; without an embedding model search stays
  lexical and the tool result says so.

### AI assistant — system feature

- **Workspaces** — each workspace is bound to a real directory on disk. Conversations (topics),
  messages, sub-agent configuration and memory are isolated per workspace; switching workspaces
  never leaks history or memory between them.
- **Conversation list** — the sidebar lists workspaces and their conversations. A conversation's
  `⋯` menu pins it to the top, renames it, forks it into an independent copy (topic row plus every
  message, with its token/cache usage and the compaction checkpoint, so the two histories diverge
  from the same context), opens its workspace in a detected editor
  (File Explorer, IntelliJ IDEA, PyCharm, WebStorm, GoLand, DataGrip, CLion, VS Code, Cursor —
  located through the Windows uninstall registry / `PATH`, `/Applications` and `~/Applications` on
  macOS, or the `PATH` / JetBrains Toolbox launchers / snap / flatpak on Linux; the file manager
  entry is called Explorer, Finder or File Manager depending on the platform and every entry shows
  the app's own system icon, extracted with Electron's `getFileIcon`),
  archives it into the collapsible **Archived** section at the bottom of the sidebar (a single list
  across workspaces, sitting right above the memory block), or deletes it. Opening an archived
  conversation is read-only: the transcript stays visible but the composer is not rendered at all
  (no hint bar) and message actions are reduced to copy. Pin and archive never touch the activity timestamp,
  so unpinning or unarchiving puts the conversation back where it was.
  Rename / fork / archive are also bound to `Ctrl+Alt+G`, `Ctrl+Alt+F` and `Ctrl+Shift+A`
  (`⌘` on macOS) while the assistant page is open.
  The search button in the sidebar header searches the current workspace by **conversation title
  and message body**: title matches are listed as conversations, body matches show the topic plus a
  snippet around the keyword; clicking a body match opens that conversation, scrolls to the exact
  message (loading older pages when needed) and flashes it briefly.
- **Streaming conversation** — token streaming with a typewriter renderer, reasoning (thinking)
  display, tool-call cards with an on-demand detail viewer, and a per-turn usage panel (provider /
  model, cached vs. uncached input, cache reads and writes, output, reasoning share, call count).
- **Input & attachments** — file reference chips, drag-and-drop or pasted images (with a vision
  capability check against the selected model) and a message queue: sending while a turn is
  running parks the message in a dock where it can be edited, removed or injected into the running
  turn immediately. The composer remembers the **model, permission mode and Agent Teams switch per
  conversation**, like its tool / skill / MCP selections: choosing them in one session leaves the
  others untouched, reopening a session restores what it used, and a new session starts from the
  configured default model / permission mode with teamwork off. When the conversation column is
  narrow the permission selector collapses to its shield icon and the model name truncates, so the
  toolbar never wraps onto a second line.
- **Goals** — a long-running objective can be persisted on the topic; the goal bar shows phase
  (active / paused / blocked / complete) and round progress, and automatic continuations are
  rendered as their own rounds in the transcript. Typing `/` as the first character of the
  composer opens the **command menu** (a grouped "Add" list: icon, title, command alias and
  description): **Goal** turns the composer into an objective
  input with a **round-limit** field (empty = the default 256). The goal bar reads tag, phase pill,
  round count, then the objective, with three icon actions on the right: a pencil that reopens the
  objective in that same editor, a check that marks the goal complete (the record is kept and
  automatic continuation stops), and a close icon that clears the goal. Pause / resume are the
  composer's primary button (empty composer).
- **Plan mode** — the same command menu's **Plan** entry toggles a per-topic mode (persisted
  across restarts). While it is active the system prompt asks the model to explore and design
  first, then submit the completed plan through an `exit_plan_mode` tool; the plan opens in a
  review dialog where it can be approved (plan mode ends and execution starts from the next step)
  or sent back with feedback for another revision. The composer shows a plan-mode badge while
  the mode is active.
- **Sub-agents & background agents** — named agents with their own system prompt, tool selection
  and memory directory; the main agent can delegate through a task tool, and background agents run
  in parallel with a merged "team" entry in the top bar that summarises subagents and shared tasks.
  While agent teamwork is enabled its delegation tools (`task`, `agent_create`, `list_agents`,
  `send_message`, `interrupt_agent`) are bound for the turn, so no `tool_search` / `tool_load` step is
  needed; turning the mode off returns them to the lazy runtime pack.
  Agents can be configured in More → Agents, or **built by the main agent itself** through an
  `agent_create` tool (validated and persisted to the workspace, editable in More → Agents, usable by
  `task` in the same turn). Opening a background agent from that entry (or from its "dispatched"
  card in the transcript) switches the conversation pane to its **live streaming transcript** — same
  message rendering and tool cards as the main conversation, breadcrumb and one click back to the
  main agent in the top bar, plus a bottom composer to send follow-ups into the same inbox (queued
  while it is running, with a stop control for the current turn). Viewing history never
  re-activates the agent. Subagent sessions persist their transcript snapshots, so after an app
  restart the history is still viewable as an inactive session; the first follow-up automatically
  cold-resumes it (rebuilds the model/tools/system prompt from the persisted configuration snapshot, preferring the provider/model descriptor recorded at spawn)
  and continues the same conversation. Long transcripts open on the latest 20 turns and scroll-load
  older turns on demand instead of shipping the whole history in one IPC payload.
- **Background commands** — `execute` takes a `run_in_background` option for long-running
  processes (dev servers, watchers): the tool returns a job id immediately instead of blocking the
  turn, the model keeps working and reads output incrementally with `job_output` / stops it with
  `job_kill`, and a floating tray under the top bar lists every background command with collapsible
  per-task output and a stop control while the task is running; because it floats, opening it never
  shrinks the conversation area.
- **Persistent terminal** — `terminal_open` / `terminal_send` / `terminal_read` / `terminal_close` /
  `terminal_list` keep one shell session alive across calls, so `cd`, environment variables and
  virtualenvs persist (unlike one-shot `execute`). The session layer appends a per-command completion
  marker, splits output incrementally, keeps a bounded 256 KB ring buffer and terminates the whole
  process tree on close, on 10 minutes of idleness and on app quit. Because the shell is not
  sandboxed, `terminal_open`/`terminal_send` only work in the **full access** permission mode.
  The same PTY is reachable from a **right-side terminal panel**, opened from the **Start panel**
  (the header panel button toggles it; the top bar no longer carries a terminal button): opening the panel
  automatically creates a session when there is none, and the terminal is a **real PTY** —
  rendered by the open-source **xterm.js** (`@xterm/xterm` + fit addon) and backed by
  **node-pty** in the main process, so prompts, echo, ANSI colours, Ctrl+C, window resizing,
  scrollback and full-screen interactive programs (vim, top, …) behave like a native terminal.
  The panel has no internal new/close buttons: closing the last tab kills that session and
  auto-closes the whole panel; hiding it keeps PTY processes alive and replays their buffer on
  reopen. The panel belongs to the human and is **not limited by the conversation's
  permission mode** — only the model-facing `terminal_open`/`terminal_send` tools (which keep
  their own line-mode sessions) require full access. When a conversation has no workspace (or
  none is selected) the terminal opens in the user's home directory.
- **Start panel & embedded browser** — one header button owns the right-side column: with no
  panel open it shows the **Start** panel (workspace files `Ctrl+P`, new terminal `` Ctrl+` ``,
  browser `Ctrl+T`; the running-terminal badge lives on the terminal card), with any panel open
  it closes it, and the same width is kept when switching panels. The embedded browser is built
  on Electron `<webview>` (no preload, no Node integration, context isolation and sandbox):
  Chrome-style **tabs** (new/close, per-tab history), a **tab search panel** (search, open tabs,
  recently closed tabs with restore) and a **blank start page** — no default site and no Open
  button; type a URL in the address bar and press Enter to load it. Popups open in the same tab.
- **Programmable tool calls (PTC)** — `run_code` runs a JavaScript snippet in a `node:vm` context
  where `await tools.<name>(args)` calls the read-only tools (`read_file`, `grep`, `glob`, `ls`,
  `read_image`, `web_fetch`, `web_search`, `session_search`, …), so the model can loop, filter and
  aggregate results in one call instead of many round trips. Console output and the returned value
  are captured (capped at 20k/50k characters), synchronous work is limited to 5 s, the whole call to
  120 s with at most 200 tool calls. `node:vm` is not a security boundary, so like the terminal it
  only works in the **full access** permission mode.
- **Next-step suggestions** — `suggest_actions` offers 1–4 optional chips under every assistant
  reply (the legacy `propose_action` name is still rendered for old conversations). These are not
  questions: clicking a chip only inserts its `reply` (falling back to its label) into the composer
  and focuses it at the end; the user may edit it and send with the normal button / Enter, or ignore
  the suggestions and reply freely. A click never sends by itself. Every historical reply keeps its
  own chip row; read-only views (archived conversations, subagent sessions) render none.
- **Inline questions** — `ask_user_question` pauses the turn and opens a panel **inside the
  composer area instead of a separate window**: single/multi choice with a fixed "Other" free-text
  option, free-form questions, and several questions walked one at a time (Previous / Next /
  Submit). Submitting resumes the same turn. **Cancel does not end the turn** — the model receives
  `cancelled: true` and continues on its own, and the composer becomes editable again immediately.
- **Model routes for subagents** — `list_capabilities(kind:"models")` lists the enabled
  `provider:model` routes with a capability summary (image input, tool calling, reasoning) and marks
  the default, so `agent_create` and subagent configurations can pick a valid route instead of
  guessing; omitting the model inherits the main model.
- **Parallel & bounded tool calls** — when one model reply requests several read-only calls (read,
  glob, grep, `web_fetch`, …), they run concurrently instead of one after another; any write,
  command or unknown call forms a barrier and keeps the reply's order. Tools may declare a
  cooperative `timeoutMs`; a call that outlives it returns a readable timeout result and the turn
  continues instead of hanging.
- **Multi-file patches** — `apply_patch` applies Add / Update / Delete sections across several files
  in one call (`*** Begin Patch` … `*** End Patch`); the whole patch is validated in memory first, so
  a hunk that does not match writes nothing, and accepted changes still land in change review.
  Context matching tolerates trailing whitespace only (indentation stays strict). Small edits go
  through `edit_file` (unique `old_string` → `new_string`, optional `replace_all`).
- **Image results** — `read_image` returns the picture itself to the model; the result card shows it
  as a small thumbnail in its leading slot and opens the large preview when clicked, the image is
  stored with the message so it survives a restart, and history replay re-attaches the most recent
  tool images (bounded, like user pastes) so later turns can still look at them. Before a picture
  enters the conversation it is downscaled / re-encoded to the context budget (long edge ≤ 2048 px,
  ≤ 1.5 MB) — the same rule applies to `read_image` results and to images pasted or uploaded into
  the composer, and the file on disk is never modified.
- **Deliverables** — a `present` tool lets the model declare the finished work of a turn (1–4
  workspace files and/or knowledge-base documents, with one-line descriptions); the reply then shows
  a clickable list that opens each file in the workspace panel or each document in the library.
  Entries are validated first (a file must exist inside the workspace, a document must still exist),
  and the card is built from the validated list — a failed declaration shows no card instead of an
  unopenable one. Optional tool: pick it under the chat input (it is off until selected there, like
  every other tool).
- **Conversation recall** — the sidebar search covers conversation titles and message bodies for
  humans; for the model, `session_search` searches every conversation of the workspace for a
  literal keyword and returns the newest hits (topic id/title, role, time, a snippet around the
  match); `conversation_list` lists the most recent conversations (id, title, last update, archived
  flag) and `conversation_read` then reads the last N messages of a topic. All are read-only and
  workspace-scoped, so the assistant can follow a reference back to an earlier discussion.
- **Scheduled tasks** — `schedule_create` / `schedule_list` / `schedule_view` / `schedule_edit` run a
  prompt in its conversation on a one-off timestamp, every N minutes, or daily at `HH:MM`. Tasks live
  in the local database (`scheduled_tasks` / `scheduled_task_runs`, run history kept forever), fire a
  fresh turn when due while the app is running (missed runs are skipped, not replayed, and the live
  transcript mounts the scheduled turn immediately), and are managed from the sidebar **Schedules**
  page: card list with pause / resume / edit / delete and a permanent run-history viewer. A task's
  target is independent of the mode the app is currently in: pick **chat / work / plugin**, then an
  existing conversation of that mode (across workspaces) or **"new conversation"** to open a fresh
  conversation on every run. The new-task dialog also carries a per-task tool / skill / MCP selection.
  The old Settings → Schedules tab was removed in favour of that page.
- **Agent Teams & shared task board** — the main agent and its subagents coordinate through one
  task board (`team_task_create` / `team_task_list` / `team_task_claim` / `team_task_update`):
  tasks carry status, owner, `blockedBy` dependencies, advisory `writeScopes` and optimistic
  `revision` checks, so parallel workers claim one task at a time instead of colliding. The top bar
  shows live in-progress / pending / completed progress with owners and blockers; the task section
  header summarises the team's progress counters and each subagent row shows its current task count
  plus its accumulated token usage once the model reports it.
  Every create/claim/complete/update/delete is appended to a `team_task_event` log and the panel
  footer shows the most recent activity. Team membership
  is the existing subagent tree, not a separate agent type. Agent teamwork is opt-in per
  conversation (enable/disable it from the composer's model menu; off by default), and
  when disabled the `team_task_*` tools and team prompt section are not injected at all. The board
  is persisted as a per-topic JSON snapshot (`team_board`) and lazily rehydrated after a restart,
  including task ids, revisions, owners and tombstones.
- **Workflow orchestration** — a workflow tool lets the model write a JavaScript orchestration
  script (top-level `await`, `agent` / `pipeline` / `parallel` / `phase` / `log` / `args` hooks)
  that fans work out across many one-shot sub-agents, executed in a `node:vm` sandbox with no
  filesystem, network or timers, and with concurrency and total-agent caps.
- **Context compaction** — history is kept inside the model window by two mechanisms: a
  zero-cost tool-result pruner applied when history is replayed, and LLM summarisation that folds
  the oldest exchanges into a structured checkpoint persisted per topic and reused until the
  compaction boundary advances again.
- **Memory (Mnemon)** — a three-layer memory system in every workspace: runtime memory (a user
  profile plus a project memory file, injected every turn), project documents (Markdown archives
  with hot/cold tiering) and long-term memory spaces (graph relations with deep recall, backed by
  PGlite). It is exposed to the model as 13 `memory_*` tools (`memory_hot`, `memory_recall`,
  `memory_remember`, `memory_related`, `memory_link`, `memory_forget`, `memory_spaces`,
  `memory_space_create` / `_update` / `_merge`, `memory_document_search` / `_manage` and
  `memory_evolution_status`) and is configurable under More → Memory.
- **Skills** — a local directory of skills, where every sub-directory containing a `SKILL.md`
  (YAML frontmatter with `name` / `description`) is a skill. Skills are **never enabled by default**:
  pick them under the chat input (or in a scheduled task). The prompt carries only a short
  name/description index plus a compact `## Experience` digest for enabled skills; `skill` returns
  a table of contents and one section at a time, and `skill_search` returns matching snippets, so a
  long body is never dumped into the context. If no skill is selected, the model is told to discover
  one through `tool_search` / `tool_load` (the selection applies on the next turn) or to ask the
  user to pick one. More → Skills lists every skill with search; click a card to read the skill body
  (frontmatter stripped), or use its edit/delete actions to manage the raw `SKILL.md` file.
  In tool pickers the four scheduled-task tools appear as one **Schedules** choice and the MCP
  tools/resources as one **MCP** choice; selecting a choice expands to the underlying tools at run
  time, so the lists stay short and readable.
- **MCP servers** — connect Model Context Protocol servers over stdio (a local command such as
  `npx` / `uvx`, with arguments, working directory and extra environment variables) or over
  Streamable HTTP / SSE (URL plus request headers). Servers connect when added but their tools are
  **not injected by default**: choose the servers to use under the chat input (the MCP picker next
  to the Tools and Skills pickers) or in a scheduled task; the tools then join the same tool-call loop as the
  built-in and plugin tools. Connected servers' **resources** are readable too:
  `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource` return text inline and
  turn image resources into viewable attachments. Managed under More → MCP, where each server card
  also has a **resource browser**: it lists that server's resources and resource templates and
  previews text or image content in place (same read-only calls as the tools).
- **Web access** — two optional tools join the same tool loop: `web_fetch` retrieves one HTTP(S)
  URL and returns its readable text (HTML is reduced to Markdown, JSON/plain text pass through;
  local and private addresses are refused, responses are capped at 2 MB and 24k characters) and
  `web_search` runs 1–10 queries and returns title / URL / snippet rows for a follow-up
  `web_fetch`. Search providers are pluggable behind one interface and configured in
  **Settings → Web search**: the keyless built-in search (default fallback), DeepSeek's search API
  and Tavily (official SDK). Provider keys are AES-256-GCM encrypted with the machine key and only
  ever shown as a mask (first 6 + last 6); the default provider, automatic fallback and "request
  page content" behaviour are global settings. Both tools are off until selected under the chat
  input (or in a scheduled task).
- **Document reading** — `read_document` extracts text so Office attachments stop being binary
  black boxes: Word (`.docx`) plain text, Excel (`.xlsx`) every sheet as tab-separated rows,
  PowerPoint (`.pptx`) text per slide, plus plain-text formats (`csv`/`tsv`/`md`/`txt`/`json`/`yaml`).
  Output is capped at 20k characters by default and PDF is not supported yet.
- **Workspace files** — a file explorer pinned as the leading tab of the workspace panel, alongside
  the open-file tabs, and a CodeMirror 6 editor (with a Markdown rich/source toggle,
  language modes, search, folding, word wrap and caret/selection status) inside the assistant view,
  live-reacting to on-disk changes and warning when a file changed on disk while unsaved edits
  exist. Images, video, audio, PDFs and binary documents open with the system default app instead of
  the editor, and a chooser appears when the extension has no association, so a binary file is never
  rendered as mojibake.
- **Change review** — every model file write is recorded with before/after snapshots and per-file
  change history. One review entry (chat badge, tool card, explorer row, command palette of files)
  opens a diff that handles modifications, new files and deletions: per-hunk Keep / Revert, Keep
  all / Revert all, an explicit write of the per-hunk result, and read-only inspection of older
  revisions. The file editor opened from the explorer takes half of the window, keeps a readable
  minimum width, and follows window resizes. Reverts refuse to overwrite content that changed after the record unless the user
  confirms, and command-time changes are recorded as trace-only entries (no diff) instead of
  pretending to be reviewable. Snapshots are versioned, written atomically and isolated per
  account.
- **Git integration** — a Git view for the active workspace, opened from the Start panel (or
  `Ctrl+Shift+G`): the current branch / HEAD summary with ahead/behind against `origin/<current>`,
  a three-pane detail (uncommitted changes, refs and the topological commit history), a commit graph
  with merge/pass-through lanes, commit search by subject / author / hash, commit detail cards with
  copy-hash actions and an "unpushed" grouping. Data comes from the local `git` binary through the
  typed `harness:git-read` / `harness:git-commit-detail` channels; a missing repository, missing git
  binary or timeout is reported with its own explanation instead of an empty list.
- **Sandboxed commands & permission modes** — every session runs under one of three modes —
  **Read only** (`read-only`), **Workspace write** (`workspace-write`, the default) and
  **Full access** (`danger-full-access`) — and the `execute` tool wraps shell commands in an
  OS-level sandbox:
  a restricted token with capability SIDs on Windows, a self-built Landlock launcher (or `bwrap`
  when it is installed) on Linux, and the system `sandbox-exec` on macOS. A write outside the
  workspace is refused by the kernel and comes back to the model as a `[sandbox: …]` marker; when
  no backend is available the command is **not** run, with no unsandboxed fallback. Risky commands
  are shown for approval first, and a denied call can be retried once through the narrowly wider
  mode with an explicit prompt. The approval panel's Deny / Allow-once buttons drop their text and
  keep only the icons when the panel gets narrow; tooltips and screen-reader labels keep the full
  wording. The mode is stored **per conversation**: switching sessions restores their own mode, a
  new conversation starts from the default configured in Settings → Agent, and the selector in a
  blank conversation only affects the conversation it is about to create.
- **Failure recovery** — when a model request fails, a recovery dialog lets you switch to another
  configured model and resume from the interruption point: the prompt is not resent and completed
  tool calls are not re-run.

### Plugin hub & account — core feature

- **Optional sign-in** — a full-window sign-in page (`/login`) exchanges a username and password
  for a session on a Lattice node; the server address is editable under an advanced disclosure.
  The app stays fully usable as a guest — the assistant, the Library and local plugin installs need
  no account — while the hub catalog, publishing and cross-device sync do. "Remember me" stores
  only the username and the server address, never the password.
- **Sessions & device binding** — the access token lives in memory only; the refresh token is
  persisted, encrypted through the OS keystore when `safeStorage` is available (with a logged
  plaintext fallback where it is not) and tied to the node that issued it, so switching servers
  drops the old session. Startup restores and refreshes the session; a rejected refresh signs the
  user out, while a network failure keeps the session so an offline start does not sign anyone out.
  Sign-in registers a per-install device fingerprint and device name with the platform.
- **Account area** — the sidebar footer shows the avatar, display name, role and live sync state.
  Its menu opens account details (user id, server, last sync), jumps to the plugin hub, runs a sync
  on demand and signs out.
- **Hub catalog** — plugins published on the platform with version, author, tags, download count,
  install state and a source marker; search matches name, id, description, category, author and
  tags, and the category filter narrows the list. A card installs or updates one plugin, and
  "Update all" upgrades every outdated plugin, continuing past individual failures.
- **Version history & downloads** — each published version lists its size, source size, publish
  date and changelog, can be installed directly (so a machine can be pinned to an earlier version)
  and can be downloaded as a package or source archive after a checksum check. The README of a
  published plugin is rendered on its detail page.
- **Publishing** — publish a package folder or a `.zip`, publish a new version straight from the
  local source folder (version plus changelog), or import a folder and batch-publish the plugin
  directories inside it (one plugin, a repository of plugins, or a `dist/<id>` layout). Packaging
  and upload report per-phase progress (packaging → metadata → bytes). Who may publish is left to
  the platform; the client has no separate admin mode.
- **Source on disk** — installing a version that ships source also unpacks the source on this
  machine, under the plugin workshop's storage path (falling back to `userData/plugin-sources`),
  writes a `source.json` marker and backs up user-modified source before replacing it. "Edit in
  chat" opens that folder as a plugin workspace and conversation so the model can modify the
  plugin; when a chat cannot be created it opens the folder and reports that instead.
- **Cross-device sync** — it has two halves. **Install records** (version, enabled state, device id)
  sync through the hub: a pull applies the account's enabled flags, auto-restores missing plugins
  (default-on switch) and marks install records whose plugin was removed from the hub as orphaned
  (local package and data are kept); a push five seconds after a plugin lifecycle change writes the
  current records. The install sync pulls at startup, after sign-in, every 60 seconds while signed
  in and when the window regains focus, and "Sync now" runs it on demand. **Plugin data** no longer
  travels through the hub: it is the data platform's `plugins.state` dataset — one opaque entity per
  plugin, identified by the deterministic UUIDv5 of the plugin id, last-writer-wins by the plugin's
  own data revision (HLC breaks ties). A plugin that contributes a `PLUGIN_SYNC_SNAPSHOT` decides
  what its snapshot contains; the app falls back to `userData/plugin-state/<id>.json` for plugins
  without one. The dataset is recorded when a plugin calls `ctx.requestSync()` after persisting its
  data (with a lifecycle reconcile for file-backed plugins), and a post-apply effect runner delivers
  an incoming snapshot only after the database transaction commits, through the plugin's replace-
  semantics importer or an atomic state-file write; a replayed or older revision is dropped, so
  sync never duplicates or rolls data back. A payload of at least 16 KiB is gzip-compressed into a
  deterministic `gz1:` marker before encryption, so a large repetitive plugin snapshot stays inside
  the account's 1 MiB wire cap (an incompressible over-cap payload is held as
  **too large to sync** and reported in the Sync panel instead of blocking later changes). There is
  **no merge/conflict UI** for plugin data any
  more: convergence is last-writer-wins inside the data platform. Workspace files never leave the
  machine. The data platform's dataset registry is the only place that decides which user data may
  be synchronised, and only in a connected build (see
  [Editions and data platform](#editions-and-data-platform)).
- **Account-scoped local data** — plugin data and the plugin database live in a per-account
  container (`userData/profiles/<key>/`, where key = base URL + user id); the signed-in account's
  container is swapped into the root at startup. Signing in, signing out or changing the base URL
  swaps containers **in place** — the app pauses sync and streaming, closes the database, moves the
  directories, reopens the account's database, reloads plugins and refreshes the window, without
  restarting the process. Only when that is not possible (during very early startup) or fails (a
  file still held open by another process) does it fall back to `app.relaunch()`. Signed-out usage
  gets its own `anonymous` container and is never merged into an account implicitly. So two accounts
  on one machine never see or upload each other's plugin data.
- **Auto-restore** — the default-on "Auto-restore plugins" switch makes a pull reinstall plugins
  the account has install records for but this machine is missing (a new machine, a reinstall, a
  deleted folder). Per-plugin failures are itemised instead of aborting the rest, and switching it
  off makes a pull only list what is missing.
- **Orphaned install records** — an install record whose plugin was removed from the hub is marked
  orphaned and its local plugin and data are left untouched. The sync-details dialog lists restored
  plugins, restore failures and orphaned records; plugin data itself has no conflict counter or
  resolution dialog left, because convergence moved into the data platform (last-writer-wins).

### Model providers

- Multiple providers and models with **AES-256-GCM encrypted API keys**. The encryption key is
  derived with PBKDF2-SHA512 (600k iterations) from the machine profile — hostname, OS username and
  the app's `userData` path — so credentials are bound to that machine profile; a SHA-256 fingerprint
  of the derived key is stored in `provider-keystore.json` to detect an environment change and tell
  the user to re-enter the keys. The OS keystore (`safeStorage`) is not used for this key.
- Protocol-based configuration: pick a known platform or type any protocol identifier, and any
  unknown protocol is called in an OpenAI-compatible way. Custom endpoints can be OpenAI- or
  Anthropic-compatible.
- **Model profile autofill** — model IDs are matched against a bundled `models-profile.json`
  while typing, filling in the official display name, context window, max output and capability
  flags; anything unlisted can be filled in by hand.
- Fetch a model list from any OpenAI-compatible endpoint (`GET /v1/models`) and add models in
  batches, set a default chat model (and a separate default embedding model), pin favourites,
  and tune sampling parameters (temperature / top-p / top-k), thinking mode, image input support,
  context window, max output and per-conversation tool-call rounds.

### Application shell

- **Native window chrome** — on Windows the window is a plain system window: the native title bar
  carries the app icon, the name RytenBench and the system minimize / maximize / close buttons, and
  the app's light / dark choice is pushed to the system title bar and the DWM window border so the
  frame never keeps the wrong colour. macOS keeps `titleBarStyle: hiddenInset` with the traffic
  lights plus a slim self-drawn App / Edit menu strip; Linux uses the native frame.
- **Shell** — a themed sidebar (brand and version, Library / Plugin repository / More navigation,
  the assistant's conversation sidebar with its mode switcher, workspace tree and memory, and a user
  dock with the account block, notification popover, Settings and a light / dark toggle) next to the
  content area. The account block is the plugin hub's face in the shell: a guest button that leads
  to sign-in, or the signed-in avatar, display name, role and live sync state above
  its account menu. The old frameless shell — bottom bar, right bar, plugin-registered navigation —
  is gone; plugin routes still render in the content area but no longer own the chrome.
- **System pages** — the assistant (`/harness`, the default route), Library (`/notes`), Schedules
  (`/schedules`, scheduled tasks and their run history), Plugin repository (`/plugins`, with a
  per-plugin detail page at `/plugins/:pluginId`) and More (`/more/:tab`), with the shared assistant
  sidebar on the left. The sign-in page (`/login`) is the one full-window route: no sidebar, user
  dock or title strip.
- **More** — the assistant's own settings pages (Agents, Skills, Memory and MCP) are standalone
  screens under `/more/:tab`, chosen from the sidebar's More dropdown and laid out as a hero header
  above the same settings cards; the Settings modal no longer carries an assistant group.
- **Weather** — the assistant's `get_weather` tool returns current conditions and up to a 16-day
  forecast from Open-Meteo, using the configured IP-based location when no place is given. The main
  process caches the local conditions and exposes them over `window.api.weather`; there is no
  standalone weather page or card — the user-facing surface is the tool (and the weather-themed
  welcome copy).
- **Settings** — a single-group modal: General (interface language, theme, tray behaviour, desktop
  pet, OS notifications), Models, Web search, Knowledge graph, System data (the local data platform:
  vault + lock screen, backups, sync scope) and System info. Plugin management lives on the Plugin
  repository's detail page; the plugin workshop and third-party plugin settings pages are dialogs
  inside Plugin repository; Settings itself only holds the app's own configuration.
- **Localization** — Simplified Chinese and English, switchable at runtime without restart, and
  the main process renders tool output and progress text in the current language too.
- **Theme** — light / dark / auto, where auto follows the time of day (light from 6:00 to 18:00).
- **Desktop pet** — an optional always-on-top transparent companion window with a procedurally drawn
  3D robot (or a user-imported `.zip` Three.js model package up to 64 MB): facial expressions and
  animations, drag to move, a measured hit region so the window is click-through outside the model,
  size scaling and snap-to-corner, per-event reactions (assistant state, notifications, schedules,
  plugin and power events, with per-source switches and quiet hours) and a farewell animation on
  quit. Configured under Settings → General → Desktop pet; it has its own renderer entry
  (`src/renderer/src/pet/`) and 25 `pet-*` IPC channels.
- **Lock screen** — an optional lock screen whose unlock factors are the data vault's: a WebAuthn
  PRF fingerprint, a passphrase or a recovery code, verified in the main process and never exposed
  to the renderer. It is configured together with that vault under Settings → System data → Vault;
  without a vault there is no factor to unlock with, so the screen cannot be enabled until one
  exists. It locks on app launch, on Esc, on minimize or hide-to-tray, on system lock/suspend and
  after the configured idle period, and the locked state lives in the main process — a page reload,
  a renderer crash or an app restart cannot reveal content. Locking is two-phase: the overlay appears
  immediately while in-flight AI turns, scheduled runs and background jobs drain, then the encrypted
  profile is sealed and the vault key is dropped. Content is blurred at 64px behind a full-screen
  frosted overlay, the window is excluded from screen capture (share/screenshot sees black) until
  unlocked, and the same unlock panel is offered from System data → Vault.
- **Settings safety net** — every settings change is copied to `settings.backup.json`. At startup
  a missing or corrupt `settings.json` is restored from that backup (invalid files are archived,
  not deleted), so deleting the settings file cannot silently disable the lock screen.
- **System tray** — closing the window can keep the app resident in the tray (restore or quit from
  the tray menu); single-instance behaviour focuses the existing window instead of starting a
  second copy.
- **Startup & failure handling** — the main window is created and shown immediately, covered by an
  in-app startup splash (mascot, current task, progress) fed over IPC while the main process
  initialises the database, migrations, workspace and plugin host in the background; the splash
  reports a failed initialisation instead of leaving a blank window, and fades into the interface
  once the first frame is ready. Around that: a renderer error boundary that offers a reload,
  renderer-crash recovery that rebuilds the main window, crash dumps collected locally
  (`userData/Crashpad/reports`, never uploaded), and a database recovery path that archives an
  unreadable PGlite profile — both a corrupt plaintext database and a corrupt encrypted snapshot are
  backed up aside, never deleted — and restarts from an empty database, so a damaged profile cannot
  dead-end the splash screen.

### Editions and data platform

- **Two editions from one repository** — `rytenbench.config.json` at the repository root decides
  whether a build ships the Lattice account, hub and cloud transport. `pristine: false` (the
  committed default) builds the connected edition; `pristine: true` builds the local-only edition,
  and `rytenbench.pristine.config.json` already contains that setting. `pnpm build:connected` and
  `pnpm build:pristine` run the matching `electron-vite build`, and
  `RYTENBENCH_EDITION_CONFIG=<file>` points a build at another config without editing the tracked
  one. The edition is a compile-time constant: Vite aliases one `@cloud` module per process (and
  `@backup` for the backup subsystem), so the unused edition's module graph is never bundled.
- **What a pristine build excludes** — the Lattice sign-in route, the account dock and account
  provider, the platform-backed part of the plugin repository (the local installed list, local
  install and the workshop stay available in both editions), the Lattice account/cloud-sync
  transport (including account backup registration and vault key escrow, which answer `unsupported`
  or report `registeredToAccount: null` in that build), the `window.api.lattice` preload surface and
  every `lattice:*` IPC channel. Plugin
  calls to `ctx.lattice` fail with an *unavailable capability* error instead of contacting a
  server; the local features (notes, assistant, local plugin management and the vault) work in both
  editions.
- **No backup subsystem in a pristine build** — the backup store, the `data-platform:backup:*`
  channels and the background backup maintenance job are connected-edition surfaces: a pristine
  profile never creates `userData/backups`, registers no catalog/restore/delete/pin/usage/
  maintenance channel and never arms the verify/retention/GC loop, so the service answers
  `unsupported` for every backup call. The whole subsystem sits behind the `@backup` edition seam
  (`src/main/backup/{connected,pristine}.ts`), so its modules, the PGlite exporter/importer and the
  maintenance job are not part of a pristine main bundle either; the preload bridge omits the backup
  methods and the renderer never imports the backup views. The connected edition keeps the encrypted
  local catalog (payloads never leave the device either way). `pnpm verify:editions` builds both
  editions and scans `out/` for the Lattice markers (`lattice:`, `/v1/hub`, `LatticeProvider`,
  `lattice-session`, `lattice-sync`) **and** the backup markers (`[BackupMaintenance]`,
  `[DataPlatformBackupMaintenance]`): the connected bundle must contain them and the pristine
  bundle must not.
- **Activity in the sidebar footer** — a pristine window has no account block; its footer slot shows
  a one-line running-work summary (conversation turn, plugin operation, self-evolution review,
  workspace indexing) pushed by the main process over `app-activity:*`. The popover lists every
  running task with its statistic/progress and jumps to the matching page; failed work stays visible
  (and is acknowledged when the popover closes), while an idle dock falls back to the local vault
  status. The main process owns the feed (`src/main/activity/`), so producers never talk to the
  renderer directly.
- **Installers follow the same switch** — `pnpm package:pristine` and `pnpm package:connected`
  (`scripts/package-edition.mjs`, a wrapper around the tracked
  `.github/scripts/package-edition.mjs`) build the sandbox assets, build the chosen edition and pack
  it into `dist/<edition>/` as that platform's release artifacts — on Windows
  `RytenBench-<version>-<edition>-setup.exe`, on macOS `.dmg`/`.zip`, on Linux `.AppImage`/`.deb` —
  together with that edition's update metadata: `latest.yml` for the connected build, `pristine.yml`
  for the local-only one (plus the `-mac` / `-linux` variants). The wrapper forwards
  `--platform <windows|macos|linux>` (default: the host platform) and `--output <dir>`, and `--dir`
  stops after the unpacked app for a quick smoke check (no installer and no update metadata are
  produced in that mode). The packaging pass is an electron-builder config override
  (`directories.output`, `publish.channel`, edition-suffixed artifact names, `electronDist`), so
  `electron-builder.yml` stays the single source of truth and is never rewritten. After packing, the
  metadata is stamped with the edition and the packaged `app.asar` SHA-256 — that is what keeps an
  install on its own edition (see [App updates](#app-updates)). A release publishes **both**
  editions of the same version: two installers per platform and both manifests under one tag. The
  Electron distribution is staged
  once under `dist/.electron-dist` without `default_app.asar` to avoid a Windows unlink race, and
  the edition build writes `out/` with the Lattice seams swapped out (pristine) or kept in
  (connected). Packaged-edition proof recorded on `0.2.6` artifacts: the extracted pristine
  `app.asar` contains exactly **7** occurrences of the five bundle markers — all 7 inside the
  workshop-template `?raw` documentation regions, **0 executable** — while the connected
  `app.asar` contains **120** (7 documentation + 113 executable); a packaged pristine app starts,
  applies its local database migrations and logs **no** `[Lattice]` / `[DataPlatformSync]` line,
  and a packaged connected app starts with `window.api.lattice` present and its account entry
  showing **未登录** (not signed in).
- **System data lives in Settings** — there is no sidebar entry and no top-level `/data` route:
  the data platform is a section of the Settings modal under **General → System data**
  (`components/system/settings/SystemDataSettings.tsx`, registry `sections.tsx`) with a segmented
  control for **Overview** (vault state, exact backup-store usage, maintenance and sync status),
  **Backups** (encrypted, content-addressed snapshots that list their datasets, entity counts and
  stored/uncompressed bytes, with create / restore / pin / delete, an inline detail view that adds
  per-backup reclaimable bytes, and — in a connected build — one tag per backup: `Registered to
  account` / 已登记到账号 or `This device only` / 仅本机), **Sync** (per-dataset switches, a "remove
  one item from sync" picker and the local outbox-maintenance status: last run, folded changes,
  pruned rows) and **Vault** (keystore protection status, passphrase upgrade, one-time recovery
  code, WebAuthn PRF fingerprint enrolment/unlock, profile-sealing status, and — while no local key
  exists — restore from the account's key escrow). Old `/data/**` deep links open Settings on that
  section. The panel is edition-selected: `PristineSystemDataSettings.tsx` renders the **Vault**
  alone (no segmented control, no refresh row) and never imports the overview, backup or sync views,
  so those modules are not part of a pristine renderer build.
- **Vault, backups and sync** — the profile's encryption identity is one random 32-byte **data
  key**, protected by default with the operating system keystore (`safeStorage`: DPAPI on Windows,
  Keychain on macOS, libsecret on Linux; only ciphertext is written to `userData/vault/device-key.json`).
  Backups and sync therefore work from first use without the user creating anything, and a startup
  auto-unlock (`tryAutoUnlockProfileWithDeviceKey`) opens encrypted data without a prompt while the
  lock screen is off. A stale `lock.view: true` left behind after the vault was removed is repaired
  at startup (the keystore key is used again) instead of leaving backups/sync without a data key.
  A restored signed-in session provisions the key without a password; when the account already
  escrows a different key, sync and backups pause with an explicit "restore the account key" state
  rather than silently creating a second identity. A passphrase vault is now an **optional hardening
  layer**: it wraps the same
  data key, so upgrading to it never changes the encryption identity and different passphrases on
  different devices are compatible. Once a vault exists the PGlite profile is **always encrypted at
  rest**: the database runs in memory and its only on-disk form is one encrypted gzip snapshot, so
  locking no longer closes it — a lock flushes a bounded snapshot and, once running AI/scheduled
  work drains, drops the data key (the database subkey stays in memory). Enabling the lock screen
  deletes the keystore copy and brings the startup vault gate back (passphrase / recovery code /
  fingerprint before the database is opened; the same PRF unlock is offered in System data →
  Vault). A profile that never initialises a vault keeps its database plaintext at rest, and the
  `plugin-state/*.json` settings files (the fallback for plugins without a snapshot contribution),
  file-history, chat caches, settings and logs are outside the encrypted store. Synced plugin state,
  by contrast, lives in the account database (`plugin_state_sync`) and is inside the encrypted store
  once a vault exists. Backups are encrypted and content-addressed; after every unlock and daily at
  03:00 a maintenance cycle verifies the newest backups, applies retention (last 10 plus one per
  week for three months; pinned backups survive) and garbage-collects unreferenced chunks. Sync
  payloads are encrypted client-side with the data key, and a synced item can be forgotten locally
  (tombstone plus an account purge when the account is live). The local outbox is bounded by an
  hourly job that folds superseded pending changes and prunes acknowledged rows older than a week.
  The same area exists in both editions; a pristine build simply has no account controls.
- **Second device: account-rooted data key** — every sign-in runs `ensureAccountKey`: a machine with
  no key adopts the account's escrowed key, a machine whose account has no record uploads one
  (wrapped with the account password through scrypt + AES-256-GCM), and a machine whose local key
  differs from the record reports `key-mismatch` instead of syncing with a foreign identity (both
  keys are preserved; sync stays paused until the user resolves it on a device that holds the
  complete data). The escrow record is versioned (`rytenbench.vault-escrow` v2 carries the public
  SHA-256 key id; v1 records remain readable) and is never overwritten silently. The server never
  sees the data key or the password. There is no automatic merge for machines that already created
  independent keys, and no in-app account-password change flow yet (adding one requires an explicit
  re-escrow step, because the record's KEK is derived from the password that was current when it was
  written).
- **Account backup catalog** — local backups stay local and encrypted; only their manifest metadata
  (dataset ids, entity counts, stored/uncompressed bytes, created-at, device id, optional label) is
  registered to the account (`PUT/DELETE/GET /v1/data/backups`). Registration is **best effort**:
  an offline device or a failed call never fails the local backup, the catalog reports `unknown`
  while the state cannot be read, and the next catalog refresh registers local backups the account
  does not know about (so backups created offline converge). Deleting a backup unregisters it;
  automatic retention deletes local backups without unregistering them, so the account-side catalog
  can hold a stale row until it is deleted. The Lattice console reads this catalog.
- **Sync correctness guarantees** — last-writer-wins is decided by HLC, not arrival order: a pulled
  change older than a still-pending local edit is skipped (`supersededByLocal`) instead of
  reverting the local row, and the pending edit is pushed with a rebased base cursor. The cursor
  only advances with the applied, contiguous page (a hole is a protocol error, not a skip), and
  push is idempotent by `op_id` with persisted per-batch outcomes, so a lost acknowledgement cannot
  duplicate data. The sync loop rebinds to the database instance after a swap (vault creation,
  account switch, unlock reopen) instead of failing every later cycle against a closed PGlite
  instance; login/logout switch the account data space *before* publishing the signed-in state; and
  atomic JSON writes retry the Windows rename lock instead of falling back to an app restart.
- **Large payloads: wire compression and the stalled-too-large path** — a canonical payload of at
  least 16 KiB is gzip-compressed into a versioned `gz1:<base64>` marker *before* the vault seals it
  (fixed level, no filename/timestamp, so the encoding is deterministic); smaller payloads cross the
  wire byte-identically and the local dataset payload, its hash, the outbox and backups stay
  uncompressed. Decoding is strict (an unknown marker version or an invalid gzip body is a
  non-retryable server-data error) and inflating is bounded at 64 MiB so a hostile account cannot
  turn a small stored payload into a decompression bomb. The transport reports its wire budget, and
  the engine preflights every pending change (and any persisted open batch) against the server's
  1 MiB per-change cap: a payload that still cannot fit is pinned as **stalled** with
  `stall_reason = 'payload-too-large'`, surfaces as `stalledTooLarge` in the Sync panel with a
  "too large to sync" explanation, and no longer fails or wedges the ordered batch behind it.
  Compression is not chunking: an incompressible payload above the cap still cannot sync.
- **Plugin data is a dataset, not a hub channel** — plugin state travels as `plugins.state`, one
  opaque entity per plugin. The entity id is the deterministic UUIDv5 of the plugin id (a wire
  constant), the payload is `{ pluginId, rev, data, updatedAt }` where `data` is the plugin's own
  JSON and `rev` its monotonic data revision; LWW is by `(rev, HLC)`. A DB-only applier writes the
  store-of-record row inside the sync transaction and never runs plugin code there; a post-apply
  effect runner delivers rows whose `rev > applied_rev` afterwards, through the plugin's
  `PLUGIN_SYNC_SNAPSHOT.import` (replace + idempotent) or an atomic `plugin-state/<id>.json` write.
  Local data is recorded by `ctx.requestSync()` (plus a lifecycle reconcile for file-backed
  plugins), which bumps the revision, appends the outbox row and writes the row already applied.
  A snapshot never deletes local rows for plugins it omits, and a replayed or older revision is
  ignored. There is no plugin-data conflict/merge UI: convergence is last-writer-wins only. The
  legacy hub 256 KiB snapshot cap no longer applies. A single change is still one server payload,
  so a plugin snapshot is bounded by the account's 1 MiB wire cap — about **576 KiB of
  uncompressed plaintext** after the vault envelope and the transport's base64 layer. Repetitive
  JSON snapshots fit comfortably because of the wire gzip: a ~1.3 MiB snapshot compresses to a
  ~128 KB wire payload (local measurement: 1,331,351 B plaintext → 72,120 B `gz1:` marker →
  128,272 B on the wire), and the live client script pushes 800 KiB successfully. An
  **incompressible** snapshot above the cap still cannot sync; it is pinned as stalled
  (`payload-too-large`) and explained in the Sync panel instead of wedging the outbox (see
  `docs/acceptance/2026-12-data-platform-acceptance.md` §6).
- **Plugin-state migration for existing users** — the first connected startup after the upgrade
  imports the retired hub sync's local data once per account database: the per-plugin revisions
  from `lattice-sync.json`, the `plugin-state/<id>.json` files, and the `.lattice-sync-base/<id>.json`
  merge bases (a snapshot plugin's last hub-synced payload is used when its main module is not
  loaded). Imported rows are queued in the outbox so they reach the account, and an imported row
  never overwrites a newer local/account revision. A snapshot plugin that cannot be read yet is
  retried (bounded); if it stays unreadable the marker is left unset and the next startup retries.
  The migration reads **local** files only — the retired hub data channel is not read — and the
  legacy files are left in place (no cleanup step yet).
- **Token usage sync** — `assistant.usage` (`harness_dialogue_usage`) is an append-only dataset:
  one row per assistant reply, identified by the deterministic UUIDv5 of the owning topic's portable
  id and the assistant reply's portable message id, so a replayed change, a snapshot or a backup
  restore collapses onto the same entity. The usage summary is a `SUM` over rows, so two devices'
  token counts merge as a union and never double count; a row whose topic/reply has not arrived is
  deferred until the parent exists. Usage rows are included in the backup export/import path but
  not in the default backup selection (schedule runs are treated the same way).
- **Scope in this build** — the data platform (transactional outbox, HLC clock, dataset registry,
  `data-platform:*` IPC, encrypted sync payloads and encrypted backups) is compiled into both
  editions. The registry declares 13 datasets and **all 13 are wired end to end** (change
  recording, appliers, backup export/import, duplicate-free replay; the wiring landed at
  `e1639a8`, and the current tree is `676f131`):
  `notes.documents`, `notes.document-links`, `notes.images`, `notes.wikis`, `notes.todos`,
  `notes.todo-dependencies`, `assistant.topics`, `assistant.messages`, `assistant.usage`,
  `assistant.schedules`, `assistant.schedule-runs`, `settings.app` and `plugins.state`. The
  `SYNCABLE_DATASETS`, `SUPPORTED_BACKUP_DATASETS` and applier-registry lists each name the same 13
  ids, and the Lattice server's dataset allow-list is the same 13. Connected sync additionally
  requires the account server to advertise the `/v1/data` API. The Lattice server repository
  implements it (branch `refactor/cleanup`, HEAD `4f06ae0`; the `/v1/data` implementation landed at
  `246d69a` and retention/heads at `4f06ae0`): capabilities, push with persisted batch outcomes and
  device-epoch restart inference, dense per-account pull with `min_cursor`, snapshot, per-entity
  purge, key escrow and the account backup catalog, plus **per-account change-history retention**
  and `GET /v1/data/heads`. Retention (`[data] retention_days`, default 30, `0` = keep forever;
  migration `0016_data_retention.sql`) is a daily `data-prune` job (the first loop iteration is the
  startup catch-up) that deletes one contiguous **prefix** of each account's dense change stream,
  advances that account's `min_cursor` floor and drops expired stored `data_batches` outcomes;
  entity heads are never pruned, so a client below the floor rebuilds from `/v1/data/snapshot`
  without losing current state. `GET /v1/data/heads` returns every head including `op: delete`
  tombstones (the server half of the reconciliation guarantee; the desktop client does not consume
  it yet). The dev deployment (`lattice-dev` compose stack) has been exercised end to end by the
  live scripts below — but there is **no production deployment**; packaged installers do exist and
  were smoke-run (see the installer bullet). The legacy `/v1/hub` plugin-**data** channel is
  retired on the desktop side (its `sync.ts`/`merge-base.ts` modules, `data_rev` conflict/merge IPC
  and UI are gone); the hub now only syncs install records and serves the catalog/publish/review
  surfaces. Assistant topics carry a path-derived workspace key, so a topic whose workspace path
  differs on another machine stays deferred until that workspace exists locally. Plugin-data
  convergence is LWW only (no merge resolution); a compressible large snapshot now syncs through
  wire compression, while an **incompressible** one above the 1 MiB wire cap is pinned as stalled
  (`payload-too-large`) and shown in the Sync panel — both are recorded as residual gaps.
- **Lattice console is the data platform** — the Lattice repository's web console (`lattice/web/`)
  is now organised around account data: a two-level **area → page** navigation that
  leads with **Data platform** (Data overview, Account data, Datasets, Devices & cursors, Forgotten
  records, Backup directory), an account-level backup catalog with per-dataset breakdowns, and a
  read-only operator API `/v1/admin/data/*` gated to `admin`/`ops`. Plugin data browsing was
  removed (page, route, API wrapper and the plugin-detail data preview), so synced plugin JSON is
  never shown; the plugin repository and review pages keep their install/version/review metadata
  only, and plugin data arrives at the account through `/v1/data` (`plugins.state`), never through
  the hub endpoints.
- **Live end-to-end checks** — two local scripts exercise the real HTTP transport against a running
  `lattice-dev` stack with throwaway accounts: `node scripts/lattice-data-e2e.mjs` runs the raw
  `/v1/data` protocol (capabilities, push/replay, sequence gap, conflicts, dense pull, snapshot,
  purge, key record, account isolation; **26/26 checks**) and
  `node --no-warnings scripts/client-sync-e2e.mts` runs the real desktop transport, vault and sync
  engine (device A pushes, the master key is escrowed, device B restores from the account record
  and decrypts byte-identically, conflicting edits converge, an 800 KiB plugin snapshot crosses the
  compressed wire and is pulled back byte-identically, and a purge reaches B as an empty tombstone;
  **20/20 checks**). Both accept a base URL argument or `LATTICE_DEV_URL` (default
  `http://127.0.0.1:8088`), need the stack up
  (`docker compose -f <lattice>/deploy/compose/dev.yaml up -d`) and the dev seed account. The GUI
  driver `tests/live/gui-live-test.mjs` is gitignored and drives the app over CDP: the last
  recorded result is **37/37** on a dev build (the `e1639a8`-era run; the four defects it surfaced
  were fixed in `ac86999`), and a newer run is in progress under the lead and is not claimed here.
  The console CDP smoke is 47/47. Packaged installers for both editions exist and were smoke-run
  (installer bullet above); the full §7 manual checklist has not been executed on packaged
  artifacts.
- **Docs** — design: `docs/design/2026-12-data-platform-and-editions.md`; acceptance report:
  `docs/acceptance/2026-12-data-platform-acceptance.md`.

---

## Plugins

Plugins are third-party extensions. They are not bundled with the app, they are loaded from
on-disk packages (`userData/plugins/<id>/`) through the plugin host, and they can be enabled,
disabled or uninstalled at any time. They are installed from the **Lattice plugin hub** or from a
local package.

Notes, the AI assistant and the plugin hub are **not** plugins: they are core features compiled into
the application (see [Features](#features)), so they never appear in the registry below.

| Plugin         | What it provides                                                      |
| -------------- | --------------------------------------------------------------------- |
| `task-planner` | Planner with a Gantt chart and hierarchical task tree                 |
| `music-player` | Folder playlists, playback controls, mini player, metadata extraction |

Both are published on the Lattice platform and are installed from the in-app plugin hub (route
`/plugins`) or from a locally built package. A fresh install therefore has an empty plugin registry
until the user installs one.

### Installing and publishing plugins

1. **Plugin hub** — sign in with a Lattice account and the `/plugins` page lists the plugins
   published on that platform. Installing a version downloads its package over a presigned URL
   (the access token is not forwarded to object storage), verifies its `sha256`, unpacks it
   (rejecting path traversal), validates `plugin.json` and installs it into
   `userData/plugins/<id>/`. Versions can be upgraded or rolled back one at a time from the
   version history; "Update all" walks every outdated plugin. A version that ships source also
   unpacks that source for editing (see
   [Plugin hub & account](#plugin-hub--account--core-feature)).
2. **Local install** — install from a local `.zip` package or an unpacked plugin folder; this needs
   no account.
3. **Publishing** — publish a package folder or a `.zip`, publish a new version from the local
   source folder (version plus changelog), or import a folder and batch-publish the plugin
   directories inside it. A publish uploads the installable package and the matching source archive
   together, so the plugin stays editable on whichever machine installs it.

The legacy static-index distribution path is **gone**: there is no `plugins.json` / Release-asset
download code left (its IPC channels, URL rules and installer module were removed), so the hub — plus
local installs — is the only source of plugins.

A plugin can be **enabled / disabled** at any time: disabling it unloads its routes, menu entries,
settings pages, providers, IPC channels, event channels, i18n resources and AI tools immediately.
**Uninstalling removes its code**: the plugin detail page always keeps the plugin's data, while the
plugin workshop's draft uninstall offers an opt-in "also delete all data" checkbox (each plugin
declares what that would remove). Data is therefore still there after reinstalling unless it was
explicitly purged.

### Plugin package layout

Third-party plugins use the shape below; the host-side loader and installer in this repository
(`src/main/plugins/`) and the in-app workshop (`src/main/workshop/`) work with any directory
following it:

```
<id>/
  plugin.json            id / name / version / description / icon / entry files
  main.cjs               bundled main-process entry (install(ctx))
  renderer.mjs           bundled renderer entry (default { manifest, install(ctx) })
  chunk-*.mjs            lazy chunks
  plugin.css             optional styles, injected by the plugin host
```

`icon` is a Remix Icon name, a `plugin://<id>/icon.svg` URL or a `data:` URI; hub cards, the detail
page and the plugin's sidebar menu all render it, and a stable colour-plus-glyph fallback derived
from the plugin id is used when nothing usable is declared.

Source layout before bundling, as used by the companion repositories:

```
<id>/
  manifest.ts            id / name / version / description / icon / inject / routes / menu
  main/
    index.ts             export function install(ctx: MainPluginContext)
    ipc/                 this plugin's IPC channels (ctx.registerIpc)
    db/schema.ts         this plugin's Drizzle tables
    db/mapper.ts         row types and queries (through withOrm)
    services/**.ts       business services
  renderer/
    plugin.tsx           export default { manifest, install(ctx) }
    api.ts               thin wrapper over window.api.plugin.invoke/on
    Index.tsx            route page (lazy-loadable)
    components/ hooks/ utils/
  shared/**.ts           main/renderer DTOs
  locales/index.ts       zh-CN / en-US copy, registered with the plugin
```

Plugins are built **in the app** (workshop: `plugin_build` / `plugin_publish`) or with the plugin
repository's own build script; either way the result is a disk package
(`plugin.json` / `main.cjs` / `renderer.mjs` / `chunk-*.mjs` / optional `plugin.css`) that is
installed into `userData/plugins/<id>/`. The application ships **no** bundled plugins: there is no
`resources/plugins` in the installer and no `build:plugins` step.

### AI runtime (`src/main/ai/`)

The assistant does not use a third-party agent framework. `src/main/ai/` is a small, self-maintained
runtime that covers exactly the capability surface this application needs:

- `messages.ts` — `HumanMessage` / `AIMessage` / `SystemMessage` / `ToolMessage` / `AIMessageChunk`,
  including multimodal content blocks and the `usage_metadata` / `reasoning_content` fields the
  streaming and usage layers read;
- `tools.ts` — the `tool()` factory and `StructuredToolInterface`; zod schemas are converted to JSON
  Schema for each provider and validated before execution (invalid arguments are reported back to
  the model);
- `chat-model.ts` — the `BaseChatModel` contract: `invoke()` always streams internally and reports
  incremental chunks to the graph, `bindTools()` returns a lightweight wrapper so concurrent agents
  never mutate each other's tool sets. There is deliberately **no built-in retry** — retry budgets
  live in `runtime/harness/model-recovery.ts`. A provider that returns no text and no tool calls
  (an empty stream, or a gateway error page served with a 2xx status) is retried once with a
  **non-streaming** request before it is reported as an error, which keeps gateways whose streaming
  implementation is broken working (this is a common gateway default). If both attempts
  are empty, a `ModelEmptyResponseError` carrying the provider, model, `finish_reason` and both raw
  payloads is raised, so the real upstream failure is visible instead of a silent empty turn;
- `graph.ts` — a minimal state-graph engine (`Annotation` / `StateGraph` / `START` / `END`), including
  `streamMode: ['messages']` token chunks and `GraphRecursionError` for graceful round-limit handling;
- `output-parsers.ts` — `StructuredOutputParser` for the knowledge-graph extraction pipeline;
- `providers/` — one implementation per protocol: OpenAI-compatible (OpenAI, DeepSeek, xAI,
  OpenRouter, Mistral, custom endpoints), Anthropic Messages, Gemini, Vertex AI (Express Mode API key
  or service-account / gcloud ADC OAuth), Ollama (NDJSON), Bedrock Converse (bearer token or SigV4 +
  AWS event-stream) and Cloudflare Workers AI.

OpenAI-compatible providers are deliberately permissive, because gateways differ in the details:
both base-URL conventions work (a bare host is probed with `/v1/chat/completions`
first, a versioned or custom path keeps the OpenAI SDK's `base_url + /chat/completions`), the
stream parser accepts standard SSE, CR-only framing, bare NDJSON lines, JSON arrays and mislabeled
content types, and a gateway that rejects optional fields (`stream_options`, `thinking`,
`reasoning_effort`, …) with 400/422 gets one retry with a minimal, broadly compatible request
body before the error is reported.

Plugins see the same implementation through `@host/main/ai/*`; the legacy specifiers are
kept only as aliases in the plugin host table so already-published plugins keep loading.

### Host contract

Plugin packages never bundle their own copy of the database, React or i18n. At build time imports
pointing into the core or the host UI are rewritten to `@host/**` specifiers, and at runtime the
host injects the single instances it already has:

- **Main process** — `globalThis.__RB_HOST_RESOLVE__` resolves the host module table in
  `src/main/plugins/runtime.ts` (`@host/main/**`, `@host/shared/**` and the legacy aliases); other
  bare modules (electron, zod, drizzle, …) resolve to the host's own instances from
  the application root.
- **Renderer** — an ESM bridge served from `plugin://host/ui.js?m=<key>` exposes 15 host UI
  modules (i18n, hooks, Markdown components, settings UI, routing skeletons, utilities) plus 8
  vendored libraries (react, react-dom, antd, @remixicon/react, @ant-design/icons, dayjs) so
  provider contexts and component instances stay shared.

Main-process context API: `registerIpc`, `registerEvent`, `effect` (LIFO rollback), `contribute`
and `provide`. Renderer slots: `route`, `menu`, `settingsSection`, `appProvider`,
`globalComponent`, `api`, `i18n`, `events`, `storage` — plugin settings sections and the workshop
render as dialogs inside Plugin repository, and the shell slots of the old frameless UI (title bar,
bottom bar, right bar) are no longer rendered. Contribution points let plugins extend each other
without importing each other, and the same contract is reused by the system features: the assistant
pulls AI tools from `harness.tool` contributions (this is how the notes system feature exposes its
document, wiki, todo and graph tools to the model), and `plugin.purge` lets a feature or plugin
clean up its own data on uninstall.

Channel naming is namespaced as `plugin:<id>:<channel>`; the host validates ownership, rejects
duplicates, and pushes the authoritative channel list to the preload whitelist whenever plugins
are loaded or unloaded.

More detail lives in [`src/main/plugins/`](src/main/plugins/) (host, context, runtime table) and
[`src/main/workshop/README.md`](src/main/workshop/README.md) (draft → build → verify → publish, and
the `WORKSHOP.md` contract generated for every draft).

---

## Tech stack

| Layer            | Technology                                                                                                                                                                   |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework        | [Electron](https://www.electronjs.org/) 44                                                                                                                                   |
| UI               | [React](https://react.dev/) 19 + [TypeScript](https://www.typescriptlang.org/) 5.9                                                                                           |
| Build            | [electron-vite](https://electron-vite.org/) 6 + [Vite](https://vite.dev/) 8                                                                                                  |
| Component system | [Ant Design](https://ant.design/) 6 + [Tailwind CSS](https://tailwindcss.com/) 4                                                                                             |
| Routing          | [React Router](https://reactrouter.com/) 7 (hash routing)                                                                                                                    |
| i18n             | [i18next](https://www.i18next.com/) 26 + react-i18next                                                                                                                       |
| Markdown editor  | [TipTap](https://tiptap.dev/) 3 + [tiptap-markdown](https://github.com/ueberdosis/tiptap-markdown)                                                                           |
| Markdown view    | [react-markdown](https://github.com/remarkjs/react-markdown) + remark-gfm + rehype-katex/highlight                                                                           |
| Diagrams & math  | [Mermaid](https://mermaid.js.org/) 11 + [KaTeX](https://katex.org/) + [highlight.js](https://highlightjs.org/)                                                               |
| Code editor      | [CodeMirror 6](https://codemirror.net/) via [@uiw/react-codemirror](https://github.com/uiwjs/react-codemirror) + [@codemirror/merge](https://codemirror.net/docs/ref/#merge) |
| Agent runtime    | In-house `src/main/ai` runtime (chat models, tools, messages, minimal state graph) — no third-party agent framework                                                          |
| Database         | [PGlite](https://pglite.dev/) 0.5 (PostgreSQL compiled to WebAssembly) + [Drizzle ORM](https://orm.drizzle.team/) 0.45                                                       |
| Settings store   | [electron-store](https://github.com/sindresorhus/electron-store) 11                                                                                                          |
| Graph rendering  | [ECharts](https://echarts.apache.org/) 6                                                                                                                                     |
| Validation       | [zod](https://zod.dev/) 4                                                                                                                                                    |
| Document import  | [mammoth](https://github.com/mwilliamson/mammoth.js) + [turndown](https://github.com/mixmark-io/turndown) + [Readability](https://github.com/mozilla/readability)            |
| Audio metadata   | [music-metadata](https://github.com/Borewit/music-metadata) (music plugin)                                                                                                   |
| Weather          | [open-meteo](https://open-meteo.com/)                                                                                                                                        |
| Icons            | [Remix Icon](https://remixicon.com/) + Ant Design Icons                                                                                                                      |
| Logging          | [electron-log](https://github.com/megahertz/electron-log)                                                                                                                    |
| Packaging        | [electron-builder](https://www.electron.build/) 26                                                                                                                           |
| App updates      | [electron-updater](https://www.electron.build/auto-update) behind an `UpdateSource` abstraction (GitHub Releases now, Lattice feed later)                                     |
| Plugin hub       | Lattice platform: `/v1` REST over HTTP(S), device-bound token sessions, sha256-verified packages and sources                                                                 |
| Sandbox          | Self-built, no third-party dependency: Windows restricted token + capability SIDs, Linux Landlock or `bwrap`, macOS `sandbox-exec`                                           |

---

## Model protocols

| Protocol                      | Notes                                           |
| ----------------------------- | ----------------------------------------------- |
| OpenAI                        | Also the fallback for any OpenAI-compatible API |
| Anthropic                     | Claude models                                   |
| DeepSeek                      | Includes reasoning support                      |
| Google Gemini                 | Generative Language API                         |
| Google Vertex AI              | Google Cloud deployments                        |
| Mistral AI                    | Mistral models                                  |
| Ollama                        | Local models                                    |
| OpenRouter                    | Multi-model gateway                             |
| xAI                           | Grok models                                     |
| AWS Bedrock                   | Converse API                                    |
| Cloudflare Workers AI         | Edge-hosted models                              |
| Custom (OpenAI-compatible)    | Any `/v1/chat/completions`-shaped endpoint      |
| Custom (Anthropic-compatible) | Any Anthropic-shaped endpoint                   |

The model form also offers platform presets for common Chinese providers (Zhipu GLM, Alibaba
Cloud Bailian, Baidu Qianfan, Volcano Engine Ark, Tencent Hunyuan, SiliconFlow), which are
configured as OpenAI-compatible endpoints. A separate default embedding model is used for
knowledge base embeddings.

---

## Getting started

### Prerequisites

- [Node.js](https://nodejs.org/) **≥ 22.12** (Node 22 LTS recommended) — this is the
  `engines.node` requirement in `package.json`; Node 20 is not supported.
- [pnpm](https://pnpm.io/) **≥ 9** (`engines.pnpm`); CI and the release pipeline install pnpm 10.
  There is no `packageManager` pin in `package.json`, so pnpm 9 and 10 both work locally.

`.npmrc` points the Electron and electron-builder binary downloads at the npmmirror mirrors, which
helps on networks where the default hosts are slow. `postinstall` installs the Electron binary and
rebuilds native dependencies.

### Install and run

```bash
git clone https://github.com/Aitenry/RytenBench.git
cd RytenBench
pnpm install
pnpm dev
```

### Plugin hub server

The app runs without a Lattice account: the assistant, the Library and local plugin installs work
immediately. Signing in — from the sidebar's account block or the `/login` page — connects it to a
Lattice node for the hub catalog, publishing and cross-device sync.

The sign-in page's advanced **Server address** field points the app at a node; the default is
`http://127.0.0.1:8080`, a local development node. Point the field at your own deployment and sign
in with an account created there — until then the hub stays behind its sign-in prompt. The
`RB_LATTICE_URL` environment variable overrides the address for offline fixtures and internal
deployments and locks it: a value saved from the UI is still written to
`userData/lattice-settings.json` but no longer takes effect. The scheme follows the address, so use
an `https://` node outside local development.

### Scripts

| Command              | What it does                                                           |
| -------------------- | ---------------------------------------------------------------------- |
| `pnpm dev`           | Build the sandbox assets, then start the app with hot reload           |
| `pnpm dev:pristine`  | Same as `pnpm dev`, with the app running the pristine (local-only) edition |
| `pnpm build:sandbox` | Build the sandbox assets into `resources/sandbox/`                     |
| `pnpm build`         | Type-check and build the main, preload and renderer bundles            |
| `pnpm typecheck`     | `tsc --noEmit` for the node and web projects                           |
| `pnpm test`          | Run every offline regression test in `tests/` (`test:all` alias)       |
| `pnpm verify`        | Run the local quality gate: typecheck + ESLint errors + the offline suite |
| `pnpm audit`         | Static engineering audit (hotspots, duplication, hardcoding, IPC drift, cycles) into `.tmp/audit/` |
| `pnpm test:ai`       | Run the local AI runtime self-test (`scripts/ai-selftest.mjs`)         |
| `pnpm lint`          | ESLint over `src` (the same scope CI uses)                             |
| `pnpm format`        | Prettier over the repository                                           |
| `pnpm build:win`     | Sandbox assets + app bundles + Windows NSIS installer (connected edition) |
| `pnpm build:mac`     | Sandbox assets + app bundles + macOS DMG and ZIP, not notarized (connected edition) |
| `pnpm build:linux`   | Sandbox assets + app bundles + Linux AppImage and DEB (connected edition) |
| `pnpm build:unpack`  | Unpacked directory build, useful for quick smoke tests (connected edition) |
| `pnpm package:pristine` | Build the pristine edition and pack it into `dist/pristine/` (host platform; `<version>-pristine` artifact names + `pristine.yml`) |
| `pnpm package:connected` | Build the connected edition and pack it into `dist/connected/` (host platform; `<version>-connected` artifact names + `latest.yml`) |
| `pnpm verify:editions` | Build both editions and scan the bundles for Lattice/backup markers      |

The legacy `build:win` / `build:mac` / `build:linux` / `build:unpack` targets use the committed
`rytenbench.config.json` — the **connected** edition — and their artifacts carry no edition stamp or
update metadata; `package:*` and the release pipeline are the edition-aware paths. The
`package:*` wrappers also accept `--platform <windows|macos|linux>`, `--output <dir>` and `--dir`
(build only the unpacked app, no installer and no update metadata).

Unit tests are zero-dependency Node scripts (`node:assert`, no test framework) and run
offline. Each `tests/*.test.mts` is executed in its own process by
`scripts/run-all-tests.mjs`; a failing file fails the command. These directories are local
tooling and are not tracked by git (see `.gitignore`), so they do not exist in a fresh clone; run
`pnpm test:all` locally before releasing. The same applies to `scripts/`: a fresh public clone
cannot run `pnpm dev`, `build:connected`/`build:pristine` or `package:*` until the local scripts are
present. CI therefore runs typecheck + ESLint errors, and — through the **tracked**
`.github/scripts/edition-bundle-scan.mjs --build` — builds both editions and verifies that the
connected bundle carries every Lattice/backup marker while the pristine bundle carries none.

The change-review/diff feature has its own regression entry point:
`pnpm test:diff` runs the diff suites (stats, EOL, change-store integration against an in-memory
PGlite database with stubbed Electron broadcasts, tool-card projection, i18n/IPC contracts and the
renderer's pure diff helpers); `pnpm test:diff:full` adds typecheck, lint, build and the complete
offline suite.

Two live scripts talk to a running Lattice dev stack instead of a fake account (both create a
throwaway account per run, so they need the stack up and the dev seed account):

```bash
docker compose -f <lattice>/deploy/compose/dev.yaml up -d
node scripts/lattice-data-e2e.mjs               # raw /v1/data protocol; 26 checks
node --no-warnings scripts/client-sync-e2e.mts  # encrypted two-device sync + key escrow + 800 KiB compressed payload; 20 checks
```

Both accept a base URL as `argv[2]` and also honour `LATTICE_DEV_URL` (default
`http://127.0.0.1:8088`); the GUI driver is `tests/live/gui-live-test.mjs` (gitignored, CDP).

A faster local lint that skips `dist/` and `node_modules/`:

```bash
npx eslint --cache src electron.vite.config.ts
```

> Sandbox assets are generated artifacts: `resources/sandbox/` is not committed, and packaging
> scripts run `build:sandbox` first. Sandbox sources live in `native/`, and CI runs its
> `--selfcheck` against the packaged app, so a build only ships when the sandbox inside the
> installer really enforces the write boundary. Plugins are **not** bundled with the app: they are
> installed at runtime from the plugin hub or from a local package (see
> [`src/main/workshop/README.md`](src/main/workshop/README.md)).

## Releases

Every push to `main` publishes a real version — there is no alpha channel and nobody edits the
version by hand. `.github/scripts/resolve-version.mjs` derives it from the last stable tag and the
commit messages:

| Change since the last release | Next version              |
| ----------------------------- | ------------------------- |
| `fix(...)`, `chore(...)`, …   | patch — `0.1.0` → `0.1.1` |
| `feat(...)`                   | minor — `0.1.1` → `0.2.0` |
| `BREAKING CHANGE:` / `feat!:` | major — `0.2.x` → `1.0.0` |

`[release:major|minor|patch]` in a commit message overrides the inference, and the first release
takes the version already in `package.json`. Development happens on a branch named after the version
(`0.1.0`, `0.2.0`, …), so release tags carry a `v` prefix (`v0.1.0`, `v0.1.1`): when a branch and a
tag share a name, git resolves the bare name to the tag, so `git merge 0.2.0` would silently merge
nothing. A `package.json` version older than the last stable tag fails the run instead of releasing
the newer tag's next patch: remove the unwanted tag and release first.

The build stamps the resolved version in before packaging, so installer file names and
`app.getVersion()` report it. Each platform job then packs **both editions** of that version and a
release is published only when all six installer sets (two editions × three platforms) are present,
each edition's update metadata is stamped with its own `edition` + `contentSha256`, and the sandbox
inside both packaged apps has passed its self-check. After a successful publish the version is
committed back to `main` as `chore(release): <version> [skip ci]`, which never counts as a change;
rerunning a workflow for an already published commit is a no-op.

### App updates

The app checks GitHub Releases in the background (shortly after startup, then every six hours) and
shows an update entry in the sidebar brand row when the latest release is newer. Downloading is
explicit; when it finishes the app offers a restart. Packaging writes one manifest per edition —
`latest.yml` / `latest-mac.yml` / `latest-linux.yml` for the connected build and `pristine.yml` /
`pristine-mac.yml` / `pristine-linux.yml` for the local-only one — and the release workflow uploads
both sets next to their installers. electron-updater reads the manifest of the running edition,
verifies the installer checksum, and performs the platform-specific install on restart.

**Editions never cross-update.** Both editions share the app id, the install directory and the
release tag, so the update channel is what separates them: the app sets
`autoUpdater.channel` from `UPDATE_CHANNEL_BY_EDITION` (`src/main/update/sources.ts`), which selects
`latest*.yml` for a connected build and `pristine*.yml` for a pristine one. Each manifest also
carries an `edition` field, and `src/main/update/service.ts` refuses an update whose manifest is for
the other edition (or carries no edition at all). A pristine install therefore never turns into a
connected one through an update, and vice versa; switching editions means installing the other
installer on purpose — the data directory is shared, so user data survives the switch.

**Same-version content updates.** Some fixes are not worth a version bump. Each manifest also gets
a `contentSha256` (SHA-256 of the packaged `app.asar`, written by
`.github/scripts/package-edition.mjs` through `.github/scripts/stamp-update-content-hash.mjs`). The
app computes the same hash from its installed `app.asar`; when the version is equal but the hash
differs, it treats that as a content update (labelled `内容更新` / `Content update`) and offers the
normal download/restart flow. If the hash matches, nothing is shown. The release workflow exposes a
manual **Run workflow → republish** switch that rebuilds the current stable version and overwrites
that release's assets, so clients on the same version pick up the new content without a tag bump.

Update **sources** are abstracted in `src/main/update/sources.ts` (`UpdateSource`):
`GitHubUpdateSource` is the production source today; `LatticeUpdateSource` implements the same
contract for a generic update feed and can be selected for staging with
`RYTENBENCH_UPDATE_SOURCE=lattice` + `RYTENBENCH_LATTICE_UPDATE_URL`. A Lattice feed must serve the
same per-edition manifests (`latest*` / `pristine*`) with `edition` and `contentSha256`. Moving to
Lattice therefore does not touch the update state machine, IPC, or renderer UI.

---

## Project structure

```
RytenBench/
├── src/
│   ├── main/                         # Electron main process
│   │   ├── index.ts                  # Single instance, protocol, startup, windows, tray, host init
│   │   ├── lifecycle.ts  context.ts  safe-send.ts
│   │   ├── update/                   # App updater: source abstraction + GitHub/Lattice feed
│   │   ├── weather.ts                # Open-Meteo + IP geolocation, cached and pushed
│   │   ├── address/  crypto/  resource/  tray/  windows/
│   │   ├── database/                 # PGlite + Drizzle engine
│   │   │   ├── loading.ts  instance.ts  orm.ts
│   │   │   ├── schema/               # Core tables (+ harness/ and notes/ tables)
│   │   │   ├── mapper/               # Core row types (+ harness/ and notes/ queries)
│   │   │   ├── workspace-context.ts  # Active workspace for tools and IPC
│   │   │   └── workspace-migration.ts
│   │   ├── i18n/                     # Main-process copy (tool results, graph progress)
│   │   ├── ipc/                      # Core IPC + ipc/harness/** + ipc/notes/** + ipc/lattice.ts
│   │   ├── system/                   # System-feature wiring (Notes and the assistant)
│   │   │   ├── index.ts              # startSystemModules / stopSystemModules
│   │   │   ├── harness.ts            # AI assistant: channels, workshop/MCP/workspace wiring
│   │   │   └── notes.ts              # Library: channels + built-in AI tools
│   │   ├── ai/                       # In-house AI runtime: messages, tools, chat models, graph
│   │   ├── runtime/harness/          # Agent runtime: graph loop, mnemon, permissions, jobs
│   │   ├── services/harness/         # Stream handling, queues, caches, snapshot, purge
│   │   ├── services/notes/           # Library data cleanup
│   │   ├── tools/harness/  tools/notes/   # Tool registry and implementations
│   │   ├── sandbox/                  # OS-level sandbox backends (Windows / Linux)
│   │   ├── workshop/                 # Plugin workshop: build / verify / publish
│   │   ├── workspace/                # File history, workspace watcher, line diff
│   │   ├── graph/                    # Knowledge-graph extraction pipeline
│   │   ├── provider/                 # Multi-protocol chat model factory, cache, model tags
│   │   ├── plugins/                  # Plugin host: contexts, loader, installer, protocol
│   │   ├── lattice/                  # Lattice account + hub: client, session, hub, installs, sources
│   │   └── shared/  types/
│   ├── preload/                      # contextBridge: core APIs + system / plugin / lattice bridges
│   ├── renderer/
│   │   ├── resource/                 # index.html + window type declarations
│   │   └── src/
│   │       ├── api/                  # harness.ts / notes.ts channel wrappers (window.api.system)
│   │       ├── components/
│   │       │   ├── markdown/         # TipTap editor, Markdown view, Mermaid, math, MDX
│   │       │   ├── harness/          # Assistant UI: messages, panels, settings, workshop
│   │       │   ├── notes/            # Library UI: tree, editor, graph, todo, wiki
│   │       │   └── system/           # Shell: AppContent, shell/, settings/, PluginIcon, splash
│   │       ├── contexts/harness/     # HarnessProvider and workspace bridge
│   │       ├── events/               # doc-changed bus (assistant → library editor)
│   │       ├── hooks/harness/  utils/harness/
│   │       ├── i18n/                 # i18next setup + shell / harness / notes / lattice copy
│   │       ├── lattice/              # Renderer hub state: context, bridge, upload progress, avatar
│   │       ├── pages/                # Harness, Notes, More, Login, plugin repository, detail
│   │       ├── plugin-host/          # Renderer plugin host: slots, declarations, UI bridge
│   │       ├── providers/notes/      # Knowledge-graph build progress provider
│   │       ├── route/  types/  workshop/  # route table; workshop/ = renderer side of the plugin workshop
│   │       └── Root.tsx  App.tsx  main.tsx  window-title.ts
│   └── shared/                       # Cross-process DTOs (plugin/, harness/, notes/)
│       # Plugin host code lives in src/main/plugins/ (main process) + src/shared/plugin/ (contract)
├── native/                           # Self-built sandbox backends (no third-party dependency)
│   ├── build-sandbox.mjs             # Builds resources/sandbox, --selfcheck runs the packaged app
│   ├── win32-sandbox-runner/         # Windows restricted-token runner (JS + koffi)
│   └── landlock-launcher/            # Linux Landlock launcher (C, kernel ≥ 5.13)
├── resources/                        # Icons, tray assets, models-profile.json
│   └── sandbox/                      # Generated sandbox assets (not committed)
├── deliverables/                     # 3D model production: scenes, GLB exports, renders, reports
├── tests/                            # Regression suite, live drivers, tests/manual probes (local, git-ignored)
├── scripts/                          # Test runners, self-tests and local tooling (git-ignored)
├── drizzle/                          # Generated migrations and snapshots
├── build/                            # electron-builder resources (macOS entitlements)
├── .github/workflows/                # Release builds for Windows, macOS and Linux (on main)
├── drizzle.config.ts  electron-builder.yml  electron.vite.config.ts
└── package.json  tsconfig*.json  LICENSE
```

---

## Architecture

### Processes

- **Main process** (`src/main/`) — application lifecycle, windows, tray, weather, the PGlite /
  Drizzle database engine, the model provider factory, the plugin host, the Lattice plugin hub
  (account session, catalog, publishing, sync), the startup sequence (`windows/startup.ts`) and the
  system-feature wiring (`system/`). `system/` starts the notes workspace and the AI assistant as
  plain core modules: their channels are the ordinary `harness:*` / `notes:*` namespaces,
  registered with `registerIpcHandlers` and torn down with them on quit. Core IPC covers window,
  settings, dialog, provider and plugin management plus the `lattice:*` hub channels; only
  third-party plugins go through the reversible `MainPluginContext` contract.
- **Preload** (`src/preload/`) — a context-bridged API surface: core capabilities, a **system
  bridge** (`window.api.system.invoke` / `on`, prefix-checked to `harness:` / `notes:`) for the two
  system features, a dedicated **lattice bridge** (`window.api.lattice.*`, fixed channel names) for
  the hub, account and sync, and a generic **plugin bridge** (`window.api.plugin.invoke` / `on`)
  for third-party plugins, gated by an authoritative channel list pushed from the main process.
- **Renderer** (`src/renderer/`) — a React 19 single-page app with hash routing, mounted under
  `Root.tsx` (the startup splash wraps `App.tsx`, and a `LatticeProvider` above the plugin host
  shares account, sync and upload state with the shell and the hub pages). The shell renders the
  sidebar, the system pages (assistant, Library, Plugin repository, More), the sign-in page, the
  settings modal and the notifications, and macOS additionally renders the self-drawn title strip.
  Assistant, Library and More are lazy routes (`pages/Harness`, `pages/Notes`, `pages/More`); Plugin
  repository, plugin detail and sign-in load eagerly; third-party plugin routes arrive through
  plugin registrations.

### Plugin host

```mermaid
flowchart LR
    Pkg["userData/plugins/{id}/<br/>plugin.json + main.cjs + renderer.mjs"]
    Pkg --> Host["Main: host loader"]
    Pkg --> Proto["plugin:// protocol"]
    Host --> Ctx["MainPluginContext<br/>registerIpc / registerEvent / effect / contribute"]
    Proto --> Bridge["plugin://host/ui.js"]
    Bridge --> Slots["Renderer slots<br/>route / menu / settingsSection / appProvider / i18n / events"]
    Ctx --> Core1["core: database, providers, i18n, safe-send"]
    Bridge --> Core2["host UI: antd, react, markdown components, hooks"]
```

Plugin lifecycles are reversible: an install returns a dispose function, effects are rolled back in
LIFO order, and IPC channels, event channels, contributions, i18n resources and UI slots are all
removed on disable, so a disabled plugin stops executing any of its hooks.

### Plugin hub and sync

```mermaid
flowchart LR
    UI["Renderer · sign-in, hub, account area"] -->|window.api.lattice| IPC["Main · ipc/lattice.ts"]
    IPC --> Sess["lattice/session.ts<br/>tokens + identity"]
    IPC --> Hub["lattice/hub.ts<br/>catalog, publish, install"]
    IPC --> Inst["lattice/installs.ts<br/>install records only"]
    Sess --> Platform[("Lattice platform · /v1")]
    Hub -->|"package + source bytes"| Platform
    Inst -->|"GET / PUT /v1/hub/installs<br/>version · enabled · device"| Platform
    Hub --> Pkg["Plugin host installer<br/>userData/plugins/{id}/"]
    Hub --> Src["Source archive<br/>pluginsPath/{id}/ or userData/plugin-sources/"]
    Data["Data platform · plugins.state"] -->|"POST /v1/data/changes:push<br/>encrypted plugin data"| Platform
```

The renderer never speaks HTTP to the platform: the main process holds the session and exposes only
typed `lattice:*` calls, so tokens stay out of the renderer. Installs reuse the same package kernel
as a local install (`src/main/plugins/package-install.ts`), which keeps checksum, path-traversal and
manifest validation identical for both paths, and source archives go through the same safe unzip.
`session`, `hub` and `installs` are wired through `configure*` hooks from `lattice/index.ts` for the
callbacks that would otherwise create import cycles, which keeps the module graph acyclic.

Install sync pulls before it pushes: pull applies cloud enabled flags and can auto-install missing
plugins; push writes every locally installed plugin's record — **version, enabled state and device
id only, no data snapshot and no `data_rev`**. A `404` / `410` marks the record orphaned and leaves
local files untouched; there is no conflict path left on this surface, because plugin data
convergence moved into the data platform. Pushes are debounced five seconds after a plugin state
change and never run concurrently. Plugin **data** is written by the data platform's sync loop
(`plugins.state`, §[Editions and data platform](#editions-and-data-platform)) and never by this
module.

### Data flow

```mermaid
flowchart LR
    UI["Renderer · system pages & plugin views"] -->|ipcRenderer| Pre["Preload · contextBridge"]
    Pre -->|ipcMain| Handlers["system features & plugin main code"]
    Handlers --> DB[("PGlite · local database")]
    Handlers --> FS["Workspace directory · file tools"]
    Handlers --> Mem["Mnemon memory store"]
    Handlers --> LLM["Provider factory"]
    Handlers --> Lat["Lattice client · account, hub, sync"]
    Lat --> Platform[("Lattice platform · /v1")]
    LLM --> Remote["Model APIs"]
```

### Storage and isolation

- **Two environments, two data directories** — a packaged build keeps its state under
  `ryten-bench` in the per-user app-data directory (`%APPDATA%\ryten-bench` on Windows,
  `~/Library/Application Support/ryten-bench` on macOS, `~/.config/ryten-bench` on Linux),
  while development runs (`pnpm dev`, `pnpm start`, `electron .`) use the sibling
  `ryten-bench-dev`. The split is applied in `src/main/environment/` before anything resolves
  `userData`, so the settings, the PGlite cluster, plugin packages, account profiles, the
  provider keystore, session files and logs are separate by construction — a development run
  can never write into the installed app's data, and vice versa. Automation that passes
  `--user-data-dir=...` keeps that directory and is never redirected. The packaged path is the
  historical one, so upgrading an installed app keeps its data; a `ryten-bench` directory written
  by a development run from before this split now belongs to the packaged environment — copy it to
  `ryten-bench-dev` to bring that state back into development.
- **Default storage layout** — on first launch the app provisions `data/memory`, `data/plugins`
  and `data/skills` next to the installation (the directory containing the executable; the
  `.AppImage` location on Linux; in `pnpm dev` that resolves to the repository root, so
  development storage lands in `<repo>/data`). If that location is not writable (Program Files,
  `/opt`, a signed macOS `.app`) it falls back to `<userData>/data`; a packaged macOS build
  always uses the user data directory. The three settings are prefilled once and can be changed
  later; changing a path migrates the existing contents to the new location (same-name files
  keep the target copy and preserve the old one as `*.migrated-*`) before the new setting is saved.
- **Database** — a single PGlite cluster in `userData/RytenBenchDB`. The DDL single source of truth
  is the Drizzle schema (`src/main/database/schema/` for core tables plus each plugin's
  `main/db/schema*`); migrations are generated with `npx drizzle-kit generate` into `drizzle/` and
  applied on startup, tracked in `drizzle.__drizzle_migrations`.
- **Workspace-scoped data** — assistant topics, messages, usage records, sub-agent configuration,
  file-change records and memory stores. These live under `<memoryPath>/workspace-<workspaceId>/…`
  (the memory root is a setting), while the tool-result detail store and file-history snapshots are
  kept in `userData` so they never pollute the user's workspace directory.
- **Global data** — documents, knowledge bases (and their graphs), todos and the model provider
  list are shared by every workspace and unaffected by switching or deleting one.
- **Plugin hub** — `userData` holds `lattice-settings.json` (base URL, device fingerprint,
  auto-restore switch), `lattice-session.json` (refresh token, identity, issuing node),
  `lattice-sync.json` (last install-sync result, orphaned install-record markers and the local
  source cache — no `data_rev` cache or conflicts any more) and
  `lattice-sources.json` (source index). Downloaded source lives under the plugin workshop's
  storage path or `userData/plugin-sources/<id>/<version>/`, marked by a `source.json` and backed up
  into `plugin-source-backups/` before user-modified source is replaced, while plugin packages stay
  in `userData/plugins/<id>/`. Plugin **data** is no longer synced by the hub: the data platform
  syncs it as `plugins.state` (one row per plugin in the account database `plugin_state_sync`,
  inside the encrypted profile once a vault exists), and `userData/plugin-state/<id>.json` remains
  only the settings/data file of a plugin without a snapshot contribution (and a one-time migration
  source for the retired hub sync). The same data platform syncs all 13 registry datasets
  (documents, document links, images, wikis, todos, todo dependencies, assistant
  topics/messages/usage/schedules/schedule runs, portable settings and plugin state) in a connected
  build through the `data-platform:*` surface; workspace files are never synchronised. The vault
  (`userData/vault/vault.json` plus the keystore-wrapped `device-key.json`) and the encrypted backup
  store (`userData/backups/`) are **machine-level**: the
  account data-space switch swaps the database (including synced plugin state), `lattice-sync.json`
  and file history, not these two directories.
- **Uninstall scope** — a plugin's tables live in the shared database, so removing plugin code and
  removing its data are always two separate decisions.
- **Secrets** — API keys are stored encrypted with AES-256-GCM under a key derived from the machine
  profile (hostname + OS username + the app's `userData` path through PBKDF2-SHA512; only a SHA-256
  fingerprint of the derived key is persisted); the keystore is never exposed to the renderer. The
  Lattice refresh token is encrypted through `safeStorage` when the OS provides it; where it does
  not, persisting it in plaintext is development-only (a production build refuses), the access token
  is kept in memory only, and a session is discarded when the configured node changes.

---

## License

RytenBench is licensed under the [Apache License 2.0](./LICENSE). The license applies to every
version of the project — all releases published so far and all future ones — including the source,
the installers and the plugins distributed with them. Attribution notices for the project live in
[NOTICE](./NOTICE); license files kept in older commits and tags record superseded terms (MIT,
AGPL-3.0) and no longer govern any version of RytenBench.

© [Aitenry](https://github.com/Aitenry)
