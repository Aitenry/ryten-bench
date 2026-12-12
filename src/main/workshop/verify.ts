import * as fs from 'fs'
import * as path from 'path'
import { builtinModules } from 'node:module'
import type {
  WorkshopCheck,
  WorkshopMainSmoke,
  WorkshopReport,
  WorkshopRendererProbe
} from '../../shared/harness/workshop'
import { distDir, draftDir, reportPath, writeJson, RESERVED_DRAFT_IDS } from './paths'
import { listDraftFiles, readDraftManifest, readDraftMeta } from './store'
import {
  buildDraft,
  bundleMainSpecs,
  bundleRendererSpecs,
  relativeSpecifiersInBundle
} from './build'
import { missingClasses, scanDraftCandidates } from './css'
import { scanWorkshopLayouts } from './layout'
import { isWorkshopConfigured, workshopHostOrNull, type WorkshopHost } from './host'
import { sanitizePluginCss } from '../../shared/plugin/css-safety'
import { HOST_FORCED_PACKAGES, type DependencyReport } from './deps'
import { PLUGIN_MAIN_FILE, PLUGIN_MANIFEST_FILE } from '../../shared/plugin/package'
import { pluginVersionError } from '../../shared/plugin/manifest'

/**
 * Acceptance battery: turns "does this plugin work once installed" into a set of
 * reproducible checks.
 *
 * Checks are ordered most-fatal-first (failures with `fatal: true` are counted into
 * `report.ok`):
 *
 * | id | Check | Notes |
 * |----|-------|-------|
 * | `pkg.manifest` | Manifest fields complete (id/name/version match the directory) | Fatal |
 * | `pkg.build` | Build output (esbuild diagnostics) | Fatal |
 * | `pkg.entries` | plugin.json / main.cjs / renderer.mjs exist and are non-empty | Fatal |
 * | `pkg.identity` | id is not reserved / not another plugin's namespace | Fatal |
 * | `pkg.host-main` | `@host/**` imported by the main process are in the host runtime table; bare deps resolve | Fatal |
 * | `pkg.deps` | Draft dependencies: every declared package accounted for; host packages reused (never a duplicate copy) | Fatal |
 * | `pkg.host-ui` | Host modules imported by the renderer are in the host UI table | Fatal |
 * | `pkg.chunks` | Output has no relative specifiers (blob import would fail to fetch them) | Fatal |
 * | `main.smoke` | **Really require the output + real install(ctx) contract**, including the draft's smoke cases | Fatal |
 * | `renderer.probe` | import + install in the real renderer process (skipped when there is no window) | Non-fatal |
 * | `style.coverage` | Every className used has a rule in plugin.css | Non-fatal |
 * | `layout.scan` | Layout and theme anti-patterns (full-page scrollbar / stacked tabs / `dark:` variant / modal without max height) | Non-fatal |
 * | `risk.scan` | Dangerous-API list (shown to the user/model before publishing) | Non-fatal |
 *
 * All fatal checks passing = usable once installed; a non-fatal failure = runs but is wrong
 * (broken styling / risky calls).
 */

/**
 * **Recording version** of the host main-process context: same shape as
 * `src/main/plugins/context.ts` but does not touch ipcMain.
 */
interface RecordingContext {
  id: string
  namespace: string
  channels: Record<string, (...args: never[]) => unknown>
  events: string[]
  contributions: { key: string; value: unknown }[]
  /** Recorded `ctx.notifications.show(...)` calls (the smoke run must not raise real OS notifications) */
  notifications: { title: string; body: string }[]
  /** Recorded clipboard writes/reads (`ctx.clipboard`): acceptance must never touch the user's real clipboard */
  clipboard: { writes: Array<{ kind: 'text' | 'image'; bytes: number }>; reads: number }
  effects: number
  rolledBack: number
  disposed: boolean
  /** effect undo stack (LIFO rollback) */
  undos: Array<() => void>
  dispose(): void
}

function createRecordingContext(id: string): RecordingContext {
  const record: RecordingContext = {
    id,
    namespace: id.startsWith('plugin.') ? id.slice('plugin.'.length) : id,
    channels: {},
    events: [],
    contributions: [],
    notifications: [],
    clipboard: { writes: [], reads: 0 },
    effects: 0,
    rolledBack: 0,
    disposed: false,
    undos: [],
    dispose() {
      if (record.disposed) return
      record.disposed = true
      while (record.undos.length > 0) {
        const undo = record.undos.pop()!
        try {
          undo()
          record.rolledBack += 1
        } catch {
          // A failed undo does not block the rest (same semantics as the host's dispose)
        }
      }
    }
  }
  return record
}

/** Context object handed to the output's `install(ctx)` (recording version) */
function contextFacade(record: RecordingContext): Record<string, unknown> {
  return {
    id: record.id,
    namespace: record.namespace,
    registerIpc(handlers: Record<string, (...args: never[]) => unknown>) {
      for (const [channel, handler] of Object.entries(handlers ?? {})) {
        record.channels[channel] = handler
      }
      return () => {
        for (const channel of Object.keys(handlers ?? {})) delete record.channels[channel]
      }
    },
    registerEvent(...channels: string[]) {
      for (const channel of channels) if (typeof channel === 'string') record.events.push(channel)
    },
    effect(register: () => void | (() => void)) {
      record.effects += 1
      const undo = register()
      if (typeof undo === 'function') record.undos.push(undo)
    },
    contribute(key: string, value: unknown) {
      record.contributions.push({ key, value })
    },
    contributions() {
      return []
    },
    requestSync() {
      /* Smoke cases do not connect the plugin center: sync requests are silently ignored,
         as if signed out */
    },
    notifications: {
      async show(input: { title?: unknown; body?: unknown }) {
        // Recorded only: acceptance runs headless and must not raise OS notifications
        record.notifications.push({
          title: String(input?.title ?? ''),
          body: String(input?.body ?? '')
        })
      }
    },
    clipboard: {
      // Recorded only: the acceptance run must not touch the user's real clipboard. Reads answer
      // empty so a plugin's capture path falls through to its "nothing copied" branch.
      async readText() {
        record.clipboard.reads += 1
        return ''
      },
      async writeText() {
        record.clipboard.writes.push({ kind: 'text', bytes: 0 })
      },
      async readImage() {
        record.clipboard.reads += 1
        return null
      },
      async writeImage() {
        record.clipboard.writes.push({ kind: 'image', bytes: 0 })
      },
      async hasImage() {
        record.clipboard.reads += 1
        return false
      },
      async clear() {
        record.clipboard.writes.push({ kind: 'text', bytes: 0 })
      }
    }
  }
}

