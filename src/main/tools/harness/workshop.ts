import { tool, type StructuredToolInterface } from '../../ai/tools'
import { createHash } from 'node:crypto'
import * as z from 'zod/v4'
import type { ToolInfo } from '../../plugins/tool-contract'
import { TEMPLATE_INFOS } from '../../workshop/templates'
import {
  build,
  buildStale,
  createDraftFromTemplate,
  disable,
  dirOf,
  draftDetail,
  draftSummary,
  enable,
  exportZip,
  lastReport,
  listDraftSummaries,
  metaOf,
  publish,
  publishGate,
  readFile,
  removeDraft,
  removeFile,
  unpublish,
  verify,
  workshopState,
  writeFile
} from '../../workshop/service'
import { formatReport } from '../../workshop/verify'
import {
  clearActiveWorkspaceIfRemoved,
  clearRememberedPluginContent
} from '../../workshop/active-workspace'
import type {
  WorkshopBuildInfo,
  WorkshopRendererProbe,
  WorkshopReport
} from '../../../shared/harness/workshop'

/**
 * The plugin workshop's AI tools (4 of them) — the "chat with the assistant and build the plugin"
 * pipeline.
 *
 * The tools are deliberately split by the **four workflow steps** instead of squeezing a dozen
 * actions into one tool:
 *
 * | Tool | Semantics |
 * |------|-----------|
 * | `plugin_draft` | Draft and files (create / list / tree / read / write / remove) |
 * | `plugin_build` | Build + static health check (host specifiers, third-party deps, syntax) |
 * | `plugin_verify` | Automated acceptance (build + full check battery: real-load smoke / style scoping / host safety) |
 * | `plugin_publish` | Install into the app and enable / re-enable / disable / uninstall / export zip |
 *
 * This way the model gets **diagnostics for that step** at every stage: a build failure reports
 * esbuild's file:line:column, and an acceptance failure reports per-item PASS/FAIL plus "how to
 * fix it". Merging the four steps into one action would leave the model with a pile of mixed
 * errors and make fixing a guessing game.
 *
 * Ownership: the workshop is the harness's own capability (a second "authoring target" outside
 * the virtual workspace), so it goes through the **local tool** registry in `tools/builders.ts`,
 * not the `harness.tool` contribution point (which is the entry for other plugins to contribute
 * tools).
 *
 * Mount timing (user requirement 2026-09-29 "don't require selecting tools here before they are
 * registered"): these 4 are **mode tools**, absent from the "Settings -> Assistant -> Default
 * tools" picklist and never enabled by user checkboxes — they are mounted automatically from the
 * turn that switches to **plugin mode** (detection = the session's memory scope is
 * `plugin:<id>`; implemented in `shared/mcp.ts`'s PLUGIN_MODE_TOOL_NAMES and the two places in
 * `ipc/harness.ts` that assemble tools by `pluginMode`).
 *
 * Also part of plugin mode is the plugin center's `plugin_release` (publish a version; see
 * `tools/harness/lattice.ts`): that one is "publish the version to the plugin center", as opposed
 * to this file's `plugin_publish` (install into the local app), and it is mounted only when
 * **signed in** (`LATTICE_MODE_TOOL_NAMES` + `signedIn` in `effectiveMainAgentTools`).
 */

/** Fallback metadata for the settings-page dropdown (main/i18n overrides it by UI language when actually sent) */
export const workshopToolInfos: ToolInfo[] = [
  {
    name: 'plugin_draft',
    label: 'Plugin draft',
    description: 'Create a plugin draft and read or write its files',
    icon: 'RiFileEditLine',
    color: '#722ed1'
  },
  {
    name: 'plugin_build',
    label: 'Build plugin',
    description: 'Build the draft into an installable package and run static checks',
    icon: 'RiHammerLine',
    color: '#fa8c16'
  },
  {
    name: 'plugin_verify',
    label: 'Verify plugin',
    description:
      'Run the acceptance battery (including a real load smoke test) to confirm the plugin works',
    icon: 'RiShieldCheckLine',
    color: '#13c2c2'
  },
  {
    name: 'plugin_publish',
    label: 'Publish plugin',
    description:
      'Install the plugin into the app and enable / re-enable / disable / uninstall / export it',
    icon: 'RiUploadCloud2Line',
    color: '#52c41a'
  }
]

