# AGENTS.md — repository conventions

## Language: English for everything a developer reads

The app's UI ships in both Chinese (`zh-CN`) and English (`en-US`) for end users, but
**code-facing text is English**. Do not write Chinese in logs, comments, docs or tool
descriptions — and do not translate an English message into Chinese.

### Must be English

| Where                                                                   | Rule                                                                                                              |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Logs (`logger.*` / `console.*` / `electron-log`)                         | English message body; keep the `[module]` tag as is. Pass the error object as an argument, never interpolate it.   |
| Comments / JSDoc                                                         | English — including `src/main/workshop/template-files/**`, whose text is copied into every generated plugin draft. |
| Docs                                                                     | `src/main/workshop/**` docs and any new/rewritten doc: English. Legacy Chinese pages under `docs/**` are translated when substantially edited. |
| Tool descriptions, prompts, user-facing error messages                   | English.                                                                                                          |

Examples:

```ts
// ✅
logger.info('[global-time-zones] Schema ready (global_time_zones_clocks)')
logger.error('notes:todo-items-add failed:', error)

// ❌
logger.info('[global-time-zones] 表结构已就绪（global_time_zones_clocks）')
logger.error('notes:todo-items-add 处理失败：', error)
```

### Keep as-is (do not “English-ify” these)

- **UI strings**: always through i18n `t()`; `zh-CN` and `en-US` stay key-for-key aligned.
  Chinese UI text is correct there — that is the Chinese locale.
- Code identifiers, type names, SQL, file paths, package names.
- Raw `error.message` from upstream libraries / the database: print it unchanged.
- Established abbreviations (IPC, DTO, SQL, chunk, schema) inside English sentences.

### Check before committing

Ask yourself: **would a maintainer who does not read Chinese understand this line without
translating it?** If not, rewrite it in English.

> Status: the Chinese log messages that were still in `src/main` and in the plugin drafts
> under `data/plugins/**` have been converted to English, and the two workshop documents
> (`src/main/workshop/README.md`, `src/main/workshop/template-files/_shared/WORKSHOP.md`)
> are fully translated. Don't reintroduce Chinese text in code-facing strings or docs.

## Directory conventions

### Tests live in `tests/`

Every test file, fixture, harness and generated test artifact belongs under `tests/`:

- `tests/*.test.mts` — offline regression suite (one process per file)
- `tests/integration/`, `tests/support/` — integration tests and shared stubs
- `tests/live/` — GUI drivers that launch the built app
- `tests/manual/` — ad-hoc probes, verifiers, harnesses, fixtures, promo recorder

Do not create a top-level `test/` directory (it is retired) and do not scatter new test
scripts, screenshots, logs or temporary profiles at the repository root or in `scripts/`.
Test output is disposable and stays next to the test that produces it under `tests/`.

### 3D model production lives in `deliverables/`

All 3D asset work belongs under `deliverables/`: source scenes and scripts, exported
`.glb` files, renders, contact sheets, preview pages, reports and metrics. Do not use
`.tmp/` or the repository root as a delivery location for model assets; `.tmp/` is
disposable runtime cache only.

### UI components live behind `@renderer/ui`

Renderer app code imports components, tokens and services from `@renderer/ui` — never from
`antd` directly. `antd` and `@ant-design/icons` stay installed for the plugin host bridge
(`plugin-host/host-ui.ts`) and for workshop plugin templates; those are the only places allowed
to import the real packages (enforced by `eslint.config.mjs` and
`tests/ui-boundary.test.mts`).

The design language is defined in exactly two files: `src/renderer/src/ui/tokens.ts` (seeds,
derived tokens, `--rb-*` variables) and `src/renderer/src/ui/styles/ui.css` (component rules,
scoped to `body.rb-ui`). Read `docs/ui/01-design-language.md` before changing a visual value and
`docs/ui/02-architecture-and-batches.md` before adding a component or starting a native
replacement batch.

## User engineering profile (standing requirements)

The user's original brief is a standing standard, not a one-off task. Apply it to **every**
request — bug fix, refactor, feature or cleanup — unless the user explicitly narrows the scope:

1. **Scan before changing.** Read the relevant code and the engineering audit first; look for
   the adaptive/structural change rather than a local patch or a special case.
2. **Engineer for iteration and upgrade.** Single-source constants, contracts and types; no
   magic strings/numbers, no duplicated logic, explicit module boundaries and layered
   dependencies (renderer → preload → main; shared contracts; ports and adapters).
3. **Behavior-preserving refactors.** Extract god components/hooks and oversized registrars
   incrementally; keep the public shape stable and prove parity (handler counts, tests).
4. **Record findings and the long-term plan.** Maintain
   `docs/audit-2026-12/00-engineering-reaudit-and-roadmap.md` with findings, landed batches,
   metrics and a verification table. That document is the durable engineering memory.
5. **Tests, scripts and docs are local-only.** `tests/`, `scripts/`, `docs/` and `docker/` stay
   gitignored and out of CI/release; the release gate is the local `pnpm verify`
   (typecheck + lint:errors + full offline suite).
6. **Verify proportionally; full suite only on commit.** After each modification, run only
   the tests directly related to the changed code (plus directly dependent tests) and any
   scoped typecheck/lint checks the change warrants. Run the full gate — `pnpm typecheck`,
   `pnpm lint:errors`, the full `node scripts/run-all-tests.mjs`, and `pnpm build` — only
   when committing code. Report exact pass counts rather than general claims.
7. **Update the metrics after each batch**: files/lines, duplication clusters, IPC literal
   drift, layer violations, code-facing Chinese, import cycles, lint warnings.
8. **Report the remainder honestly.** Do not claim completion without fresh evidence; list
   known debt and next steps.
9. **Language and UI.** Code-facing text is English (see above); end-user UI text goes through
   i18n (`zh-CN` / `en-US`), never hard-coded Chinese in components.

If a request conflicts with this profile, call out the tradeoff and ask before deviating.