/** Shape of the smoke cases (`workshop.smoke.mjs`) */
interface SmokeCase {
  args?: unknown[]
  expect?: unknown
}
interface SmokeCases {
  channels: Record<string, SmokeCase>
  /**
   * Cleanup calls: **run whether or not the earlier cases passed**, restoring whatever the
   * acceptance run wrote into the user's database/settings (acceptance must not change the
   * user's real data).
   *
   * Arguments may use `$result:<channel>#<field path>` to reference an earlier case's return
   * value, e.g. `$result:plugin:demo:items-create#id` or
   * `$result:plugin:demo:settings-get` (the whole object as the argument).
   */
  cleanup?: Array<SmokeCase & { channel?: string }>
}

/**
 * Load the smoke cases from the draft.
 *
 * Only supports the **expression** form `export default { … }` (which is what templates
 * generate), evaluated with `new Function`. Draft code already runs in the main process at
 * the same trust level (install is written by it too); this additionally requires "the whole
 * file is one default-export expression" so nothing else gets executed by accident.
 */
function loadSmokeCases(draftRoot: string): { cases: SmokeCases | null; error?: string } {
  const file = path.join(draftRoot, 'workshop.smoke.mjs')
  if (!fs.existsSync(file)) return { cases: null }
  const source = fs.readFileSync(file, 'utf-8')
  const body = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .trim()
  const match = /^export\s+default\s+([\s\S]+?);?$/.exec(body)
  if (!match) {
    return {
      cases: null,
      error: 'workshop.smoke.mjs must contain one `export default { … }` expression'
    }
  }
  try {
    const value = new Function(`return (${match[1]});`)() as SmokeCases
    if (!value || typeof value !== 'object' || typeof value.channels !== 'object') {
      return { cases: null, error: 'workshop.smoke.mjs default must look like { channels: { … } }' }
    }
    if (value.cleanup !== undefined && !Array.isArray(value.cleanup)) {
      return { cases: null, error: 'workshop.smoke.mjs cleanup must be an array' }
    }
    return { cases: value }
  } catch (err) {
    return { cases: null, error: `workshop.smoke.mjs evaluation failed: ${(err as Error).message}` }
  }
}

/** Assertion: a function (returns true/a string) or a deep JSON comparison */
async function runExpect(
  expect: unknown,
  value: unknown
): Promise<{ ok: boolean; detail?: string }> {
  if (expect === undefined) return { ok: true }
  if (typeof expect === 'function') {
    try {
      const result = await (expect as (v: unknown) => unknown)(value)
      if (result === true || result === undefined) return { ok: true }
      if (typeof result === 'string') return { ok: false, detail: result }
      return { ok: false, detail: `expect returned ${JSON.stringify(result)}` }
    } catch (err) {
      return { ok: false, detail: `expect threw: ${(err as Error).message}` }
    }
  }
  const same = JSON.stringify(expect) === JSON.stringify(value)
  return same
    ? { ok: true }
    : { ok: false, detail: `expected ${JSON.stringify(expect)}, got ${JSON.stringify(value)}` }
}

/**
 * Resolve result references in cleanup arguments: `$result:<channel>#<a.b.c>` (the part
 * after `#` may be omitted = the whole return value).
 *
 * Channel names themselves contain colons (`plugin:<id>:items-create`), so split on the
 * **last `#`**; do not split on `:`.
 */
function resolveSmokeArgs(
  args: unknown[] | undefined,
  results: Map<string, unknown>
): { args: unknown[]; missing: string[] } {
  const missing: string[] = []
  const resolved = (Array.isArray(args) ? args : []).map((arg) => {
    if (typeof arg !== 'string' || !arg.startsWith('$result:')) return arg
    const body = arg.slice('$result:'.length)
    const hash = body.lastIndexOf('#')
    const channel = hash === -1 ? body : body.slice(0, hash)
    const path = hash === -1 ? '' : body.slice(hash + 1)
    if (!results.has(channel)) {
      missing.push(arg)
      return undefined
    }
    let value = results.get(channel)
    if (path !== '') {
      for (const segment of path.split('.')) {
        if (value === null || typeof value !== 'object') return undefined
        value = (value as Record<string, unknown>)[segment]
      }
    }
    return value
  })
  return { args: resolved, missing }
}

/**
 * Manifest check (the workshop's own: the hint must point straight at "which field to fix").
 *
 * The id/directory-name and version rules are the shared platform contract
 * (`shared/plugin/manifest.ts`), so a draft that passes verification cannot produce a package the
 * installer or publish path rejects with a stricter version rule (NEW-4). The draft directory
 * format itself is validated by `assertDraftId` (`paths.ts`), which is a documented strict subset
 * of the platform id grammar.
 *
 * Exported for the offline contract test; the check is a pure function.
 */
export function checkManifest(manifest: Record<string, unknown> | null, id: string): WorkshopCheck {
  const base: WorkshopCheck = {
    id: 'pkg.manifest',
    title: 'Manifest plugin.json',
    status: 'pass',
    fatal: true
  }
  if (!manifest) {
    return {
      ...base,
      status: 'fail',
      detail: 'plugin.json is missing or not valid JSON',
      hint: 'add a plugin.json (fields are in WORKSHOP.md section 3)'
    }
  }
  const problems: string[] = []
  if (typeof manifest.id !== 'string' || manifest.id !== id) {
    problems.push(`id must be '${id}' (currently ${JSON.stringify(manifest.id)})`)
  }
  if (typeof manifest.name !== 'string' || manifest.name.trim() === '')
    problems.push('missing name (display name)')
  // One semver rule for install, publish and the workshop: accepts exactly what the platform
  // contract accepts (e.g. 1.2.3 / 1.2.3-beta.1 / 1.2.3+build.5) and rejects 1.2.3garbage/1.2.3.4.
  const versionError = pluginVersionError(manifest.version)
  if (versionError) problems.push(versionError)
  if (problems.length > 0) {
    return {
      ...base,
      status: 'fail',
      detail: problems.join('；'),
      hint: 'edit plugin.json as described in WORKSHOP.md section 3 (entry is written by the build; do not hand-write it)'
    }
  }
  const extras: string[] = []
  if (Array.isArray(manifest.routes) && manifest.routes.length > 0)
    extras.push(`${manifest.routes.length} routes`)
  if (manifest.background === true) extras.push('background resident')
  return {
    ...base,
    detail: `${String(manifest.name)} v${String(manifest.version)}${extras.length ? `（${extras.join('、')}）` : ''}`
  }
}

/**
 * Dangerous-API list: hits are warnings only, never blocking (plugins already have full
 * main-process privileges).
 */
