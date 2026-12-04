import { registerIpcHandlers } from '../ipc/register'
import {
  registerBuiltinHarnessTools,
  unregisterBuiltinHarnessTools
} from '../tools/harness/builders'
import { todoIpcHandlers } from '../ipc/notes/todo'
import { documentIpcHandlers } from '../ipc/notes/document'
import { wikiIpcHandlers } from '../ipc/notes/wiki'
import { nodePositionIpcHandlers } from '../ipc/notes/node-position'
import { graphIpcHandlers } from '../ipc/notes/graph'
import { embeddingIpcHandlers } from '../ipc/notes/embedding'
import { startEmbeddingIndexer, stopEmbeddingIndexer } from '../search/indexer'
import { notesToolContributions } from '../tools/notes'

/**
 * Main-process assembly for the library (system-level feature, no longer a plugin).
 *
 * - **Channel table**: 5 domains (todo / document / wiki / node-position / graph), one file per
 *   domain, all channel names prefixed with `notes:*`;
 * - **AI tools**: `materials-tools` (materials organization) is a single selectable entry that
 *   expands into the document tools (`materials_docs_search` / `_read` / `_write` / `_edit`), the
 *   to-do tools with the same granularity (`materials_todos_search` / `_read` / `_write` / `_edit`),
 *   and `materials_wikis` / `materials_graph` (implementation in `tools/notes/**`); they are
 *   registered in the harness tool registry so the model can read and write the library. They use
 *   the same `harness.tool` consumption point as third-party plugins, but come from a built-in
 *   source compiled into the app;
 * - **Graph events**: `notes:graph-build-{progress,complete,error}` are broadcast by the main
 *   process and subscribed to by the renderer's `BuildProgressProvider`; the preload system
 *   bridge allows the channel prefix.
 */
let disposers: Array<() => void> = []
let started = false

export function startNotes(): void {
  if (started) return
  started = true

  disposers = [
    registerIpcHandlers(todoIpcHandlers),
    registerIpcHandlers(documentIpcHandlers),
    registerIpcHandlers(wikiIpcHandlers),
    registerIpcHandlers(nodePositionIpcHandlers),
    registerIpcHandlers(graphIpcHandlers),
    registerIpcHandlers(embeddingIpcHandlers)
  ]

  registerBuiltinHarnessTools(notesToolContributions)
  // Low-priority semantic-index backfill; a no-op unless an embedding model is configured.
  startEmbeddingIndexer()
}

export function stopNotes(): void {
  if (!started) return
  started = false
  stopEmbeddingIndexer()
  unregisterBuiltinHarnessTools(notesToolContributions)
  for (const dispose of disposers.reverse()) {
    try {
      dispose()
    } catch {
      // Ignored: no throwing on the shutdown path
    }
  }
  disposers = []
}
