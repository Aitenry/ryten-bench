import type { BaseNotification } from '@renderer/types/notification'
import type { GraphScope } from '../../../../shared/notes/types'

/**
 * Context and state types for graph build progress (notes plugin).
 */

/** Notification click "jump to graph": event name within the shell (dispatched/listened inside the plugin so core need not know plugin semantics) */
export const OPEN_LIBRARY_GRAPH_EVENT = 'open-library-graph'

/** Stable key for one graph scope (`libraryId:folderId|root`). */
export function graphScopeKey(scope: GraphScope): string {
  return `${scope.libraryId}:${scope.folderId ?? 'root'}`
}

export interface BuildProgressContextType {
  /** Status of all current builds (including completed/minimized; consumers filter as needed) */
  builds: BuildProgressState[]
  startBuild: (scope: GraphScope, title: string) => void
  restoreBuild: (scopeKey: string) => void
  /** Minimize the progress modal (only sets minimized, does not delete state) */
  minimizeBuild: (scopeKey: string) => void
  navigateToGraph: (scope: GraphScope) => void
  subscribeToRefresh: (scope: GraphScope, callback: () => void) => () => void
}

export interface BuildProgressState {
  scope: GraphScope
  scopeKey: string
  title: string
  phase: string
  phaseLabel: string
  phaseProgress: number
  overallProgress: number
  processedDocs: number
  totalDocs: number
  processedChunks: number
  totalChunks: number
  entityCount: number
  relationCount: number
  message: string
  minimized: boolean
  completed: boolean
}

export interface BuildProgressNotification extends BaseNotification {
  type: 'build_progress'
  scope: GraphScope
  scopeKey: string
  title: string
  phaseLabel: string
  phaseProgress: number
  overallProgress: number
  entityCount: number
  relationCount: number
  message: string
  completed: boolean
  minimized: boolean
}
