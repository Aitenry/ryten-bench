/**
 * Pristine edition of the cloud tool seam: no account tools exist without the cloud runtime.
 */
import type { StructuredToolInterface } from '../ai/tools'
import type { ToolInfo } from '../plugins/tool-contract'

export const cloudToolBuilders: Record<string, () => StructuredToolInterface> = {}
export const cloudToolInfos: ToolInfo[] = []