const RISK_PATTERNS: { re: RegExp; label: string }[] = [
  {
    re: /child_process|execSync\(|spawnSync\(|\bspawn\(/,
    label: 'spawns a child process (child_process)'
  },
  {
    re: /fs\.rmSync\([^)]*recursive:\s*true/,
    label: 'recursive directory delete (fs.rmSync recursive)'
  },
  { re: /process\.exit\(/, label: 'exits the app directly (process.exit)' },
  { re: /\beval\(|new Function\(/, label: 'dynamic evaluation (eval / new Function)' },
  { re: /["'](node:)?net["']|["'](node:)?http["']/, label: 'raw network access (net / http)' },
  {
    re: /shell\.openExternal|shell\.openPath/,
    label: 'launches a system program (shell.openExternal)'
  },
  {
    re: /webContents\.(send|executeJavaScript)/,
    label: 'manipulates the renderer directly (webContents)'
  },
  {
    re: /ipcMain\.(handle|on)\(/,
    label: 'registers a channel directly instead of through ctx.registerIpc'
  }
]

/**
 * Calls that **break the host's operation** (unlike `risk.scan`, these are FATAL: do not
 * publish until fixed).
 *
 * The list is deliberately short: only definite problems where a single plugin can make the
 * whole app disappear or leave channels that cannot be removed. `child_process` and `eval`
 * are merely risky and often legitimate, so they stay as warnings in `risk.scan`.
 * At runtime `main/plugins/plugin-guard.ts` also intercepts exit/abort/kill-self.
 */
const HOST_SAFETY_RULES: Array<{ re: RegExp; label: string; hint: string }> = [
  {
    re: /\bprocess\.exit\s*\(/,
    label: 'process.exit()',
    hint: 'remove the exit call: a plugin is part of the host, and the host decides when the app exits (also blocked at runtime)'
  },
  {
    re: /\bprocess\.abort\s*\(/,
    label: 'process.abort()',
    hint: 'remove abort: it kills the whole app without cleanup (also blocked at runtime)'
  },
  {
    re: /\bprocess\.kill\s*\(\s*process\.pid/,
    label: 'process.kill(self)',
    hint: 'remove the self-kill: the host decides when the app exits (also blocked at runtime)'
  },
  {
    re: /\bipcMain\s*\.\s*(?:handle|handleOnce|on)\s*\(/,
    label: 'registers an ipcMain channel directly',
    hint: 'register every channel through ctx.registerIpc; otherwise disable/uninstall cannot remove it (the host keeps a channel that answers forever)'
  }
]

/**
 * Scan the main-process output for host-breaking calls (the output is minified; the regex
 * only looks at call shapes).
 */
function safetyScan(outDir: string): Array<{ label: string; hint: string; file: string }> {
  const file = path.join(outDir, PLUGIN_MAIN_FILE)
  if (!fs.existsSync(file)) return []
  let code = ''
  try {
    code = fs.readFileSync(file, 'utf-8')
  } catch {
    return []
  }
  const findings: Array<{ label: string; hint: string; file: string }> = []
  for (const rule of HOST_SAFETY_RULES) {
    if (rule.re.test(code))
      findings.push({ label: rule.label, hint: rule.hint, file: PLUGIN_MAIN_FILE })
  }
  return findings
}

function riskScan(outDir: string): string[] {
  const findings = new Set<string>()
  for (const file of fs.readdirSync(outDir)) {
    if (!/\.(cjs|mjs)$/.test(file)) continue
    let code: string
    try {
      code = fs.readFileSync(path.join(outDir, file), 'utf-8')
    } catch {
      continue
    }
    for (const { re, label } of RISK_PATTERNS) {
      if (re.test(code)) findings.add(`${label}（${file}）`)
    }
  }
  return [...findings]
}

/**
 * Outbound-network usage in the built bundle.
 *
 * A plugin that talks to its own backend should declare `"permissions": ["network"]` (and prefer
 * `ctx.net.fetch`, which adds a timeout and a response cap). This is reported as a **warning, not a
 * blocker**: the host main process is not sandboxed, so the declaration is a contract shown to the
 * user — making it fatal would reject already-published plugins on their next republish.
 */
const NETWORK_CALL_PATTERNS: { re: RegExp; label: string }[] = [
  { re: /\bfetch\s*\(/, label: 'fetch()' },
  { re: /["'](?:node:)?(?:https?|net|tls)["']/, label: 'node http/https/net' },
  { re: /new\s+WebSocket\b/, label: 'WebSocket' }
]

function networkScan(outDir: string): string[] {
  const findings = new Set<string>()
  for (const file of fs.readdirSync(outDir)) {
    if (!/\.(cjs|mjs)$/.test(file)) continue
    let code: string
    try {
      code = fs.readFileSync(path.join(outDir, file), 'utf-8')
    } catch {
      continue
    }
    for (const { re, label } of NETWORK_CALL_PATTERNS) {
      if (re.test(code)) findings.add(`${label}（${file}）`)
    }
  }
  return [...findings]
}

/** Context keys that no longer exist (removed with the shell refactor); still accepted at runtime */
const REMOVED_INJECT_KEYS: readonly string[] = ['menu', 'globalComponent', 'bottomBar']

/** Read a string-array field from a JSON manifest without trusting its shape */
function stringArrayOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

/**
 * Human-readable label for a contribution (tool contributions show the tool name, purge ones
 * the label).
 */
function contributionLabels(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  const item = value as { name?: unknown; label?: unknown }
  if (typeof item.name === 'string') return [item.name]
  if (typeof item.label === 'string') return [item.label]
  return []
}

/**
 * Main-process smoke: really require the output's `main.cjs` and run `install` once with the
 * recording context.
 *
 * Why it must actually run (instead of only inspecting the static output): the three most
 * common load failures — ① importing `@host/**` keys that are not in the host runtime table;
 * ② channel names outside the plugin's own namespace; ③ install throwing on its first line
 * (reading files/settings, wrong API) — **only surface when it is really required once**, and
 * all of them look like "the plugin installed but nothing works".
 *
 * Safety: dispose immediately after the run (LIFO rollback of effects) and clear the require
 * cache; the context is a recording one, so it touches neither ipcMain nor the real
 * contribution registry and cannot change the app's real state.
 */
async function runMainSmoke(
  id: string,
  outDir: string,
  draftRoot: string,
  host: WorkshopHost
): Promise<{ check: WorkshopCheck; smoke: WorkshopMainSmoke }> {
  const startedAt = Date.now()
  const smoke: WorkshopMainSmoke = {
    channels: [],
    events: [],
    contributions: [],
    effects: 0,
    cases: [],
    durationMs: 0
  }
  const base: WorkshopCheck = {
    id: 'main.smoke',
    title: 'Main-process smoke test (real load)',
    status: 'pass',
    fatal: true
  }
  const entry = path.join(outDir, PLUGIN_MAIN_FILE)
  if (!fs.existsSync(entry)) {
    return { check: { ...base, status: 'fail', detail: 'the output has no main.cjs' }, smoke }
  }

  const record = createRecordingContext(id)
  const facade = contextFacade(record)
  let install: unknown
  try {
    const requireFn = host.loader.require as (request: string) => unknown
    const loaded = requireFn(entry) as { install?: unknown } | ((ctx: unknown) => void)
    install = typeof loaded === 'function' ? loaded : loaded?.install
  } catch (err) {
    return {
      check: {
        ...base,
        status: 'fail',
        detail: `require failed: ${(err as Error).message}`,
        hint: 'usually a module the host does not provide (see pkg.host-main) or a syntax problem in the output'
      },
      smoke
    }
  }

  if (typeof install !== 'function') {
    return {
      check: {
        ...base,
        status: 'fail',
        detail: 'main.cjs does not export install(ctx)',
        hint: 'the main entry must export `export function install(ctx)`'
      },
      smoke
    }
  }

  try {
    ;(install as (ctx: unknown) => void)(facade)
  } catch (err) {
    record.dispose()
    clearRequireCache(entry)
    return {
      check: {
        ...base,
        status: 'fail',
        detail: `install(ctx) threw: ${(err as Error).message}`,
        hint: 'install throws immediately (file/settings read, argument validation); move it into a handler or add a fallback'
      },
      smoke
    }
  }

  smoke.channels = Object.keys(record.channels).sort()
  smoke.events = [...record.events].sort()
  smoke.effects = record.effects
  smoke.contributions = record.contributions.map((c) => ({
    key: c.key,
    labels: contributionLabels(c.value)
  }))

  const problems: string[] = []
  const prefix = `plugin:${record.namespace}:`
  const badChannels = smoke.channels.filter((channel) => !channel.startsWith(prefix))
  if (badChannels.length > 0)
    problems.push(`channel is outside the ${prefix} prefix: ${badChannels.join(', ')}`)

  // Smoke cases: called through the real handlers, with arguments and assertions from the draft
  const loadedCases = loadSmokeCases(draftRoot)
  if (loadedCases.error) {
    smoke.cases.push({ name: 'workshop.smoke.mjs', ok: false, detail: loadedCases.error })
    problems.push(loadedCases.error)
  } else if (loadedCases.cases) {
    /** Case channel name → return value (used to resolve cleanup's `$result:` references) */
    const results = new Map<string, unknown>()
    for (const [channel, test] of Object.entries(loadedCases.cases.channels ?? {})) {
      const caseStarted = Date.now()
      const handler = record.channels[channel] as ((...args: unknown[]) => unknown) | undefined
      if (typeof handler !== 'function') {
        smoke.cases.push({
          name: channel,
          ok: false,
          detail: `channel does not exist (the plugin registers: ${smoke.channels.join(', ') || '(none)'})`,
          durationMs: Date.now() - caseStarted
        })
        continue
      }
      try {
        const value = await Promise.resolve(handler(...(test?.args ?? [])))
        results.set(channel, value)
        const verdict = await runExpect(test?.expect, value)
        smoke.cases.push({
          name: channel,
          ok: verdict.ok,
          detail: verdict.ok ? undefined : verdict.detail,
          durationMs: Date.now() - caseStarted
        })
      } catch (err) {
        smoke.cases.push({
          name: channel,
          ok: false,
          detail: `call threw: ${(err as Error).message}`,
          durationMs: Date.now() - caseStarted
        })
      }
    }

    /**
     * Cleanup: acceptance **must not change the user's real data**.
     *
     * Template smoke cases really create records and change settings (the only way to prove
     * the channels are complete), so `cleanup` must restore them. A failed cleanup also
     * counts as an acceptance failure — otherwise the next time the user opens the plugin
     * they see dirty rows named `smoke-item`, or settings silently flipped to false.
     */
    for (const step of loadedCases.cases.cleanup ?? []) {
      const channel = typeof step.channel === 'string' ? step.channel : ''
      const caseStarted = Date.now()
      if (channel === '') {
        smoke.cases.push({ name: 'cleanup', ok: false, detail: 'cleanup is missing channel' })
        continue
      }
      const handler = record.channels[channel] as ((...args: unknown[]) => unknown) | undefined
      if (typeof handler !== 'function') {
        smoke.cases.push({
          name: `cleanup ${channel}`,
          ok: false,
          detail: 'cleanup channel does not exist',
          durationMs: Date.now() - caseStarted
        })
        continue
      }
      const resolved = resolveSmokeArgs(step.args, results)
      if (resolved.missing.length > 0) {
        // Prerequisite case failed → nothing to restore; not a cleanup failure (avoids cascades)
        smoke.cases.push({
          name: `cleanup ${channel}`,
          ok: true,
          detail: `skipped (previous result unavailable: ${resolved.missing.join(', ')})`,
          durationMs: Date.now() - caseStarted
        })
        continue
      }
      try {
        const value = await Promise.resolve(handler(...resolved.args))
        const verdict = await runExpect(step.expect, value)
        smoke.cases.push({
          name: `cleanup ${channel}`,
          ok: verdict.ok,
          detail: verdict.ok ? undefined : verdict.detail,
          durationMs: Date.now() - caseStarted
        })
      } catch (err) {
        smoke.cases.push({
          name: `cleanup ${channel}`,
          ok: false,
          detail: `cleanup threw: ${(err as Error).message}`,
          durationMs: Date.now() - caseStarted
        })
      }
    }

    const failedCases = smoke.cases.filter((c) => !c.ok)
    if (failedCases.length > 0) {
      problems.push(
        `Smoke cases failed: ${failedCases.length}/${smoke.cases.length} — ` +
          failedCases.map((c) => `${c.name} (${c.detail ?? 'assertion failed'})`).join('; ')
      )
    }
  }

  // Teardown: LIFO rollback + idempotent dispose
  record.dispose()
  if (smoke.effects > 0 && record.rolledBack < smoke.effects) {
    problems.push(
      `${smoke.effects - record.rolledBack} effect(s) did not return a rollback function (disable will not undo them)`
    )
  }
  try {
    record.dispose()
  } catch (err) {
    problems.push(`duplicate dispose threw: ${(err as Error).message}`)
  }
  clearRequireCache(entry)

  smoke.durationMs = Date.now() - startedAt
  const detailParts = [`${smoke.channels.length} channel(s)`]
  if (smoke.events.length > 0) detailParts.push(`${smoke.events.length} event channel(s)`)
  if (smoke.contributions.length > 0) {
    detailParts.push(
      `Contributions: ${smoke.contributions.map((c) => `${c.key}:${c.labels.join('/') || '(no labels)'}`).join(', ')}`
    )
  }
  if (smoke.effects > 0)
    detailParts.push(`${smoke.effects} reversible effect(s) (${record.rolledBack} rolled back)`)
  if (smoke.cases.length > 0) {
    detailParts.push(
      `Smoke cases passed: ${smoke.cases.filter((c) => c.ok).length}/${smoke.cases.length}`
    )
  }

  return {
    check: {
      ...base,
      status: problems.length === 0 ? 'pass' : 'fail',
      detail: problems.length === 0 ? detailParts.join('，') : problems.join('；'),
      hint:
        problems.length === 0
          ? undefined
          : 'Fix the listed items: channel prefix must be plugin:<id>: / every channel needs a function / effects must return a rollback / smoke assertions'
    },
    smoke
  }
}

/**
 * Clear the require cache of the output module (so this temporary module does not linger and
 * disturb real loads).
 */
function clearRequireCache(entry: string): void {
  try {
    // CJS output has require; offline ESM tooling does not (the ReferenceError is swallowed here)
    if (typeof require === 'function' && require.cache) delete require.cache[entry]
  } catch {
    // Ignore
  }
}

export interface VerifyOptions {
  /**
   * Skip the build and verify the existing output (default is to rebuild: acceptance always
   * covers the current source).
   */
  skipBuild?: boolean
  /**
   * Whether to run the live renderer probe (default yes; auto-skips when the host is not
   * wired up or has no window).
   */
  probeRenderer?: boolean
  /** Build-time dev mode (no minification + inline sourcemap) */
  dev?: boolean
}

/** Run a full acceptance pass, write reports/<id>.json and return the structured report */
export async function verifyDraft(id: string, opts: VerifyOptions = {}): Promise<WorkshopReport> {
  const startedAt = Date.now()
  const checks: WorkshopCheck[] = []
  const host = workshopHostOrNull()
  const push = (check: WorkshopCheck): void => {
    checks.push(check)
  }

  const bail = (title: string, detail: string, build: WorkshopReport['build']): WorkshopReport => {
    push({ id: 'env.host', title, status: 'fail', fatal: true, detail })
    const report: WorkshopReport = {
      id,
      at: Date.now(),
      durationMs: Date.now() - startedAt,
      ok: false,
      checks,
      build
    }
    return report
  }

  if (!isWorkshopConfigured() || !host) {
    return bail(
      'Workshop wiring',
      'The plugin workshop is not wired up (the host did not inject workshop capabilities)',
      {
        ok: false,
        durationMs: 0,
        files: [],
        errors: ['The plugin workshop is not wired up'],
        warnings: []
      }
    )
  }

  const draftRoot = draftDir(id)
  if (!fs.existsSync(draftRoot)) {
    const report = bail('Draft exists', `Draft '${id}' does not exist`, {
      ok: false,
      durationMs: 0,
      files: [],
      errors: [`Draft '${id}' does not exist`],
      warnings: []
    })
    writeJson(reportPath(id), report)
    return report
  }

  // ── Build (rebuild every time by default: acceptance always targets the current source) ──
  const buildResult = opts.skipBuild ? null : await buildDraft(id, { dev: opts.dev })
  const build: WorkshopReport['build'] = buildResult
    ? buildResult.info
    : { ok: true, durationMs: 0, files: [], errors: [], warnings: [] }
  const manifest = readDraftManifest(id)
  const meta = readDraftMeta(id)
  const outDir = distDir(id)

  push(checkManifest(manifest, id))

  if (!build.ok) {
    push({
      id: 'pkg.build',
      title: 'Build output',
      status: 'fail',
      fatal: true,
      detail: build.errors.join(' / ') || 'build failed',
      hint: 'fix the build errors first (host specifiers / third-party deps / syntax), then re-run verification',
      durationMs: build.durationMs
    })
    const report: WorkshopReport = {
      id,
      at: Date.now(),
      durationMs: Date.now() - startedAt,
      ok: false,
      checks,
      build
    }
    writeJson(reportPath(id), report)
    return report
  }

  push({
    id: 'pkg.build',
    title: 'Build output',
    status: 'pass',
    detail: `${build.files.length} files, ${Math.round(
      build.files.reduce((sum, f) => sum + f.size, 0) / 1024
    )}KB，${build.durationMs}ms`,
    durationMs: build.durationMs
  })

  // ── Entries ───────────────────────────────────────────────────────────────
  const entryFiles = [PLUGIN_MANIFEST_FILE, PLUGIN_MAIN_FILE, 'renderer.mjs']
  const missingEntries = entryFiles.filter(
    (file) =>
      !fs.existsSync(path.join(outDir, file)) || fs.statSync(path.join(outDir, file)).size === 0
  )
  push({
    id: 'pkg.entries',
    title: 'Entry files',
    status: missingEntries.length === 0 ? 'pass' : 'fail',
    fatal: true,
    detail:
      missingEntries.length === 0
        ? entryFiles
            .map((f) => `${f} ${Math.round(fs.statSync(path.join(outDir, f)).size / 1024)}KB`)
            .join('、')
        : `missing/empty file(s): ${missingEntries.join(', ')}`,
    hint:
      missingEntries.length > 0
        ? 'The renderer entry must be renderer/plugin.tsx (or .ts/.jsx/.js)'
        : undefined
  })

  // ── Identity (reserved ids / namespace occupancy) ─────────────────────────
  const identityProblems: string[] = []
  if (RESERVED_DRAFT_IDS.has(id))
    identityProblems.push(`'${id}' is a host-reserved plugin id (host UI bridge / system-level feature)`)
  if (host.usedNamespaces(id).includes(id)) {
    identityProblems.push(`channel namespace plugin:${id}: is already used by another plugin`)
  }
  push({
    id: 'pkg.identity',
    title: 'Plugin identity',
    status: identityProblems.length === 0 ? 'pass' : 'fail',
    fatal: true,
    detail:
      identityProblems.length === 0
        ? `id=${id}, namespace plugin:${id}: is available`
        : identityProblems.join('；'),
    hint:
      identityProblems.length > 0
        ? 'choose another draft id (reserved ids cannot be used)'
        : undefined
  })

  // ── Main-process host specifiers ──────────────────────────────────────────
  const mainSpecs = bundleMainSpecs(outDir)
  const hostMainKeys = new Set(host.hostMainKeys())
  // Legacy aliases still resolve at runtime (HOST_LEGACY in plugins/runtime.ts): packages that
  // already import `@langchain/**` must keep passing verification even though the generated
  // contract sheet no longer advertises them.
  const hostResolvableKeys = new Set([...hostMainKeys, ...(host.hostLegacyKeys?.() ?? [])])
  const builtins = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)])
  const missingMainHost = mainSpecs.filter(
    (spec) => spec.startsWith('@host/') && !hostMainKeys.has(spec)
  )
  const unresolvable = mainSpecs.filter((spec) => {
    if (spec.startsWith('@host/') || builtins.has(spec)) return false
    // Specifiers provided directly by the host runtime table (including legacy compatibility
    // aliases) need no npm resolution
    if (hostResolvableKeys.has(spec)) return false
    try {
      host.loader.resolve(spec)
      return false
    } catch {
      return true
    }
  })
  push({
    id: 'pkg.host-main',
    title: 'Main-process host dependencies',
    status: missingMainHost.length === 0 && unresolvable.length === 0 ? 'pass' : 'fail',
    fatal: missingMainHost.length > 0,
    detail:
      missingMainHost.length > 0
        ? `not in the host runtime table: ${missingMainHost.join(', ')}`
        : unresolvable.length > 0
          ? `not resolvable from the host app root: ${unresolvable.join(', ')}`
          : mainSpecs.length === 0
            ? 'no host modules are referenced'
            : `${mainSpecs.length}: ${mainSpecs.join(', ')}`,
    hint:
      missingMainHost.length > 0
        ? 'Add the module to the host runtime table in src/main/plugins/runtime.ts, or use an existing key (see WORKSHOP.md section 5)'
        : unresolvable.length > 0
          ? 'The host does not provide this dependency: use a module the host ships (electron / electron-log / zod/v4 / @host/main/ai/tools …)'
          : undefined
  })

  // ── Third-party dependencies (host reuse vs bundled copies; no duplicate instances) ──
  const depProblems: string[] = []
  const depNotes: string[] = []
  let declaredDeps: Record<string, string> = {}
  const draftPackageJson = path.join(draftDir(id), 'package.json')
  if (fs.existsSync(draftPackageJson)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(draftPackageJson, 'utf-8')) as {
        dependencies?: Record<string, unknown>
      }
      if (pkg?.dependencies && typeof pkg.dependencies === 'object') {
        declaredDeps = Object.fromEntries(
          Object.entries(pkg.dependencies).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        )
      }
    } catch {
      depProblems.push(
        'The draft package.json is not valid JSON; dependency declarations cannot be checked'
      )
    }
  }
  let dependencyReport: DependencyReport | null = null
  const dependencyReportFile = path.join(outDir, 'plugin-deps.json')
  if (fs.existsSync(dependencyReportFile)) {
    try {
      dependencyReport = JSON.parse(
        fs.readFileSync(dependencyReportFile, 'utf-8')
      ) as DependencyReport
    } catch {
      depProblems.push('Failed to parse the output plugin-deps.json (rebuild)')
    }
  }
  const depDecisions = dependencyReport
    ? [...dependencyReport.main, ...dependencyReport.renderer]
    : []
  const depDecisionByName = new Map(depDecisions.map((d) => [d.name, d]))
  for (const [name, range] of Object.entries(declaredDeps)) {
    const decision = depDecisionByName.get(name)
    if (!decision) {
      depProblems.push(
        `package.json declares '${name}'@${range}, but it did not take part in the build (run plugin_build again)`
      )
      continue
    }
    if (decision.source === 'host') {
      try {
        host.loader.resolve(name)
      } catch {
        depProblems.push(
          `Reused host dependency '${name}', but it no longer resolves from the host app root`
        )
      }
    }
    if (decision.source === 'plugin')
      depNotes.push(`${name}@${decision.version ?? '?'} (bundled into the output)`)
    if (decision.source === 'plugin-runtime') {
      depNotes.push(
        `${name}@${decision.version ?? '?'} (native; loaded from the output node_modules at runtime)`
      )
    }
  }
  if (Object.keys(declaredDeps).length === 0 && depDecisions.length === 0) {
    depNotes.push('No third-party dependencies (host capabilities only)')
  }
  for (const decision of depDecisions) {
    if (HOST_FORCED_PACKAGES.has(decision.name) && decision.source === 'plugin') {
      depProblems.push(
        `Host singleton '${decision.name}' was bundled by the plugin (build strategy violation)`
      )
    }
  }
  const depVersionsByName = new Map<string, Set<string>>()
  for (const decision of depDecisions) {
    if (!decision.version) continue
    if (decision.source === 'plugin-runtime') {
      // Native/runtime packages are kept external in main.cjs and copied to the output
      // node_modules: the copy must exist and match the reported version, otherwise the plugin
      // loads in acceptance (dist has no node_modules) but fails after installation or vice versa.
      const copiedManifest = path.join(
        outDir,
        'node_modules',
        ...decision.name.split('/'),
        'package.json'
      )
      if (!fs.existsSync(copiedManifest)) {
        depProblems.push(
          `Native dependency '${decision.name}' was not copied into the output node_modules (rebuild)`
        )
      } else {
        try {
          const copiedVersion = (
            JSON.parse(fs.readFileSync(copiedManifest, 'utf-8')) as { version?: unknown }
          ).version
          if (
            typeof copiedVersion === 'string' &&
            decision.version &&
            copiedVersion !== decision.version
          ) {
            depProblems.push(
              `Native dependency '${decision.name}' version mismatch: report ${decision.version}, output ${copiedVersion}`
            )
          }
        } catch {
          depProblems.push(
            `Cannot parse the output package.json of native dependency '${decision.name}'`
          )
        }
      }
    }
    const versions = depVersionsByName.get(decision.name) ?? new Set<string>()
    versions.add(decision.version)
    depVersionsByName.set(decision.name, versions)
  }
  for (const [name, versions] of depVersionsByName) {
    if (versions.size > 1) {
      depProblems.push(
        `'${name}' appears in multiple versions in the output: ${[...versions].join(' / ')} (duplicates are not allowed)`
      )
    }
  }
  push({
    id: 'pkg.deps',
    title: 'Plugin dependencies and deduplication',
    status: depProblems.length === 0 ? 'pass' : 'fail',
    fatal: depProblems.length > 0,
    detail:
      depProblems.length > 0
        ? depProblems.join('；')
        : depNotes.length > 0
          ? depNotes.join('、')
          : 'Host capabilities only, no third-party dependencies',
    hint:
      depProblems.length > 0
        ? 'Rule: reuse packages the host provides (never bundle a duplicate); for packages the host lacks, npm install in the plugin directory and rebuild; do not carry a version that conflicts with the host'
        : undefined
  })

  // ── Capability declarations: outbound network + removed inject keys ──────
  const networkUses = networkScan(outDir)
  const declaredNetwork = stringArrayOf(manifest?.permissions).includes('network')
  push({
    id: 'pkg.network',
    title: 'Network declaration',
    status: networkUses.length === 0 ? 'pass' : declaredNetwork ? 'pass' : 'warn',
    fatal: false,
    detail:
      networkUses.length === 0
        ? 'No network calls detected'
        : declaredNetwork
          ? `network is declared; detected: ${networkUses.join(', ')}`
          : `Network calls detected, but plugin.json does not declare "network": ${networkUses.join(', ')}`,
    hint:
      networkUses.length > 0 && !declaredNetwork
        ? 'Add "network" to plugin.json permissions; prefer ctx.net.fetch(...) (the host adds a timeout and an 8MiB response cap)'
        : undefined
  })

  const removedInjects = stringArrayOf(manifest?.inject).filter((key) =>
    REMOVED_INJECT_KEYS.includes(key)
  )
  push({
    id: 'pkg.inject',
    title: 'Injection points',
    status: removedInjects.length === 0 ? 'pass' : 'warn',
    fatal: false,
    detail:
      removedInjects.length === 0
        ? 'All inject points still exist'
        : `inject contains removed injection points: ${removedInjects.join(', ')}`,
    hint:
      removedInjects.length > 0
        ? 'menu / globalComponent / bottomBar were removed and have no replacement: the plugin no longer has a sidebar entry; open its page from "Plugin Repository" or the Ctrl/Cmd+K plugin search'
        : undefined
  })

  // ── Renderer host specifiers (host UI table) ──────────────────────────────
  const rendererSpecs = bundleRendererSpecs(outDir)
  // The `!` prefix marks bare specifiers the build left unrewritten (a builder bug): that is a
  // hard error, independent of whether the table knows them
  const leftover = rendererSpecs.filter((spec) => spec.startsWith('!'))
  const uiKeys = host.hostUiKeys()
  const bridgeKey = (spec: string): string => spec
  if (uiKeys === null) {
    push({
      id: 'pkg.host-ui',
      title: 'Renderer host dependencies',
      status: 'skip',
      detail:
        'The host UI table has not been reported yet (the renderer is not up): open the app UI once, then re-run acceptance to cover this check',
      hint: `the output references ${rendererSpecs.length} host key(s): ${rendererSpecs.join('、') || '(none)'}`
    })
  } else {
    const known = new Set(uiKeys)
    const missingUi = rendererSpecs.filter(
      (spec) => !spec.startsWith('!') && !known.has(bridgeKey(spec))
    )
    const problems = [
      ...(leftover.length > 0
        ? [`the output still has unrewritten host specifiers: ${leftover.join('、')}`]
        : []),
      ...(missingUi.length > 0
        ? [`not in the host UI table: ${missingUi.map(bridgeKey).join('、')}`]
        : [])
    ]
    push({
      id: 'pkg.host-ui',
      title: 'Renderer host dependencies',
      status: problems.length === 0 ? 'pass' : 'fail',
      fatal: true,
      detail:
        problems.length > 0
          ? problems.join('；')
          : rendererSpecs.length === 0
            ? 'no host modules are referenced'
            : `${rendererSpecs.length} keys: ${rendererSpecs.join(', ')}`,
      hint:
        missingUi.length > 0
          ? 'The host UI table (src/renderer/src/plugin-host/host-ui.ts) does not have these modules: use an existing key'
          : leftover.length > 0
            ? 'The builder missed a specifier rewrite (rewriteHostSpecifiersInBundle): report this to the host maintainers'
            : undefined
    })
  }

  // ── Relative specifiers in the output (a prerequisite for blob import) ─────
  const relativeSpecs = relativeSpecifiersInBundle(outDir)
  push({
    id: 'pkg.chunks',
    title: 'Chunk specifier absolutization',
    status: relativeSpecs.length === 0 ? 'pass' : 'fail',
    fatal: true,
    detail:
      relativeSpecs.length === 0
        ? 'no relative specifiers in the output'
        : `relative specifiers remain: ${relativeSpecs.join('、')}`,
    hint:
      relativeSpecs.length > 0 ? 'this is a builder problem (absolutizeChunkSpecifiers)' : undefined
  })

  // ── Main-process smoke ────────────────────────────────────────────────────
  const smokeResult = await runMainSmoke(id, outDir, draftRoot, host)
  push(smokeResult.check)

  // ── Live renderer probe ───────────────────────────────────────────────────
  let rendererProbe: WorkshopRendererProbe
  if (opts.probeRenderer === false || !host.probeRenderer) {
    rendererProbe = { status: 'skip', detail: 'Renderer probe was not enabled for this run' }
  } else {
    try {
      rendererProbe = await host.probeRenderer(id)
    } catch (err) {
      rendererProbe = { status: 'fail', detail: `Probe error: ${(err as Error).message}` }
    }
  }
  push({
    id: 'renderer.probe',
    title: 'Renderer load probe',
    status:
      rendererProbe.status === 'pass' ? 'pass' : rendererProbe.status === 'skip' ? 'skip' : 'fail',
    detail: rendererProbe.detail,
    hint:
      rendererProbe.status === 'fail'
        ? 'The renderer module must import + install successfully in the host environment: check @host/** references and top-level code'
        : undefined,
    durationMs: rendererProbe.durationMs
  })

  // ── Style coverage ────────────────────────────────────────────────────────
  const cssFile = path.join(outDir, 'plugin.css')
  const css = fs.existsSync(cssFile) ? fs.readFileSync(cssFile, 'utf-8') : ''
  const scanned = scanDraftCandidates(draftRoot)
  const missing = missingClasses(css, scanned.strict)
  push({
    id: 'style.coverage',
    title: 'Style coverage',
    status: missing.length === 0 ? 'pass' : 'fail',
    fatal: false,
    detail:
      scanned.strict.length === 0
        ? 'no class names are used (all inline styles)'
        : missing.length === 0
          ? `${scanned.strict.length} class name(s) all have rules (plugin.css ${Math.round(Buffer.byteLength(css) / 1024)}KB)`
          : `plugin.css is missing rules for ${missing.length} class name(s): ${missing.join('、')}`,
    hint:
      missing.length > 0
        ? "class names must be literals so Tailwind can scan them (a computed 'p-' + n is not scanned); alternatively change css to 'file' in workshop.json and write plugin.css by hand"
        : undefined
  })

  // ── Whether styles only apply to the plugin (global rules are dropped at runtime) ─────────
  const cssAudit = sanitizePluginCss(css)
  push({
    id: 'style.safety',
    title: 'Style scoping',
    status: cssAudit.dropped.length === 0 && cssAudit.imports.length === 0 ? 'pass' : 'warn',
    fatal: false,
    detail:
      cssAudit.dropped.length === 0 && cssAudit.imports.length === 0
        ? 'plugin.css has no global rules that affect the host'
        : `these rules would affect the host and are dropped at runtime: ${cssAudit.dropped.join('、') || '(none)'}` +
          (cssAudit.imports.length > 0
            ? `; ${cssAudit.imports.length} @import(s) are also removed`
            : ''),
    hint:
      cssAudit.dropped.length > 0 || cssAudit.imports.length > 0
        ? 'use your own class names (Tailwind utilities or prefixed classes) on the plugin DOM: html/body/#root/*/host shell class names and real declarations under :root are all dropped'
        : undefined
  })

  // ── Host-breaking calls (exit / abort / direct ipcMain) — fatal, fix before publishing ──
  const safetyFindings = safetyScan(outDir)
  push({
    id: 'safety.scan',
    title: 'Host safety',
    status: safetyFindings.length === 0 ? 'pass' : 'fail',
    fatal: true,
    detail:
      safetyFindings.length === 0
        ? 'no calls that break the host (process.exit / abort / direct ipcMain)'
        : safetyFindings.map((finding) => `${finding.label}（${finding.file}）`).join('、'),
    hint: safetyFindings[0]?.hint
  })

  // ── Layout and theme inspection (source level: these compile but break the UI) ──────────
  const layoutFindings = scanWorkshopLayouts(id)
  push({
    id: 'layout.scan',
    title: 'Layout and theme',
    // warn, not fail: these are "works but looks wrong / is wrong" issues; publishing is not
    // blocked, but the report must name them
    status: layoutFindings.length === 0 ? 'pass' : 'warn',
    fatal: false,
    detail:
      layoutFindings.length === 0
        ? 'no layout/theme anti-patterns found (full-page scrollbar / stacked tabs / dark: variant / modal without a max height)'
        : layoutFindings
            .map((finding) => `${finding.file}:${finding.line} ${finding.message}`)
            .join('；'),
    hint:
      layoutFindings.length > 0
        ? "fix each item by file:line; the full template's renderer/components/ui.tsx has ready-made correct patterns (PageShell / pageTabsProps / formModalProps / usePluginPalette)"
        : undefined
  })

  // ── Risk scan ─────────────────────────────────────────────────────────────
  const findings = riskScan(outDir)
  push({
    id: 'risk.scan',
    title: 'Dangerous API scan',
    status: findings.length === 0 ? 'pass' : 'warn',
    fatal: false,
    detail: findings.length === 0 ? 'no dangerous API hits' : findings.join('、'),
    hint:
      findings.length > 0
        ? 'a plugin has full main-process privileges: confirm these calls are necessary before publishing'
        : undefined
  })

  const ok = checks.every((c) => !(c.fatal && c.status === 'fail'))
  const report: WorkshopReport = {
    id,
    version: typeof manifest?.version === 'string' ? manifest.version : undefined,
    at: Date.now(),
    durationMs: Date.now() - startedAt,
    ok,
    // With skipBuild, use the fingerprint recorded in the output: the report can only speak for
    // this output, not for source changed afterwards
    sourceHash: build.sourceHash ?? meta?.sourceHash,
    checks,
    build,
    main: smokeResult.smoke,
    renderer: rendererProbe
  }
  if (meta) report.version = report.version ?? ''
  writeJson(reportPath(id), report)
  return report
}

/** Read a saved acceptance report (used by the panel) */
export function readReport(id: string): WorkshopReport | null {
  try {
    return JSON.parse(fs.readFileSync(reportPath(id), 'utf-8')) as WorkshopReport
  } catch {
    return null
  }
}

/** Probe status → check status (same mapping as in the acceptance battery) */
function probeCheckStatus(probe: WorkshopRendererProbe): WorkshopCheck['status'] {
  if (probe.status === 'pass') return 'pass'
  if (probe.status === 'skip') return 'skip'
  return 'fail'
}

/**
 * Write the **post-publish** renderer re-check result back into the latest acceptance report.
 *
 * Why it is worth writing back: before installation the probe can only SKIP because the
 * plugin is not installed/enabled yet, so the report always misses this item; the publish
 * flow verifies once in the real UI right after installing, and that conclusion is what the
 * user actually cares about. After writing back, the panel and later readers see "installed
 * and verified" instead of a stale SKIP.
 *
 * Returns null when no report exists (the user installed straight from the panel without
 * running acceptance); it never fabricates one.
 */
export function updateReportRenderer(
  id: string,
  probe: WorkshopRendererProbe
): WorkshopReport | null {
  const report = readReport(id)
  if (!report) return null
  report.renderer = probe
  const check = report.checks.find((item) => item.id === 'renderer.probe')
  if (check) {
    check.status = probeCheckStatus(probe)
    check.detail = probe.detail
    check.durationMs = probe.durationMs
    if (check.status === 'pass') check.hint = undefined
  }
  writeJson(reportPath(id), report)
  return report
}

/** Report → compact text for the model (tool return value; the panel uses structured data) */
export function formatReport(report: WorkshopReport): string {
  const tag: Record<WorkshopCheck['status'], string> = {
    pass: 'PASS',
    fail: 'FAIL',
    warn: 'WARN',
    skip: 'SKIP'
  }
  const failed = report.checks.filter((c) => c.status === 'fail')
  const lines: string[] = [
    `Plugin '${report.id}' acceptance ${report.ok ? 'passed' : 'failed'}: ` +
      `${report.checks.filter((c) => c.status === 'pass').length}/${report.checks.length} checks passed` +
      `${failed.length > 0 ? `, ${failed.length} check(s) failed` : ''} (${report.durationMs}ms)`
  ]
  for (const check of report.checks) {
    lines.push(
      `- [${tag[check.status]}] ${check.id} ${check.title}${check.detail ? `: ${check.detail}` : ''}`
    )
    if (check.hint && check.status !== 'pass') lines.push(`  Hint: ${check.hint}`)
  }
  if (report.main && report.main.channels.length > 0) {
    lines.push(`Main-process channels: ${report.main.channels.join('、')}`)
  }
  if (report.renderer?.registrations?.length) {
    lines.push(`Renderer registrations: ${report.renderer.registrations.join('、')}`)
  }
  return lines.join('\n')
}

/** Number of draft files (shows the size in the tool summary) */
export function draftFileCount(id: string): number {
  return listDraftFiles(id).length
}