/** Unified reply when the workshop is not wired up (no throw: throwing would crash the whole turn and leave the model no actionable next step) */
function notReady(): string | null {
  const state = workshopState()
  if (state.ready) return null
  return (
    'The plugin workshop is unavailable: the host has not injected the workshop root directory (the AI assistant plugin may have just been disabled/reloaded). ' +
    'Ask the user to confirm that "AI Assistant" is enabled in Settings → Plugins and retry.'
  )
}

/** Draft summary -> a single line of text */
function draftLine(item: ReturnType<typeof draftSummary>): string {
  const flags: string[] = [item.template, `v${item.version}`]
  if (item.built) flags.push('built')
  if (item.installed) flags.push(item.enabled ? 'installed · enabled' : 'installed · disabled')
  if (item.lastReport) {
    flags.push(
      item.lastReport.ok
        ? 'verification passed'
        : `verification failed (${item.lastReport.failed}/${item.lastReport.total} checks)`
    )
  }
  return `- ${item.id} (${item.title}) [${flags.join(', ')}] ${item.fileCount} files`
}

/** Build result -> text for the model */
function buildText(info: WorkshopBuildInfo): string {
  if (!info.ok) {
    return (
      `Build failed (${info.durationMs}ms):\n` +
      info.errors.map((e) => `- ${e}`).join('\n') +
      '\nNext: fix the file:line:column locations above; the host specifier list is in the draft WORKSHOP.md.'
    )
  }
  const totalKb = Math.round(info.files.reduce((sum, f) => sum + f.size, 0) / 1024)
  const lines = [
    `Build succeeded (${info.durationMs}ms): ${info.files.length} files / ${totalKb}KB`,
    `Output: ${info.files.map((f) => `${f.path} ${Math.round(f.size / 1024)}KB`).join(', ')}`
  ]
  if (info.css) {
    lines.push(
      `CSS: ${info.css.mode} mode, ${info.css.candidates} candidates, plugin.css ${info.css.bytes}B` +
        (info.css.missing.length > 0 ? `; missing rules: ${info.css.missing.join(', ')}` : '')
    )
  }
  if (info.warnings.length > 0)
    lines.push('Warnings:\n' + info.warnings.map((w) => `- ${w}`).join('\n'))
  lines.push(
    'Next: run plugin_verify (including the real load smoke test); once it passes, run plugin_publish to install the plugin.'
  )
  return lines.join('\n')
}

/** After publishing: when the plugin contributes AI tools, remind the user to enable them */
function contributionHint(report: WorkshopReport | null): string {
  const tools = (report?.main?.contributions ?? [])
    .filter((c) => c.key === 'harness.tool')
    .flatMap((c) => c.labels)
  if (tools.length === 0) return ''
  return (
    `\nThis plugin contributes AI tools: ${tools.join(', ')}. ` +
    `The user must tick them in Settings → Agents → Tools before the next turn can call them.`
  )
}

/** Renderer probe result -> one readable conclusion (used by both install and verify replies) */
function probeLine(probe: WorkshopRendererProbe): string {
  const registrations =
    probe.registrations && probe.registrations.length > 0
      ? ` (registrations: ${probe.registrations.join(', ')})`
      : ''
  if (probe.status === 'pass') return `Renderer probe: passed${registrations}`
  if (probe.status === 'skip') {
    return `Renderer probe: skipped (${probe.detail ?? 'no UI is available now'}) — open the UI and re-run verification to cover it`
  }
  return `Renderer probe: failed (${probe.detail ?? 'unknown reason'})`
}

// ============================================================================
// plugin_draft
// ============================================================================

