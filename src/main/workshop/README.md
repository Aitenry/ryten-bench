# Plugin Workshop

> "Talk to the assistant and get the plugin built" — the assistant writes the code, and the workshop handles **build → automatic verification → install into the app**;
> the user only looks at the result on the settings page. Entry points: the **sidebar "Plugins" mode** and **Settings → Assistant → Plugin Workshop**.

## What it solves

The failure modes of external plugins (`userData/plugins/<id>/`) almost all fall into "it was written, but it won't install / it installs, but the UI never shows up":

- The main process references a `@host/main/**` key that isn't in the host runtime table → the whole plugin main module fails to load,
  and the symptom is "the menu is still there, but every call reports no handler";
- The renderer references a module that isn't in the host UI table, or leaves a host specifier in a chunk → white screen / resolution failure;
- The channel name doesn't fall under its own namespace → the host throws at load time;
- The first line of `install()` throws (reading a file / reading settings) → the plugin "is installed but completely mute";
- Tailwind class names are used without `plugin.css` → **the UI is deformed** (a real incident on 2026-09-26).

These errors are hard to find by "glancing at the code", and "install it and see" pushes the risk onto the user. The workshop automates this chain:
**check at build time what can be checked at build time, check with a real load smoke test what can't, and run whatever still can't be caught through the real UI once.**

## Two entry points

| Entry point                                        | For                        | What it does                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sidebar mode switch (Work / Plugins, capsule slider)** | Daily use                  | Work = workspace → session; Plugins = plugin list (name + status), click a row to open its workshop details; the inline "⋯ / ＋" is described below; the top-right ＋ first ensures the storage path is configured, then opens "New draft"                                                     |
| **Settings → Assistant → Plugin Workshop**          | Management and troubleshooting | Plugin storage path + plugin list + build/verify/install/disable/uninstall/export/delete + per-item verification report + read-only file tree preview                                                                                                                                        |

### Inline actions on a plugin row (aligned with workspace rows)

User requirement (2026-09-27): "Plugins don't have the same features as the workspaces in Work… rename the plugin". Hovering a workspace row shows
"⋯ (rename / delete)" + "＋ (new session)"; a plugin row now has the same set:

