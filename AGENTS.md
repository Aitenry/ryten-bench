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