const createDraftTool = (): StructuredToolInterface =>
  tool(
    async (input: {
      action: 'create' | 'list' | 'tree' | 'read' | 'write' | 'remove-file' | 'remove'
      id?: string
      path?: string
      content?: string
      title?: string
      template?: string
      description?: string
      overwrite?: boolean
      css?: string
    }): Promise<string> => {
      const missing = notReady()
      if (missing) return missing
      try {
        switch (input.action) {
          case 'create': {
            if (!input.id) return 'Missing id (plugin id, lower-case kebab, e.g. pomodoro-timer)'
            const result = createDraftFromTemplate({
              id: input.id,
              title: input.title,
              // Defaults to full: a single skeleton already includes the page + settings page +
              // AI tool (user requirement: "by default include everything")
              template: (input.template as never) ?? 'full',
              description: input.description,
              css: input.css as never,
              overwrite: input.overwrite
            })
            return (
              `${result.overwritten ? 'Recreated from the template' : 'Created'} draft '${result.meta.id}' (template ${result.meta.template})\n` +
              `Directory: ${result.dir}\n` +
              (result.backupDir ? `Previous draft backed up to: ${result.backupDir}\n` : '') +
              `Files: ${result.files.join(', ')}\n` +
              `Next: read WORKSHOP.md for the contract → delete the skeleton parts you do not need → plugin_build.\n` +
              `Tip: the default 'full' template already wires the page / settings page / AI tools / event push / uninstall cleanup; ` +
              `deleting from it is more reliable than assembling from scratch — do not rewrite the whole skeleton.`
            )
          }
          case 'list': {
            const items = listDraftSummaries()
            if (items.length === 0) {
              return `No drafts in the workshop yet. Available templates: ${TEMPLATE_INFOS.map((t) => `${t.template} (${t.label}: ${t.description})`).join('; ')}`
            }
            return `The workshop has ${items.length} draft(s):\n${items.map(draftLine).join('\n')}`
          }
          case 'tree': {
            if (!input.id) return 'Missing id'
            const detail = draftDetail(input.id)
            return (
              `Draft '${input.id}': ${detail.files.length} files\n` +
              detail.files.map((f) => `- ${f.path} (${f.size}B)`).join('\n') +
              `\nDirectory: ${detail.dir}\nCSS mode: ${detail.css}`
            )
          }
          case 'read': {
            if (!input.id || !input.path) return 'Missing id or path'
            return readFile(input.id, input.path)
          }
          case 'write': {
            if (!input.id || !input.path) return 'Missing id or path'
            if (typeof input.content !== 'string') return 'Missing content'
            const file = writeFile(input.id, input.path, input.content)
            // Include a content digest: different content with the same path and size is still
            // recognized as progress by the anti-loop guard
            const contentDigest = createHash('sha1')
              .update(input.content, 'utf-8')
              .digest('hex')
              .slice(0, 8)
            return (
              `Wrote ${input.id}/${file.path} (${file.size}B, sha ${contentDigest}). ` +
              `Next: plugin_build → plugin_verify. Re-verify after every source change — ` +
              `the publish gate checks the source fingerprint, so rebuilding alone does not count.`
            )
          }
          case 'remove-file': {
            if (!input.id || !input.path) return 'Missing id or path'
            removeFile(input.id, input.path)
            return `Removed ${input.id}/${input.path}`
          }
          case 'remove': {
            if (!input.id) return 'Missing id'
            let removedDir = ''
            try {
              removedDir = dirOf(input.id)
            } catch {
              // No plugins path configured: the delete itself fails with a readable error
            }
            removeDraft(input.id)
            if (removedDir) clearActiveWorkspaceIfRemoved(removedDir)
            clearRememberedPluginContent(input.id)
            return `Removed draft '${input.id}' (its source directory, build output and verification report; the installed plugin itself is unaffected — use plugin_publish uninstall if needed)`
          }
          default:
            return `Unknown action: ${String(input.action)}`
        }
      } catch (err) {
        return `plugin_draft failed: ${(err as Error).message}`
      }
    },
    {
      name: 'plugin_draft',
      description:
        'Author a plugin draft inside the app plugin workshop.\n' +
        '  Commands:\n' +
        '    create - Create a draft; requires id (lowercase kebab), optional title, template (defaults to full = page + settings page + AI tool + events + purge), description, overwrite\n' +
        '    list - List drafts with their build/install/verify status\n' +
        '    tree - List files of a draft; requires id\n' +
        '    read - Read a draft file; requires id, path (e.g. renderer/plugin.tsx)\n' +
        '    write - Create or overwrite a draft file; requires id, path, content (full file text)\n' +
        '    remove-file - Delete one draft file; requires id, path\n' +
        '    remove - Delete the whole draft (its folder under the configured plugins path included); requires id\n' +
        '  Drafts live under a plugins folder the USER configures (no default): if create/list reports that no ' +
        'plugins path is configured, ask the user to pick one in Settings -> Assistant -> Plugin Workshop.\n' +
        '  A draft is a real plugin source tree: plugin.json + main/index.ts + renderer/plugin.tsx.\n' +
        '  Every draft ships a WORKSHOP.md with the exact host contract (mount points, host module keys, smoke cases) - read it before writing code.\n' +
        '  After every source edit, run plugin_build, then plugin_verify, then plugin_publish install. ' +
        'The publish gate compares a source fingerprint: a report produced before your latest edit is not reusable, ' +
        'and rebuilding without re-verifying is not enough.',
      schema: z.object({
        action: z
          .enum(['create', 'list', 'tree', 'read', 'write', 'remove-file', 'remove'])
          .describe('Action to run'),
        id: z
          .string()
          .optional()
          .describe('Plugin id (lower-case kebab = directory name = plugin.json.id)'),
        path: z
          .string()
          .optional()
          .describe('Relative path inside the draft, e.g. renderer/plugin.tsx'),
        content: z.string().optional().describe('Full file content when writing'),
        title: z.string().optional().describe('Display name (used by create)'),
        template: z
          .enum(['full', 'page', 'panel', 'tool', 'minimal'])
          .optional()
          .describe(
            "Skeleton kind; defaults to 'full' (page + settings page + AI tool + events + purge). " +
              'Narrow ones: page / panel / tool / minimal'
          ),
        description: z.string().optional().describe('Plugin description (stored in plugin.json)'),
        overwrite: z
          .boolean()
          .optional()
          .describe('Whether create overwrites an existing draft (default false)'),
        css: z
          .enum(['auto', 'file', 'off'])
          .optional()
          .describe(
            'CSS mode: auto = the workshop generates Tailwind / file = use the draft plugin.css / off = no stylesheet'
          )
      })
    }
  )

