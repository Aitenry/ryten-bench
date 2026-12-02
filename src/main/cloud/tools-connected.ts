/**
 * Connected edition of the cloud tool seam.
 *
 * Kept in its own module (instead of re-exporting from `connected.ts`) on purpose: the tool
 * registry imports this file during module evaluation, and `connected.ts` pulls in the whole
 * account/IPC/profile graph, which transitively imports the registry again. That cycle left
 * `cloudToolInfos` uninitialised and crashed startup with "cloudToolInfos is not iterable".
 * This module depends only on the tool definitions themselves, so the cycle cannot form.
 */
import type { StructuredToolInterface } from '../ai/tools'
import type { ToolInfo } from '../plugins/tool-contract'
import { latticeToolBuilders, latticeToolInfos } from '../tools/harness/lattice'

export const cloudToolBuilders: Record<string, () => StructuredToolInterface> = latticeToolBuilders
export const cloudToolInfos: ToolInfo[] = latticeToolInfos
