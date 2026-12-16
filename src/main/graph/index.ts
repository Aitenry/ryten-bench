import { BaseChatModel } from '../ai/chat-model'
import { GraphData } from '../database/mapper/notes/graph'
import type { BuildConfig, ProgressCallback } from './types'
import type { GraphScope } from '../../shared/notes/types'
import {
  createCachedInvoke,
  type PersistentPromptCache,
  type ServiceContext
} from './service/llm-invoke'
import { buildGraph as buildGraphFn } from './service/build-graph'
import { appendDocs as appendDocsFn } from './service/append-docs'
import {
  deleteCachedGraphResponse,
  getCachedGraphResponse,
  putCachedGraphResponse
} from '../database/mapper/notes/graph-cache'

export class KnowledgeGraphService {
  private ctx: ServiceContext

  constructor(model: BaseChatModel) {
    const cache = new Map<string, string>()
    const modelKey = `${model.provider}:${model.model}`
    // Persistent extraction cache: rebuilding an unchanged document replays the stored responses
    // instead of paying for the same model calls again. The adapter is failure-tolerant.
    const persistent: PersistentPromptCache = {
      get: (key) => getCachedGraphResponse(key),
      set: (key, value) => putCachedGraphResponse(key, modelKey, value),
      delete: (key) => deleteCachedGraphResponse(key)
    }
    this.ctx = {
      model,
      cache,
      cachedInvoke: createCachedInvoke(model, cache, persistent)
    }
  }

  async buildGraph(
    scope: GraphScope,
    onProgress?: ProgressCallback,
    config?: BuildConfig
  ): Promise<GraphData> {
    return buildGraphFn(this.ctx, scope, onProgress, config)
  }

  async appendDocs(
    scope: GraphScope,
    docIds: number[],
    onProgress?: ProgressCallback,
    config?: BuildConfig
  ): Promise<{ entitiesAdded: number; relationsAdded: number }> {
    return appendDocsFn(this.ctx, scope, docIds, onProgress, config)
  }
}

export type {
  BuildConfig,
  ExtractedEntity,
  ExtractedRelation,
  ProgressCallback,
  TextChunk,
  EntityStats
} from './types'

export {
  GRAPH_MAX_CHUNK_SIZE_DEFAULT,
  GRAPH_MAX_CHUNK_SIZE_MAX,
  GRAPH_MAX_CHUNK_SIZE_MIN,
  normalizeMaxChunkSize
} from './config'