// ============================================================================
// plugin_build
// ============================================================================

const buildTool = (): StructuredToolInterface =>
  tool(
    async (input: { id: string; dev?: boolean }): Promise<string> => {
      const missing = notReady()
      if (missing) return missing
      try {
        const info = await build(input.id, { dev: input.dev })
        return buildText(info)
      } catch (err) {
        // buildDraft itself does not throw; this catches surprises such as metadata rewrite or
        // file I/O
        return `plugin_build failed: ${(err as Error).message}`
      }
    },
    {
      name: 'plugin_build',
      description:
        'Build a plugin draft into an installable package (plugin.json + main.cjs + renderer.mjs + chunks + plugin.css) ' +
        'and statically audit it: manifest, host module keys, third-party imports, relative chunk specifiers, CSS coverage.\n' +
        'Use it after every source edit; it returns esbuild diagnostics with file:line:column.',
      schema: z.object({
        id: z.string().describe('Plugin id'),
        dev: z
          .boolean()
          .optional()
          .describe('dev mode: no minification + inline sourcemap (default false)')
      })
    }
  )

// ============================================================================
// plugin_verify
// ============================================================================

const verifyTool = (): StructuredToolInterface =>
  tool(
    async (input: { id: string; probe?: boolean }): Promise<string> => {
      const missing = notReady()
      if (missing) return missing
      let report: WorkshopReport
      try {
        report = await verify(input.id, { probeRenderer: input.probe })
      } catch (err) {
        // File/permission/host surprises during verification: give the model a readable reason
        // instead of turning the whole tool call into a framework error
        return `plugin_verify failed: ${(err as Error).message}`
      }
      const text = [formatReport(report)]
      if (!report.ok) {
        text.push(
          'Verification failed: fix the code following the FAIL items above, then run plugin_verify again.'
        )
      } else {
        text.push(
          'Verification passed: run plugin_publish install to install and enable it in the app.'
        )
        // The pre-install probe can only SKIP (the plugin is not installed yet); make sure the
        // model/user knows this item was not missed
        if (report.renderer && report.renderer.status !== 'pass') {
          text.push(
            `Note: ${probeLine(report.renderer)}. Publishing re-verifies on the real UI, ` +
              `and a failure rolls the install back automatically — so SKIP here does not block installation.`
          )
        }
      }
      const stale = buildStale(input.id)
      if (stale) {
        text.push(
          'Warning: the output is older than the source (the source changed during verification); run plugin_verify again before publishing.'
        )
      }
      return text.join('\n')
    },
    {
      name: 'plugin_verify',
      description:
        'Run the automated acceptance battery on a plugin draft: rebuild, then check manifest, entry files, plugin identity, ' +
        'host runtime/UI contract, chunk specifiers, real main-process smoke (loads main.cjs and drives install(ctx), plus the ' +
        "draft's own workshop.smoke.mjs cases and cleanup), renderer load probe, CSS coverage/scope and host-safety " +
        '(process.exit / process.abort / direct ipcMain are fatal).\n' +
        'This is how you guarantee the plugin actually works without breaking the host - always run it before plugin_publish.',
      schema: z.object({
        id: z.string().describe('Plugin id'),
        probe: z
          .boolean()
          .optional()
          .describe(
            'Whether to run the live renderer probe (default yes; shows SKIP when no UI is available)'
          )
      })
    }
  )

