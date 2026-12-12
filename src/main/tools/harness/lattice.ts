import { tool, type StructuredToolInterface } from '../../ai/tools'
import * as z from 'zod/v4'
import type { ToolInfo } from '../../plugins/tool-contract'

/**
 * AI tool for the plugin center (Lattice): **release a version**.
 *
 * Division of labor with the four workshop tools:
 * - `plugin_build` / `plugin_verify` / `plugin_publish` all run locally — build the artifact, run
 *   verification, install it into the current app;
 * - `plugin_release` is the final, **outward-facing** step: package the current plugin (install
 *   package + source package) and publish it to the plugin center, so other users can install it.
 *
 * Why it is attached to plugin mode: only a plugin session has an unambiguous "plugin currently
 * being edited", and people usually go from "it works" to "let me publish a version"; they
 * should not have to switch to the plugin detail page and type the version number by hand.
 *
 * **Registered only when signed in**: the tool names for the round are decided by
 * `effectiveMainAgentTools(…, { signedIn })` in `shared/mcp.ts` (the main process reads the
 * sign-in state via `hasLatticeSession()`); when signed out, plugin mode does not attach this
 * tool at all — otherwise the model would call a tool that is guaranteed to return 401 and might
 * mistake "not signed in" for "publishing failed". The tool checks sign-in once more internally
 * so that an instance constructed elsewhere cannot bypass that layer.
 *
 * Publishing **does not change the local install**: installing into the current app is still
 * `plugin_publish install`.
 */
export const latticeToolInfos: ToolInfo[] = [
  {
    name: 'plugin_release',
    label: 'Release version',
    description: 'Publish a new version of a plugin to the plugin hub (sign-in required)',
    icon: 'RiSendPlaneLine',
    color: '#2f54eb'
  }
]

const releaseTool = (): StructuredToolInterface =>
  tool(
    async (input: {
      id: string
      version: string
      changelog?: string
      sourceDir?: string
    }): Promise<string> => {
      // Wrap the whole body: a thrown tool error turns the entire turn into a framework error,
      // and the model gets no actionable next step.
      // Sign-in: the registration layer already filtered by sign-in state; this is a fallback
      // (an instance constructed directly / signing out while a release is in progress).
      try {
        const { hasLatticeSession } = await import('../../lattice/session')
        if (!hasLatticeSession()) {
          return 'plugin_release failed: not signed in to the plugin hub. Ask the user to sign in to the plugin hub before publishing a version.'
        }
        const { republishLatticePlugin } = await import('../../lattice/hub')
        const changelog = input.changelog?.trim()
        const sourceDir = input.sourceDir?.trim()
        const result = await republishLatticePlugin({
          pluginId: input.id,
          version: input.version,
          ...(changelog ? { changelog } : {}),
          ...(sourceDir ? { sourceDir } : {})
        })
        if (!result.ok) return `plugin_release failed: ${result.error}`
        const lines = [
          result.status === 'review'
            ? `Submitted ${result.plugin_id}@${result.version} to the plugin hub and it is waiting for administrator review (other users can install it only after approval).`
            : `Published ${result.plugin_id}@${result.version} to the plugin hub; other users can now see and install it in the plugin hub.`
        ]
        if (result.sourcePath) {
          lines.push(
            `The source package was uploaded together with the version (source directory: ${result.sourcePath}).`
          )
        }
        lines.push(
          'The version in the local source plugin.json is synced to the version just published (unchanged when the source directory has no plugin.json). ' +
            'To install this version into the **current** app, still use plugin_publish install.'
        )
        return lines.join('\n')
      } catch (err) {
        return `plugin_release failed: ${(err as Error).message}`
      }
    },
    {
      name: 'plugin_release',
      description:
        'Publish a new version of a plugin to the plugin center (the hub), so that other users can install it. ' +
        'This is the external counterpart of plugin_publish, which only installs the plugin into the local app.\n' +
        'Requires the user to be signed in to the plugin center. The version must be semver and higher than the latest ' +
        'published version; the same version cannot be published twice with different content (409 -> bump the version). ' +
        'The install package and the source package are uploaded together; the workshop draft is rebuilt first when its ' +
        'build output is missing or stale. The platform may accept the version into review instead of publishing it live.\n' +
        'Only call this when the user explicitly asked to publish a version, and use exactly the version they asked for - ' +
        'never invent or bump a version on your own. Run plugin_verify first: do not release a build that failed verification.',
      schema: z.object({
        id: z.string().describe('Plugin id'),
        version: z
          .string()
          .describe(
            'Version to publish (semver, must be higher than the current latest version in the plugin hub, e.g. 1.4.2). ' +
              'Use the version the user confirmed; do not guess'
          ),
        changelog: z
          .string()
          .optional()
          .describe(
            'Changelog (optional; when omitted, the changelog from plugin.json is used, and if there is none, "Publish vX")'
          ),
        sourceDir: z
          .string()
          .optional()
          .describe(
            'Source directory (optional; by default the workshop draft/source cache is looked up by plugin id)'
          )
      })
    }
  )

/** Plugin center tools (looked up by name from the local tool table in `tools/builders.ts`) */
export const latticeToolBuilders: Record<string, () => StructuredToolInterface> = {
  plugin_release: releaseTool
}