| Inline action                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **⋯ → Build / Verify / Install** | The same `useDraftActions` as the settings page (`renderer/components/workshop/useDraftActions.ts`): the busy state is tracked by id, failures show the main process's own wording, and success refetches the list automatically — the two entry points can never diverge                                                                                                                                                                                                                                                                                                              |
| **⋯ → Rename plugin**          | Only changes the **display name**: the draft's `workshop.json` `title` + the manifest's `plugin.json` `name` (the app's "Plugin Management" shows the latter). **The directory name and the id are untouched** — the id is simultaneously the directory name, `plugin.json.id` and the IPC namespace `plugin:<id>:*`, so changing it is the same as swapping in a different plugin. After the rename the build output is older than the source (`staleBuild`), and taking effect in the app requires a rebuild/install                                                                                                                       |
| **⋯ → Delete plugin**          | Only deletes `<plugin storage path>/<id>/` and its build output/reports (the confirmation dialog states "plugins already installed in the app are unaffected"); "Uninstall" still lives on the settings page, and the two actions are not mixed                                                                                                                                                                                                                                                                                                                                     |
| **＋**                         | Opens a new session for this plugin: ensure there is an active workspace (if not, prompt to configure one first) → new (blank) session + put the cursor in the input box (`harness-focus-input` → `HarnessInput`'s `focus('end')`). **Not a single character is written into the input box** (user requirement 2026-09-28 "What I need is for it not to show: 'for the plugin "personal-ledger" (id: personal-ledger)' — that thing"; earlier versions prefilled 'for the plugin "X" (id: y)', which has been removed): what to do is typed by the user. **Deliberately does not switch modes** (user requirement 2026-09-27 "Why does clicking new session inside plugins switch me over to Work"): the user is still picking a plugin, so the panel shouldn't jump away by itself; the switch stays on "Plugins" |

The top-right "New plugin draft" in the header uses **the same icon** as "New workspace" in Work mode (`RiFoldersLine`, user requirement
2026-09-27 "this button's icon has to be consistent with Work's icon"): the headers of the two modes are therefore fully isomorphic
(search + settings + new), and the regression directly compares whether the two buttons render the same SVG path segment.

### Plugin session memory is independent

User requirement (2026-09-28): "Memory inside plugins should be independent; right now it directly uses the memory context previously selected in Work,
which causes problems". The implementation is in `main/memory-scope.ts`:

- A session opened from the plugin row ＋ has the memory scope of **this plugin**: `<memoryPath>/plugin-<plugin id>/`
  (hot memory USER.md / MEMORY.md, archive, memory space and sub-agent memory all live inside), with zero overlap with Work memory;
- The scope lives on the **topic row** (`harness_topic.memory_scope = 'plugin:<id>'`, migration `0009` adds the column;
  empty = follow the workspace, old data needs no backfill) — reopening this session, or even restarting the app, still respects it,
  without relying on the renderer remembering it;
- The main process resolves it by topic (`resolveTurnMemoryScope` in `ipc/harness.ts`); HarnessService / the memory-organization
  sub-agent / the Mnemon singleton all take their directory by scope; the plugin id is sanitized (`/` and `..` are all replaced with `-`),
  and it must never be possible to escape `memoryPath` through the id;
- Work memory is still `<memoryPath>/workspace-<id>/`; the two lines don't affect each other, and uninstalling with data cleanup (`purge.ts`)
  deletes the `plugin-*` scope directories along with everything else.

### A plugin session's working directory = the plugin's own source directory

User requirement (2026-09-28): "When I'm chatting, a new session created in plugin mode still has the workspace that was selected in Work mode,
and the file explorer is the same, still the workspace from Work mode. Fix this bug".

Implementation (`main/workshop/workspace.ts`): pressing ＋ on a plugin row first fetches (creating it if necessary) this plugin's **plugin workspace**
— an ordinary workspace row whose path is `<plugin storage path>/<plugin id>/` — and then switches to it the same way as switching to an ordinary workspace.
**Why it has to be a real workspace row**: the AI working directory (Runtime's workspacePath), the file explorer root,
the file IPC boundary (`assertInsideWorkspace`), and file-change review all only recognize `harness.workspacePath`
+ `activeWorkspaceId`; making the active workspace actually point at the plugin directory leaves that entire chain untouched — not one line changes —
and the topic row records `workspace_id`, so reopening the session, or restarting the app, still returns to the plugin directory.

- **Not in the "Work" list** (user requirement from the same day: "plugin directories don't go into the 'Work' list, they belong only to that plugin"):
  the list is supplied by the main process (`workshop-state.pluginWorkspaces`), and the sidebar uses it to pair a plugin row with its own sessions
  and to filter these rows out of the work list; automatic switching after deleting a workspace also skips them.
  **The criterion is the row's own `workspace.kind = 'plugin'`** (since 0010): previously it was computed on the fly from "the path is a direct
  subdirectory of the plugin storage path", so if the plugin root configuration changed, or the user happened to pick a workspace under the plugin root,
  the same record would be claimed by both lists. Plugin workspaces in old databases are classified in place by the startup migration
  (`classifyLegacyPluginWorkspaces` in `migrateWorkspaceData`), and a plugin workspace whose **draft has been deleted** still counts (kind doesn't
  change just because the draft is gone); the same column is also used to filter "Chat" mode workspaces (`kind='chat'`) out of the work list;
- **Plugin rows can be expanded**: the collapse arrow in the 16px slot at the start of the row (**same slot, same x** as the workspace row's folder icon,
  which is why the title lands at 30px in both modes) expands to show this plugin's own sessions, rendered through **the same** `renderTopicList`
  as workspace rows; when a plugin session is selected the switch stays on "Plugins" (only a work session switches back to "Work").
  The arrow is **always present** and doesn't move between the two states — user requirement 2026-09-28 "the collapse showed duplicated… just keep it
  permanently at the start, consistent with Work mode": it used to sit between the title and the status text, and on hover "⋯ ＋" pushed out the status
  text and the arrow shifted left by 24px (measured x 156 → 132), the same control appearing in two positions across two states. Regression
  `tests/manual/probe-plugin-row-caret.mjs` (measures four states on a real machine + screenshots, 10/10: always present, at the start of the row, no drift,
  session rows disappear when collapsed, same column as the workspace row);
- **Old sessions relocate automatically**: fetching the plugin workspace gathers these sessions in (`reparentPluginTopics`) —
  plugin sessions opened before the plugin working directory shipped already had `plugin:<id>` on the topic, but `workspace_id` still pointed at the
  workspace in effect at the time (the user's existing plugin session is exactly this case); after relocation the next open lands in the plugin directory;
- Lifecycle: the workspace is **created on demand** (the first time a session is opened for this plugin), and the workspace name is kept in sync when the
  plugin is renamed; **deleting the draft does not touch this row or the sessions under it** — deleting source isn't deleting conversations (the same
  stance as uninstalling a plugin, "code removed / data retained"), and after a draft with the same name is recreated these sessions reappear under the plugin row.

The "New draft" modal (`renderer/components/workshop/NewDraftModal.tsx`) is **one single component shared by both entry points**:
the sidebar ＋ and the settings page's "New draft" button both open it directly, and the dialog has **only two things** — id and display name
(user requirement 2026-09-27 "Don't put a plugin directory picker in the new plugin flow"); after creation the sidebar stays put and refreshes the list,
while the settings page also expands its details. **The action of choosing the storage path is not in the modal, and there is no longer a button placed
in the empty state** — only two entry points (one feature, one entry point; user requirement 2026-09-27 "Don't use this description… keep it consistent
with the style shown when no workspace is configured"):

- Settings → Assistant → Plugin Workshop → the button on the "Plugin storage path" row (when a path exists it reads "Change folder");
- The sidebar's top-right ＋: when no path is configured it **first** shows the folder picker, and only after a folder is chosen does it show "New draft".

The "no path configured yet" empty states on both sides **look word-for-word identical to "no workspace configured yet"**: a single centered line of
12px gray text (`text-xs text-center py-8` + `colorTextTertiary`), with no explanatory paragraph and no button; the workshop page's
"New draft" is grayed out at that point. The copy is unified to "No plugin storage path selected yet" (`harness.sidebar.needPluginsPath`
has the same value as `workshopSettings.list.needRoot`), and the description on the settings page's row shares one sentence between the two states.

The mode switch follows the **content** (user requirement 2026-09-27 "When I come in, Plugins shouldn't be selected by default; it should look at
whether the currently selected content is Work's or the plugin's"): it expresses **which kind of content the panel is currently looking at** —
selecting a session / creating a session → Work; entering the workshop page (`WorkshopSettings` dispatches `harness-workshop-focus` on mount) or
opening a plugin from the sidebar (the same event) → Plugins; opening a session in "Chat" mode → Chat. The three values are `work | chat | plugin`,
and **the visual order is "Chat / Work / Plugins"** (the `SIDEBAR_MODES` array is the visual order, and the slider index is taken from it too —
user requirement 2026-09-29 "Put chat mode first").

It **persists together with the selected session on each side and is restored next time** (user requirement 2026-09-28 "Remember work mode and plugin
mode, and the selected session, so that next time you come in it's remembered"; this supersedes the 2026-09-27 "don't persist" — that requirement's
premise was that content couldn't be restored; now that content on each side is remembered together, the switch follows the restored content, and you
never get "the sidebar lists plugins while the content is a work session"):
the settings keys are `harness.activeMode` / `harness.workContent` / `harness.chatContent` / `harness.pluginContent`
(see `HarnessContentRef` in `src/main/types/settings.ts`). Three rules live in `HarnessSidebar`'s
`restoreLastContent`: **restore only after reading all three lists** (workspaces / drafts + plugin workspaces / chat workspaces,
otherwise registered content is misjudged as deleted), **write no settings before restoration completes** (the initial value of mode on mount is "Work",
and jumping the gun would overwrite the remembered "Plugins"), **fall back to the default landing spot when nothing matches** (a deleted session → that
side's blank session; no plugin ever remembered → the first item in the list).
⚠️ Historical value on disk: `activeMode = 'chat'` was the name of the "Work" slot **before** Chat mode shipped,
so on read it must be normalized to `'work'` (the criterion = whether `chatContent` exists, which old configs can't have), otherwise the first
launch after upgrading lands in "Chat" for no apparent reason. Regression `tests/manual/probe-session-restore.mjs` (three restart passes: select one on each of
the Work/Plugins sides → restart and return to the plugin one → switch to the work one and it's still there → delete it and restart → blank session as
the fallback, 19/19).

### Switching modes = also switching to that side's "current content"

User requirement (2026-09-28): "When switching to work mode or plugin mode, default to the content of the default selection under the current mode".
Before this, clicking the switch only changed the sidebar while the main area stayed on a session from the other side (the sidebar listed workspaces
while the content was a plugin session), and the switch fought with the content. Implementation (`HarnessSidebar`):

- Each of the three modes remembers "its current content" (`workContentRef` / `chatContentRef` / `pluginContentRef`:
  workspace + topic id, null while the topic isn't persisted yet, meaning the blank session there) + the user workspace Work mode was last in;
  these three memories **persist together** (`rememberWork` / `rememberChat` / `rememberPlugin` are the only write entry points),
  so "switch back" and "come back after a restart" use the same data and the same fallbacks;
  when switching back the topic row is **re-read by id** (the title may have changed), and if the session has been deleted it falls back to that side's blank session;
- Switching to "Work": return to the last work session; if there isn't one, return to the last user workspace visited (if there is none at all → the
  blank "no workspace configured yet" state, and plugin / chat directories are not used as workspaces);
- Switching to "Chat": return to the last chat session; if there isn't one, open a clean blank session (the directory is computed by the main process
  per system, see the "Chat mode" section below) — that is the default landing spot in this mode;
- Switching to "Plugins": return to the last plugin session; if this plugin has never had a session, run the "＋" path (fetch the plugin workspace +
  blank session + memory scope) — that is the default selection in plugin mode (the first item in the list if no plugin has been used yet);
- If the content is already on that side, do nothing (checked via `inWorkContent` / `inChatContent` / `inPluginContent`):
  don't switch workspaces again, and don't reopen a session for no reason;
- The blank session entered automatically by a mode switch **carries only the scope and doesn't grab the cursor** (`focus: false` on
  `harness-focus-input`): the user just wants to look at that side's content and shouldn't have the focus taken away (only ＋ focuses).

Session rows carry a stable `data-topic-selected` hook, which the test rig asserts against: "after switching, the selected one really is the previous one".

### Memory follows the **current session** (resident in every mode)

User requirement (2026-09-28): "Plugin memory isn't shown in the sidebar the way Work memory is". The "Memory" block at the bottom of the sidebar
therefore no longer hides by mode, and no longer always reads the workspace — it reads the memory of **the current session**:

- A plugin session (`memory_scope = 'plugin:<id>'` on the topic row) → this plugin's own memory
  (`<memoryPath>/plugin-<id>/`); in the short window after ＋ on a plugin row and before the topic is persisted,
  it goes by the pending plugin id (`harness-focus-input`);
- A session in "Chat" mode (`memory_scope = 'chat'` on the topic row) → `<memoryPath>/chat/`,
  **that mode's own copy** (it has no workspace, and using "the current workspace" as its owner would only cross-contaminate);
- A work session / blank session → the current workspace's set;
- The title **only says "Memory"**, with no scope name appended (same-day user requirement "No need for this (Memory · personal ledger) content":
  this block is already on the session side, and which set is read is decided by the current session). **The Settings → Memory page** is the opposite:
  it marks which plugin (`Plugin "Pomodoro"`) or which mode (`Chat`) it manages — that page sits outside the session context,
  and without a label you wouldn't know whose memory you're editing.

In the renderer the scope lives in a **module-level store** (`renderer/memory-scope.ts`, subscription-based): the sidebar memory block and the
Settings → Memory page must show the same thing, and the settings page is rendered by the host settings modal and is **not under the plugin Provider**
(it can't get props), so this singleton is the only way to align them. Both readers call the memory channel with it; the memory channel (`ipc/mnemon.ts`)
takes a scope argument at the end, and omitting it = the current workspace (existing callers keep their behavior), while the plugin id is still sanitized
in the main process. "Branch session" carries the current scope into the new topic — a branch forked from a plugin session must not fall back to work memory.
The scope when switching sessions is decided by **the topic row** (reopening a session after an app restart respects it too; it doesn't rely on the renderer remembering it).

### "Chat" mode: no workspace, but a writable directory

User requirement (2026-09-29): "Add a chat mode switch; this chat has no workspace concept, you can just chat,
it only has a chat list, initialize a directory for file operations for it according to the different systems,
**to avoid the situation where file contents can't be operated on**".

That last half-sentence is the technical core of this mode: the model's file tools (read/write/edit/execute), the file explorer root,
the file IPC boundary (`assertInsideWorkspace`), and file-change review all only recognize `harness.workspacePath`
+ `activeWorkspaceId` — **no workspace, no such capabilities** (not even a virtual `/` exists in the mount table,
so the moment the model calls a file tool it's out of bounds). This mode therefore ships its own directory and makes it a real workspace row:

```
<userData>/chat/            Chat mode's root workspace (workspace row kind='chat')
  └── <topic id>/           one subdirectory per session = that session's working directory
```

- **Resolved per system**: `app.getPath('userData')` is, on Win / macOS / Linux respectively, the app directory under
  `%APPDATA%` / `Application Support` / `~/.config` (release `ryten-bench`, dev `ryten-bench-dev`, see `src/main/environment/`), and there is only one
  implementation (`chatWorkspaceRoot()` in `main/chat/workspace.ts`) — neither the renderer nor the test rigs assemble paths themselves;
- **Why not under "Documents"**: the app deliberately doesn't auto-create user-visible directories (the historical
  "RytenBench Workspace" under Documents has already been rolled back by `workspace-migration`), and the chat directory is runtime data;
  if users want to see files they open them from the file explorer on the right, or click "Open directory";
- **One directory per session**: when switching sessions, the files the model sees, the file explorer root and the boundary of change review are all
  **this session's**; sharing one directory would let two sessions step on each other's files. The topic id is the directory name (an auto-incrementing
  integer, naturally free of separators);
- **The chat root directory doesn't go into the file explorer**: a blank session (no topic yet) has `chat/` as its active directory, and its direct
  subdirectories are all **other sessions**, named after topic ids — listing them faithfully would mean showing internal ids as files (a screenshot
  from a user on 2026-11-30: a folder named `1` appeared in the file editor), and would also let one session browse into another's directory.
  `workspace-list-dir` filters out the "purely numeric directory" shape only when what's being listed is exactly the `chat/` root
  (`main/services/harness/chat/listing.ts`; ordinary files in the root and the contents of session directories are untouched),
  so a blank session's file explorer is empty; the renderer doesn't assemble this path itself;
- **Two moments when the directory follows the session**: ① opening a session / restoring after restart → `chat-activate-topic`;
  ② **as soon as the topic is created** (first message, branch session) → `harness-topic-create` calls into
  `main/chat/activation.ts` to switch over. ② can't rely on the renderer alone: that path is also responsible for the first turn's model file tools,
  and staying in the root directory would make files written in that turn "disappear" after switching sessions (measured on 2026-10-11: the files
  really did land in `chat/`, while switching back showed `chat/<id>/`); branch sessions get independent directories too, otherwise two sessions share one root;
- **Two rules**: switching to this mode goes only through "write settings + broadcast `workspace-changed`" (the same mechanism as a plugin session
  switching to the plugin directory, see `main/ipc/chat.ts` / `main/chat/activation.ts`); deleting a topic also deletes that
  session's directory (`removeChatTopicDir`, two gates: the target must be a **direct** subdirectory of the chat root, and the name must be
  purely numeric; failure doesn't affect deleting the topic). **Deleting the session you're currently viewing** also requires resetting three things:
  the active directory goes back to the chat root (otherwise the model writes files into a deleted directory), `chatContent` points at that mode's
  blank session (otherwise the next startup restores by the deleted topic), and the sidebar memory scope goes back to `chat` (`onNewHarness` clears it to the workspace);
- **The scope has a main-process fallback**: the renderer's "scope for the next new topic" is a pending value and may be
  empty when a session is deleted or a topic is created elsewhere; `harness-topic-create` therefore falls back by the **workspace row's `kind`** (`chat` → `chat`,
  `plugin` → `plugin:<directory name>`, `user` → workspace), see `resolveTopicMemoryScope` in `main/topic-scope.ts`.
  Trusting the renderer alone would let the next topic of a chat / plugin session quietly fall back to workspace memory;
- **Not in the "Work" list**: by the row's `kind='chat'` (the same classification as plugin workspaces, see above);
- List/empty state and this mode's UI: the three-position switch (`work | chat | plugin`), **a single flat session list**
  (no workspace layer), the top right is "Settings + New session" (this mode has no "New workspace" action),
  and the empty state is word-for-word the same as the session list under a workspace ("No sessions yet").

Regressions: `tests/manual/verify-chat-mode.mjs` (43 offline cases: real migration + real mapper + real chat module,
directory/classification/memory scope/topic-creation scope fallback/delete gates), `tests/manual/probe-chat-mode.mjs` (32 real-machine cases:
three-position switch, active directory = `<userData>/chat/` after switching, new session landing in `<userData>/chat/<topic id>/`,
**creating a topic switches the directory automatically**, really writing a file in that directory and reading it back, switching back to Work not losing
the original workspace, the narrowest sidebar (200px) header not overflowing), `tests/manual/probe-chat-restore.mjs` (31 real-machine cases, three restart passes:
restoring the session and directory, the inline "⋯" deleting the session being viewed after which the directory/record/memory reset, re-creating a topic
after deletion still falling back by `kind`, the blank chat session still resting on "Chat" after a restart).

## Plugin storage path (user-configured, **no default value**)

User requirement (2026-09-27): "Don't have a default directory, the storage path for all plugins needs to be configured" "Don't show this directory on the settings page".

- A new `HarnessSettings.pluginsPath` in settings; **when it isn't configured** the workshop can't list plugins and can't create one
  (one line of gray text in the empty state, entry points above), and the assistant-side `plugin_draft create` returns a readable refusal directly;
- Each plugin occupies one subdirectory: **`<plugin storage path>/<plugin id>/`**, and the root directory itself is **never deleted**
  (deleting a plugin only deletes its own subdirectory; other files inside are untouched);
- Changing the path doesn't move old plugins for the user (the source stays where it is in the old path, and the workshop only lists what's under the current path);
- **The first time a path is configured, the legacy directory is moved over**: early versions put the source in `<userData>/plugin-workshop/drafts/<id>`,
  and configuring a path migrates it automatically at that moment (a subdirectory with the same name is skipped, never overwritten);
- The workshop's own things (build output / verification reports / exported zips / that legacy directory) still live in
  `<userData>/plugin-workshop/` and **deliberately don't appear on the settings page**.

## Directory conventions

```
<plugin storage path>/<plugin id>/   Plugin source (the folder the user chose; can go into git, can be opened in an editor)
  plugin.json / WORKSHOP.md / main/** / renderer/** / plugin.css / workshop.smoke.mjs

<userData>/plugin-workshop/      Workshop internals (not shown in the UI)
  dist/<id>/                     Build output (= installable plugin package, isomorphic to the package published in the plugin hub)
  reports/<id>.json              Most recent verification report
  exports/<id>-<v>.zip           Exported distributable archive
  drafts/<id>/                   Legacy source directory (used for migration only on first configuration)
```

Files in a draft:

| File                            | Purpose                                                      |
| ------------------------------- | ------------------------------------------------------------ |
| `plugin.json`                   | Manifest (entry is written by the build; the assistant doesn't hand-write it) |
| `WORKSHOP.md`                   | Contract sheet (injects the **runtime** host module allowlist at generation time; section 5 states that `install` will be re-run and upgrades take effect hot, section 9 states that publishing swaps in new code) |
| `main/index.ts`                 | Main process entry (may be omitted; the build output still gets an empty main.cjs) |
| `renderer/plugin.tsx`           | Renderer entry (required)                                    |
| `renderer/*.tsx`                | Pages/components (those referenced by `load()` are split into lazy-loaded chunks) |
| `plugin.css`                    | Optional: hand-written styles (copied into the package as-is when `workshop.json`'s `css='file'`) |
| `workshop.smoke.mjs`            | Optional: channel-level smoke cases                          |
| `plugin.json` / `workshop.json` | Manifest and workshop metadata (template/timestamps/css mode) |

The **template bodies that generate these files are not in `templates.ts`**:

```
src/main/workshop/template-files/   Follows the real draft layout, keeps original extensions (not rewritten as ts strings)
  _shared/WORKSHOP.md               Contract sheet (shared by all five templates; the "template / registered" two lines + host module allowlist vary by template/runtime)
  _shared/main/context.ts           Minimal type declarations for the two host contexts
  _shared/renderer/context.ts
  full/ page/ panel/ tool/ minimal/ Each template's own files (the paths are the paths in the draft)
```

- `template-files.ts` uses `import.meta.glob('./template-files/**/*', { query: '?raw', eager: true })` to
  **match everything by path**, and inlines the text into the main process build at build time (the packaged app doesn't depend on `src` on disk);
  `_shared` first, template directories second (same-named files are overridden by the template);
- There is only one kind of placeholder in the bodies: `${vars.<name>}` (id / title / titleJson / pascal / sqlName / toolName /
  navIcon / templateLabel / mainKeys …), with values supplied by `renderTemplate()` in `templates.ts`;
  `${...}` in generated code and `{{...}}` in i18n are kept as-is; a missing value throws immediately and never produces a half-finished draft;
- These files **contain placeholders and aren't parseable source**, and are excluded in `tsconfig.node.json` (typecheck),
  `eslint.config.mjs` (lint) and `.prettierignore`;
- `plugin.json` is still **data**, generated by `manifestFile()` in `templates.ts` (each template's
  inject / routes / navEntry differ).

## Workflow (assistant side)

```
plugin_draft    create/list/tree/read/write/remove (plugin and files)
plugin_build    build + static health check (host specifiers, third-party dependencies, syntax, chunk absolutization, style coverage)
plugin_verify   build + full verification battery (including real load smoke test, renderer probe, style scoping and host safety)
plugin_publish  install / disable / uninstall / export (install into the app and enable)
plugin_release  id + version + changelog → publish to the plugin hub (install package + source package, login required)
```

These four workshop tools are deliberately split along **the four steps of the workflow** rather than cramming a dozen actions into one tool: each step's
failure must produce an actionable diagnosis **specific to that step** (a build failure gives esbuild's `file:line:column`, a verification failure gives
per-item PASS/FAIL with suggestions).
**Every source change must be followed by `plugin_verify` again**: the publish gate checks the source fingerprint, and a rebuild alone doesn't count
(details in "Publishing and rollback"). The last step left to the user, publishing externally, is `plugin_release` (implementation in
`main/tools/harness/lattice.ts`): it doesn't install locally, it only uploads; local installation is still `plugin_publish install`.

Precondition: **switch to plugin mode**. These five are mode tools, they don't go into the "Settings → Agents → Default tools" selectable list
and don't need to be checked — every turn in plugin mode (a session whose memory scope is `plugin:<id>`) mounts them automatically
(user requirement 2026-09-29 "Don't make me select tools in there for these tools to be registered; when the user switches to plugin mode, register them
automatically"; the names and implementation are in `PLUGIN_MODE_TOOL_NAMES` in `shared/mcp.ts`). `plugin_release` additionally has a
**login gate** (`LATTICE_MODE_TOOL_NAMES`): when the plugin hub isn't logged in, not even its name is appended — otherwise the model would call a tool
that is bound to return 401 and mistake "not logged in" for "publish failed".
The workshop **doesn't offer** bypass entry points like "one-click enable" — every tool in the app goes through the same path (a user explicitly
didn't want that block in the settings page on 2026-09-27).

### Draft templates: the default is "everything"

`full` is **the default template** (user requirement "No need to choose these contents, the default is that all contents are needed"), and it's
**laid out to match the layering of the real plugins in the plugin hub (music-player / task-planner)** — on 2026-09-28 a user compared the generated
draft with those two and pointed out that it was "missing a lot of content", so tables, locale entries, channel wrappers, tool texts and component
splits were filled in:

| Aspect     | What corresponds to it in full                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------- |
| Page       | `renderer/Page.tsx` + route + sidebar menu (list + create/edit modal + delete confirmation)     |
| Settings page | `renderer/Settings.tsx` + the `settingsSection` mount point (card grouping + instant persistence on change, same as real plugins) |
| UI foundation | `renderer/components/ui.tsx`: primitives such as `PageShell` / `pageTabsProps` / `formModalProps` / `usePluginPalette` / `SettingsCard` / `SettingRow` |
| Component split | `renderer/components/ItemForm.tsx` (the form is its own component; don't stuff it into the page) |
| Channel wrapper | `renderer/api.ts` (components don't write channel names directly) + `shared/types.ts` (cross-process DTOs) |
| AI tools   | `main/tools.ts` (`HARNESS_TOOL_CONTRIBUTION`, reading this plugin's own mapper)                  |
| Tool texts | `main/tool-texts.ts` (Chinese/English, following the UI language)                              |
| Own tables | `main/db/ddl.ts` (idempotent table creation + `schemaReady`) + `db/schema.ts` + `db/mapper.ts` (goes through `withOrm`) |
| Channels   | `main/ipc.ts`: six — `items-list/create/update/delete` + `settings-get/set`                     |
| Event push | `registerEvent` + the host's `safe-send` (`items-changed`: flip a switch on the settings page and the page follows live) |
| Locale entries | `locales/{index,zh-CN,en-US}.ts` (English aligned key-for-key with Chinese, constrained by `typeof zhCN`) |
| Data and cleanup | Records go into tables, settings into `userData/plugin-state/<id>.json`; `main/purge.ts` hooks `PLUGIN_PURGE` |
| Smoke cases | `workshop.smoke.mjs`, three of them: create one → list it → settings persist (the verification battery really calls them) |

**Why the UI foundation must be shipped with the template** (2026-09-29): early versions of the template had pages write their own root node and modal
styles, so every new plugin stepped on the same pitfalls again — a root node with `overflow-auto` (a page-level scrollbar), modals with no height cap
(buttons unreachable in a short window), `dark:` variants painting light colors in a dark theme, table cells overlapping into the next column.
`ui.tsx` turns these **correct forms** into importable primitives (with the "why" written in the comments), and `layout.scan` turns them into
verification items; section 6 of `WORKSHOP.md` is the prose version of the same rules for the model to read.

**The create entry point in the UI only asks for id and display name**, with no template dropdown; the assistant-side `plugin_draft create` can still
pass `template` (`page` / `panel` / `tool` / `minimal`) for a narrow skeleton, but the default is likewise `full` —
deleting from a complete skeleton is more reliable than assembling from scratch.

### Generated drafts are host-safe by default (2026-10-15)

The user requirement "plugins must not affect how the system runs" lands on the workshop side as four concrete things (all with regressions):

| Aspect | Implementation |
|--------|----------------|
| **Rebuilding doesn't destroy source** | `overwrite=true` first backs up the whole thing to `<userData>/plugin-workshop/backups/<id>-<timestamp>/` (keeping only the 3 most recent), then writes a staging directory, and only on success does a `rename` into place; a failure midway puts the old directory back (`scaffold.ts`) |
| **The contract sheet states the red lines** | Section 8 of every template's `WORKSHOP.md`, "don't affect how the host runs": no `process.exit`/`abort`, no direct `ipcMain`, global styles are discarded, background tasks must go in `ctx.effect` and be stoppable, write only your own tables and `plugin-state/` |
| **Verification doesn't pollute data** | The template's `workshop.smoke.mjs` reads the original value first, then writes, and finally restores with `cleanup` + `$result:<channel>#<field>`: verification no longer leaves `smoke-item` in the user's database, nor flips the user's settings to `false` |
| **Appearance** | The settings page template matches real plugins (`global-time-zones` / `personal-ledger`): `SettingsCard` grouping + one field per row + the description under the label (11px gray), switches/inputs **persist immediately on change** (no "Save" button anymore), and every setting is really read somewhere on the page (`hideDone` filters the list, `note` feeds the overview panel); no more explanatory paragraphs like "this page is registered by the plugin itself…"; menu icons are picked by hashing the id (no longer every draft getting the notes icon) |

Host-side isolation (per-mount-point error boundaries, route/menu/settings page placeholder conflicts, `plugin.css` global rule filtering,
main process `process.exit` interception, `safety.scan`) is in `src/main/plugins/plugin-guard.ts` and the source of each
mount point; the regression is `node --experimental-strip-types tests/manual/verify-plugin-isolation.mjs`.

## Verification battery (`verify.ts`)

| id               | Check                                                            | Fatal | Notes                                                                       |
| ---------------- | ---------------------------------------------------------------- | ----- | --------------------------------------------------------------------------- |
| `pkg.manifest`   | Manifest fields complete, id matches the directory                | ✅    | Semantic errors get a hint at the level of "which field to change"          |
| `pkg.build`      | Build output (esbuild diagnostics)                                | ✅    | Third-party dependency errors list the host's available vendors directly    |
| `pkg.entries`    | `plugin.json` / `main.cjs` / `renderer.mjs` exist and are non-empty | ✅    |                                                                             |
| `pkg.identity`   | Not a reserved id / a namespace someone else occupies             | ✅    | Namespace collisions are judged as the same origin via `plugin.<ns>` and `<ns>` |
| `pkg.host-main`  | Every `@host/**` referenced by the main process is in the runtime table, bare dependencies resolve | ✅    | Same criterion as `tests/manual/audit-plugin-host-contract.mjs`                     |
| `pkg.host-ui`    | Every host key referenced by the renderer is in the host UI table, and no bare specifiers remain in the build output | ✅    |                                                                             |
| `pkg.chunks`     | No relative specifiers in the build output (blob import can't resolve them) | ✅    |                                                                             |
| `main.smoke`     | **Really `require`s `main.cjs` and drives it once with the real `install(ctx)` contract** | ✅    | Recording context: doesn't touch ipcMain; afterwards LIFO rollback + dispose idempotence + clearing the require cache |
| `renderer.probe` | In the real renderer process: fetch → blob import → `install` → mount once | ❌    | SKIP when the plugin isn't installed (automatically re-verified after publishing) |
| `style.coverage` | Every class name used in `className` has a rule in `plugin.css`   | ❌    | Only checks `className` positions (loose literals only feed Tailwind, to avoid false positives) |
| `style.safety`   | No global rules in `plugin.css` that leak into the host           | ❌    | `html`/`body`/`#root`/`*`/host shell class names are discarded at runtime; `:root` may only hold variables |
| `safety.scan`    | Calls that break how the host runs (`process.exit` / `abort` / direct `ipcMain`) | ✅    | Any hit blocks publishing; there's also a process guard at runtime as a fallback |
| `layout.scan`    | Layout and theme anti-patterns (source level, see below)          | ❌    | `warn`: doesn't block publishing, but each item names "file:line + how to fix" |
| `risk.scan`      | Dangerous API list (child_process / eval / shell…)                | ❌    | Plugins have full privileges in the main process; tell the user before publishing |

All fatal items passing = **it will work once installed**; a non-fatal item failing = it runs but isn't right.

### `layout.scan`: why these categories are checked separately (`layout.ts`)

The "it compiles but the UI is broken" class of problems can't be caught by the host contract table or the type checker, but **all of them can be decided
at the source level**, and each one corresponds to a real incident (user reports + real-machine evidence; the criteria and fixes are written verbatim in
the comments in `layout.ts`):

| Hit                                     | Symptom                                              | Correct form                                             |
| --------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| A full-height container with `overflow-auto` | "Page-level scrollbar", the title/tabs are scrolled out of the window | Root node `overflow-hidden`; scroll only the inner content block |
| `display` written in Tabs' `styles.content` | Every visited tab is painted at once, stacked ("all the content crammed together") | `content` only gets `position/inset/minHeight/overflow`   |
| `flex: 1` written in Tabs' `styles.content` | Tabs split the height, the current page only gets 1/N | `position:absolute; inset:0` to fill the body            |
| `dark:` appearing in `className`        | Still paints light colors in a dark theme (`dark:` follows the **system** color scheme) | Two semantic colors: antd tokens + the host's `useTheme().effectiveTheme` |
| `<Modal>` with no height cap            | In a short window the scroll container becomes `.ant-modal-wrap`, and the buttons scroll out of the viewport | `formModalProps` / `createModalProps`                    |

Two deliberate design choices: **only the renderer source is scanned, and comments are stripped first** (templates and real plugins alike like to put
counter-examples in comments, and not stripping them would flag the very documentation that teaches you not to do it); **the criteria only include
"definitely a pitfall", not "looks suspicious"** (anything uncertain isn't reported, otherwise false positives would destroy the check's credibility —
`body: { display: 'flex' }` is **required** for full height, and it's judged block by block by brace matching, so it doesn't get counted as `content`).

All fatal items passing = **it will work once installed**; a non-fatal item failing = it runs but isn't right.

### Why the renderer probe deserves its own link in the chain

The main process smoke test only proves "the main module can load". The most real failure of an external plugin is **the renderer module blowing up on
import inside the host environment** (the host UI table doesn't have that key, the bridge's named exports don't line up, a registered component throws
as soon as it renders). The probe runs once inside real React / real antd / the real `__RB_HOST_UI__` table, and:

- The context is **recording-only** (registrations go into arrays and don't modify the user's UI);
- After `install`, all effects are rolled back in reverse order, which doubles as a check that "the plugin can be disabled";
- Every `labelKey` the plugin declares is checked one by one with the real i18n `exists()` — **getting the locale entry namespace wrong** (treating
  a language as a namespace) is the most common and hardest-to-self-diagnose error in external plugins, and the only symptom in the UI is that the
  entry shows `x.nav.title`.

## Publishing and rollback

- Publishing goes through **the host's existing install chain** (`installPackageDir` → `setEnabledOverride` → `loadExternalMain`
  → `broadcastPluginStateChanged`), the same set of functions as "Install from local" / "Install from plugin hub" on the settings page;
  the workshop doesn't build a second one, otherwise upgrade cleanup, uninstall accounting and renderer reload would eventually diverge.
- **Re-verify immediately after installing**: after installation the renderer probe runs automatically; on failure it **automatically uninstalls and
  rolls back** and reports why — no plugin that "white-screens the moment you click it" is left on the user's machine. When it passes (or SKIPs because
  the UI isn't open), the conclusion is **written back into the most recent verification report** (`renderer.probe`), so the panel shows "this really was
  verified after installing" instead of the pre-install "plugin not installed yet".
- **Enable failures aren't left for the user to discover**: a fresh install whose enable fails → rollback uninstall; an upgrade whose enable fails →
  keep the newly installed directory but converge to "Installed · Disabled" with an explicit prompt to retry from the panel (the build output has already
  been overwritten, and uninstalling the old version would just leave the user with one fewer plugin).
  `plugin_publish enable` lets the assistant re-enable an already installed plugin directly (after enabling, the renderer probe runs again,
  and failure disables it automatically), without making the user go flip the switch.
- `plugin_publish install`'s publish gate checks three pieces of evidence by **content fingerprint** (after the 2026-11-23 incident):
  the verification report's `ok`, the report's `sourceHash`, and the build output's `sourceHash` must all equal **the current source fingerprint**.
  "Never verified / source changed after verifying (even if rebuilt) / source changed after building" is always rejected,
  and the refusal states the next step directly (usually `plugin_verify`) instead of repeating the same call.
  **mtime can't be used to judge freshness**: after a build finishes the workshop still writes back `workshop.json` (`builtAt`), which is always newer
  than the build output — so the old criterion judged "build output is older than source" after every build, and `plugin_publish install` refused to
  install forever.
- Uninstalling is two separate things (consistent with the rest of the app): **uninstalling the plugin code** (`plugin_publish uninstall`) and
  **deleting the draft** (`plugin_draft remove`) don't affect each other; whether data is deleted along with it is decided by the checkbox in the host's
  uninstall confirmation, and the workshop's templates all ship a `PLUGIN_PURGE` contribution that states what gets deleted.

## Implementation notes (pitfalls hit before; read before changing)

1. **Host dependencies are injected**: `main/workshop/host.ts` defines `WorkshopHost`, and `main/workshop/wiring.ts`
   is the **only** place that imports electron / core; every other module depends only on Node built-in modules — which is why the offline test rig
   (`tests/manual/verify-plugin-publish-flow.mjs`) can run the whole "build → verify → publish" chain for real with a temporary directory + a fake host + a fake
   esbuild (this sandbox forbids spawning, so real esbuild can't start).
2. **The renderer's host specifiers must be rewritten at build time to `plugin://host/ui.js?m=<key>`**:
   lazy-loaded chunks are fetched by the browser itself as `plugin://<id>/chunk-x.mjs`, and that path has **no** opportunity
   for a runtime rewrite (the host's `external-loader.ts` only rewrites the entry). Measured on a real machine on 2026-09-27: a chunk still contained `from "react"`
   → `Failed to resolve module specifier "react"`.
3. **These three categories of keys in the host runtime table must be lazily loaded** (`lazyHostModule` in `runtime.ts`):
   `plugins/host.ts` imports `runtime.ts` (`installHostRuntime`), while the workshop's
   `plugins/{host,lifecycle,package-install,scanner,store}` and `ipc/plugins` import `host.ts` back (directly or indirectly) — a static import would
   form a cycle, and whichever side evaluates first gets a half-built namespace where "the function isn't attached yet", showing up as
   `isBundledPluginId is not a function`. The lazy proxy's descriptors must report `configurable: true`,
   otherwise esbuild's `__toESM` hits a Proxy invariant.
4. **Publishing must broadcast `plugin-state-changed`** (`wiring.notify`): the renderer relies on it to refetch the list,
   fetch the new plugin's `renderer.mjs` from `plugin://` and register menus/routes. Without this one call, the plugin is installed and the
   channels work, but it never appears in the sidebar — very easy to misdiagnose as "not installed".
5. **The locale entry API is `addResources(namespace, { language: entry tree })`** (see `plugin-host/host.ts`):
   writing `addResources('zh-CN', …)` treats the language as the namespace, and the UI shows raw key names. Both the templates and WORKSHOP.md
   generate the correct form, and the probe names it too.
6. **Styles are generated with Tailwind's JS API** (`css.ts`): we supply the candidates ourselves (`compile().build(candidates)`),
   which doesn't trigger Tailwind's file scanning at all — `@tailwindcss/oxide` (a native module) may not be available in the packaged app.
   When Tailwind can't be installed it degrades to "no styles", and `style.coverage` names that honestly.
7. **Building requires esbuild**: resolved by probing from the app root / `app.asar.unpacked` one by one (`createNodeLoader`).
   For a packaged app to support workshop builds, esbuild must be in `dependencies` and added to `asarUnpack`
   (when it's unavailable you get a readable error, not a crash).

## Regression

> `tests/manual/verify-plugin-workshop.mjs` (280 cases) is the test rig from before harness was flattened into `src/main`:
> it imports the old directory tree, is no longer runnable after the flattening, and is kept in place only as a historical reference. The current workshop
> regressions are the two offline test rigs below + the real-machine probes.

| Test rig                                                          | Coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `node --experimental-strip-types tests/manual/verify-plugin-publish-flow.mjs` | Offline 43 cases (fake host + fake esbuild): **no more false "stale" verdict after a build** (in the old implementation it was bound to be true after writing back `workshop.json`), the source fingerprint criterion, metadata-only changes not expiring / source changes expiring, **the publish gate** (never verified / didn't pass / source changed after verifying / rebuilt without re-verifying / old report missing the fingerprint — each rejected with the next step), publish = install + enable + real UI re-verification + **report write-back** (`renderer.probe` goes from SKIP to PASS), repeated publish upgrading, disable keeping the directory, **enable re-enabling and auto-disabling when re-verification fails**, rollback uninstall on re-verification failure, rollback on a fresh install's enable failure, converging an upgrade's enable failure to "Installed · Disabled", the tool layer's refusal/success messages/enable, rebuilding a draft from a template clearing old build output and old reports |
| `node --experimental-strip-types tests/manual/verify-repeat-guard.mjs`    | Offline 20 cases: **the loop guard judges by "was there progress"** — intercepting after the 3rd identical call with an identical result, resetting as soon as the result changes (10 build rounds all pass; the old implementation misfired on the 3rd), alternating publish/verify with an unchanged result gets intercepted, **only the duration/timestamp/overflow-file UUID changing doesn't count as progress**, a real change (the failing item changed) lifts the interception, consecutive identical calls as a fallback, and the prompt names the workshop's next step |
| `node tests/manual/probe-plugin-workshop-live.mjs`                        | Real machine, 113 cases: the workshop channels and the settings page, **the assistant tools are mode tools** (the workshop's 4 aren't in the "Default tools" selectable list; the real turn log `turn tools pluginMode=true …plugin_draft…` shows plugin mode mounts them automatically, and the `pluginMode=false` turn doesn't mount them), create draft → build → verify (including the real UI probe) → publish → menu appears → channels work → **the sidebar Work/Plugins capsule switch** (opens resting on "Work", follows the content, empty state word-for-word the same as "no workspace configured yet") → **inline actions on a plugin row** (the ⋯ menu's five items, rename persisting to workshop.json/plugin.json, ＋ creating a session **leaving the input box clean** and focused, delete only removing its own subdirectory) → **the plugin session's memory scope** (`plugin:<id>` written on the topic, work sessions still null and not leaking, runtime log `memoryScope=plugin-…`, `<memoryPath>/plugin-<id>/mnemon` actually created) → **memory display follows the session** (the memory block still present in plugin mode, the title still just "Memory" in a plugin session while the entry count matches the `plugin:live-demo` scope, cards opening `/memories/...` reading their own scope each, Settings → Memory labeling `Plugin "Live Demo"`, switching back to a work session following the workspace's set) → **the plugin session's working directory** (after ＋ on a plugin row the active workspace = the plugin source directory, the workspace name = the plugin name, the topic hangs under it, the file explorer can list the plugin source while the old workspace is now out of bounds, the plugin workspace isn't in the "Work" list, expanding a plugin row shows its own sessions, old plugin sessions relocate automatically, switching back to a work session restores both the active workspace and the out-of-bounds boundary, switching modes back and forth returns to each side's own session) → uninstall (data retained) → delete draft |
| `node --experimental-strip-types tests/manual/verify-mode-tools.mjs`     | Offline 17 cases: **the workshop's 4 + the plugin hub's publish version are mode tools** — they're absent from `listAvailableTools()` (the real source of the settings page dropdown) and weather/time aren't hit by mistake; `effectiveMainAgentTools` doesn't include them outside plugin mode, appends them automatically at the end in plugin mode, and names left over in historical configs are deduplicated rather than mounted twice; **`plugin_release`'s login gate** (appended only when logged in, not appended when logged out or unset); the real registry (`main/tools/builders.ts` + `workshop.ts` + `lattice.ts`, with only four environment modules — electron/electron-store/electron-log/template text loader — stubbed) **really constructs** 5 schema-bearing instances in plugin mode, and really calls `plugin_draft list` once (returns a readable explanation rather than throwing when the workshop isn't wired up) |
| `node --experimental-strip-types tests/manual/verify-chat-mode.mjs`      | Offline 43 cases (**real PGlite + real drizzle migrations + real mapper + real chat module**, with only electron / electron-log / database-instance stubbed): the `workspace.kind` column and its default really land in the database; the chat root = `<userData>/chat`, blank sessions use the root, each session gets one `<topic id>/` subdirectory; the two gates for deleting a session directory (only direct numeric subdirectories, the root can't be deleted, 0/negative/NaN all rejected); plugin workspaces are `kind='plugin'` and don't cross-classify with chat workspaces; startup classification claims legacy plugin workspaces from the default `'user'` to `'plugin'` without touching names/paths; memory scope `chat` → `<memoryPath>/chat` (not `plugin-chat`), and `plugin:<id>` and the empty-value criterion are unchanged; **topic creation's scope falls back by workspace kind** (chat→`chat`, plugin→`plugin:<directory name>`, user→null; explicit values win, a non-existent row doesn't throw, and a topic persisted for real is `chat`); after switching to the chat directory the active workspace path lands inside it (the boundary for the model's file tools) |
| `node tests/manual/probe-chat-mode.mjs`                                  | Real machine, 32 cases: the sidebar's three-position switch (**Chat / Work / Plugins**, with "Chat" first); switching to "Chat" needs no workspace and the main process points the active workspace at `<userData>/chat/`; the mode has only one flat session list (empty state "No sessions yet"); a new session lands in the chat workspace and the topic records `memory_scope='chat'`; **creating a topic without a scope still lands as `chat`, and immediately switches the active directory to `<userData>/chat/<topic id>/`** (the file written by the first message belongs to this session); after opening a session its active directory = its own subdirectory, and `chatContent` is persisted; **really writing a file in that directory and reading it back** (the positive verification of the "file contents can't be operated on" requirement); switching back to Work doesn't lose the original workspace and the chat directory doesn't enter the work list; the three-position header doesn't overflow in the narrowest sidebar (200px) |
| `node tests/manual/probe-chat-restore.mjs`                               | Real machine, 31 cases (three restart passes, same user-data): **restart restoration of a chat session** (the capsule rests on "Chat", that session selected, active directory = `chat/<topic id>/`, `chatContent` persisted); after **deleting the session being viewed** from the inline "⋯", the active directory goes back to the chat root, the session directory is really deleted, the list returns to its empty state, `chatContent` becomes that mode's blank session (`topicId=null`, and it must not be a null object — an old config's `activeMode='chat'` equals Work), and `activeMode` is still chat; pressing ＋ and sending a message after the deletion doesn't write files into the deleted directory; creating a topic after the deletion still falls back to `chat` by workspace kind; the third restart still rests on "Chat"'s blank session (it isn't treated as an old config's `chat=Work`) |
| `node tests/manual/probe-plugin-load-db-race.mjs`                       | Real machine, 9 cases: when the plugin main module is loaded **before database initialization** (`initPluginHost` earlier than `createLoadingWindow`), table creation at load time must not fail — install a "creates tables on load" plugin → restart the app → assert the startup log says "Schema ready", that there's no `Database has not been initialized yet`, and that the plugin's table channel is readable. 6/9 before the change (reproducing the user's error), 9/9 after |
| `node --experimental-strip-types tests/manual/verify-topic-pending.mjs` | Offline 19 cases (jsdom + real antd Modal): **pending dialogs are isolated per session** — the question/approval/model-switch dialogs each show only the one entry pending for the current session, collapse when switching away, and refetch by topic when switching back (harness-question-get / harness-approval-get); broadcasts from other sessions don't pop up, and stream end from other sessions doesn't close them by mistake; submit/reject write back this session's requestId. 11/19 before the change (the question was never received = stuck forever, and blank sessions popped other sessions' approvals), 19/19 after |
| `node tests/manual/audit-plugin-host-contract.mjs`                        | The `@host/**` specifiers in the build output match the host table (the 7 keys the workshop added are covered here)                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `node --experimental-strip-types tests/manual/verify-plugin-isolation.mjs` | Offline 86 cases: every layer of **plugins can't affect how the host runs** — `plugin.css` global rule filtering (html/body/#root/*/host shell class names/antd global classes/`:root` real declarations/`@import` all dropped; the plugin.css of the four plugins in the real plugin hub is **not hit by a single false positive**; idempotent, byte-for-byte unchanged when nothing matches), main process process protection (exit/abort intercepted as readable errors carrying the plugin id, async derived tasks still carry the context), template safety constraints (section 8 red lines, cleanup + `$result:` restoration, no explanatory paragraphs on the settings page, icons hashed by id), draft rebuild (backup first, atomic rename, no staging leftovers, createdAt preserved, only 3 backups kept, Windows device names rejected), renderer isolation (real React: a route crash keeps the host alive + the card offers retry/disable, a Provider crash only skips itself, retry recovers; the registry rejects cross-plugin routes/menus/settings page placeholders, kernel tabs and the `*` fallback route) |