// ============================================================================
// plugin_publish
// ============================================================================

const publishTool = (): StructuredToolInterface =>
  tool(
    async (input: {
      id: string
      action: 'install' | 'enable' | 'disable' | 'uninstall' | 'export'
    }): Promise<string> => {
      const missing = notReady()
      if (missing) return missing
      try {
        switch (input.action) {
          case 'install': {
            // The gate only checks that all three pieces of evidence match the **current sources**:
            // verification passed + report fingerprint + artifact fingerprint. The specific reason
            // (not verified / verification failed / sources edited after verification / stale
            // artifact) is given by the service as actionable text.
            const gate = publishGate(input.id)
            if (!gate.ready) return gate.detail
            const result = await publish(input.id)
            const lines = [
              `${result.upgraded ? 'Upgraded and enabled' : 'Installed and enabled'} plugin '${result.id}' v${result.version} (${result.files} files)`,
              `Installed to: ${result.dest}`
            ]
            if (result.rendererProbe) {
              lines.push(probeLine(result.rendererProbe))
              // The publish flow re-checks in the real UI right after installing; the conclusion has
              // been written back to the latest verification report
              if (result.rendererProbe.status !== 'fail') {
                lines.push(
                  'The latest verification report was updated with the post-publish re-check (renderer.probe).'
                )
              }
            }
            if (!result.enabled) {
              lines.push(
                'Warning: installed, but the enabled state did not take effect — ask the user to enable it in Settings → Plugins and check the [Plugins] lines in the main log.'
              )
            }
            lines.push(
              'Its menu/settings page should appear immediately; if not, ask the user to check the [Plugins] lines in the main log.'
            )
            return lines.join('\n') + contributionHint(lastReport(input.id))
          }
          case 'enable': {
            const result = await enable(input.id)
            const lines = [`Enabled plugin '${result.id}'`]
            if (result.rendererProbe) lines.push(probeLine(result.rendererProbe))
            if (!result.enabled) {
              lines.push(
                'Warning: the enabled state did not take effect — check the [Plugins] lines in the main log.'
              )
            } else {
              lines.push('Its menu/settings page should appear immediately.')
            }
            return lines.join('\n')
          }
          case 'disable':
            disable(input.id)
            return `Disabled plugin '${input.id}' (files and data are kept; re-enable with plugin_publish enable or the panel toggle)`
          case 'uninstall':
            unpublish(input.id)
            return `Uninstalled plugin '${input.id}' (plugin code removed; data untouched)`
          case 'export': {
            const result = await exportZip(input.id)
            return `Exported ${result.files.length} files to: ${result.file} (${Math.round(result.bytes / 1024)}KB). The user can install the zip on another machine via Settings → Plugins → "Install from local".`
          }
          default:
            return `Unknown action: ${String(input.action)}`
        }
      } catch (err) {
        return `plugin_publish failed: ${(err as Error).message}`
      }
    },
    {
      name: 'plugin_publish',
      description:
        'Publish a verified plugin draft into the running app, or manage an already published one.\n' +
        '  install - Install (or upgrade) the built package into userData/plugins/<id>, enable it immediately, then re-check ' +
        'the renderer in the real UI (rolls back automatically if that fails). Refused unless the latest verification passed ' +
        'AND both the verification report and the built package were made from the current sources; when refused, follow the ' +
        'stated reason (usually plugin_verify again) instead of retrying the same install call\n' +
        '  enable - Turn an already installed plugin back on and re-check it in the real UI (auto-disables it again if that fails)\n' +
        '  disable - Turn the plugin off but keep its files and data\n' +
        '  uninstall - Remove the plugin code (data is kept)\n' +
        '  export - Write a distributable zip of the built package',
      schema: z.object({
        id: z.string().describe('Plugin id'),
        action: z
          .enum(['install', 'enable', 'disable', 'uninstall', 'export'])
          .describe('Action to run')
      })
    }
  )

/** The four tools (the local tool table in `tools/builders.ts` looks them up by name) */
export const workshopToolBuilders: Record<string, () => StructuredToolInterface> = {
  plugin_draft: createDraftTool,
  plugin_build: buildTool,
  plugin_verify: verifyTool,
  plugin_publish: publishTool
}

/** Template name from the draft metadata (used in tool replies) */
export function draftTemplateOf(id: string): string {
  return metaOf(id)?.template ?? 'minimal'
}
