import { BrowserWindow } from 'electron'
import logger from 'electron-log'
import type { BaseChatModel } from '../../ai/chat-model'
import { safeSend } from '../../safe-send'
import { mainMessages } from '../../i18n'
import { settingsStore } from '../../context'
import { getProviderService } from '../../provider/service'
import type { IpcHandlerMap } from '../register'
import { KnowledgeGraphService, BuildConfig, normalizeMaxChunkSize } from '../../graph'
import { GraphSettings } from '../../types/settings'
import {
  getEntityById,
  searchEntities,
  updateEntity,
  deleteEntity,
  deleteRelation,
  getFullGraphData,
  getBuildJobByScope,
  getLatestBuildJob
} from '../../database/mapper/notes/graph'
import type { GraphScope } from '../../../shared/notes/types'

/**
 * Knowledge graph IPC handler map (the library's fifth domain: data query/build/append).
 *
 * Every graph operation is scoped by a `GraphScope` (`libraryId` + optional `folderId`); the
 * scope is `(libraryId, folderId?)`. Channel names remain under `notes:graph-*`.
 */
export const HOME_GRAPH_BUILD_START_CHANNEL = 'notes:graph-build-start'
export const HOME_GRAPH_BUILD_PROGRESS_CHANNEL = 'notes:graph-build-progress'
export const HOME_GRAPH_BUILD_COMPLETE_CHANNEL = 'notes:graph-build-complete'
export const HOME_GRAPH_BUILD_ERROR_CHANNEL = 'notes:graph-build-error'

function requireScope(raw: unknown): GraphScope {
  const record = raw as { libraryId?: unknown; folderId?: unknown } | null
  const libraryId = Number(record?.libraryId)
  if (!Number.isInteger(libraryId) || libraryId <= 0) {
    throw new Error('Invalid graph scope: libraryId must be a positive integer')
  }
  const rawFolder = record?.folderId
  if (rawFolder === null || rawFolder === undefined) return { libraryId, folderId: null }
  const folderId = Number(rawFolder)
  if (!Number.isInteger(folderId) || folderId <= 0) {
    throw new Error('Invalid graph scope: folderId must be a positive integer or null')
  }
  return { libraryId, folderId }
}

/** Graph build event broadcast to every live window. */
function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) safeSend(win.webContents, channel, payload)
  }
}

/**
 * Bring the entity semantic index up to date after a build/append. Best-effort: a missing
 * embedding model or a provider error must not turn a successful graph build into a failure.
 */
function scheduleEntityIndex(scope: GraphScope): void {
  void import('../../search/entity-index')
    .then(async ({ indexEntitiesForScope, resetEntityIndexCache }) => {
      resetEntityIndexCache()
      await indexEntitiesForScope(scope)
    })
    .catch((error) => logger.warn('[entity-index] Failed to index graph entities:', error))
}

async function createGraphModel(): Promise<BaseChatModel | null> {
  try {
    const defaultModelId = settingsStore.get('defaultModelId') as number | undefined
    return await getProviderService().createModel(defaultModelId)
  } catch (error) {
    logger.error('Error in notes:graph-build model:', error)
    return null
  }
}

const graphBuildStartHandler: IpcHandlerMap = {
  'notes:graph-build-start': async (rawScope: GraphScope, config?: Record<string, unknown>) => {
    let scope: GraphScope | null = null
    try {
      scope = requireScope(rawScope)
      const model = await createGraphModel()
      if (!model) {
        broadcast(HOME_GRAPH_BUILD_ERROR_CHANNEL, {
          scope,
          error: mainMessages().error.graphModelNotConfigured
        })
        return
      }
      const graphService = new KnowledgeGraphService(model)
      const graphSettings = settingsStore.get('graph') as GraphSettings | undefined
      const mergedConfig: BuildConfig = {
        maxConcurrency: (config?.maxConcurrency as number) ?? graphSettings?.maxConcurrency ?? 8,
        enableGleaning:
          (config?.enableGleaning as boolean) ?? graphSettings?.enableGleaning ?? true,
        gleaningThreshold:
          (config?.gleaningThreshold as number) ?? graphSettings?.gleaningThreshold ?? 50,
        maxChunkSize: normalizeMaxChunkSize(config?.maxChunkSize ?? graphSettings?.maxChunkSize),
        force: config?.force as boolean | undefined
      }
      try {
        const result = await graphService.buildGraph(
          scope,
          (progress) => broadcast(HOME_GRAPH_BUILD_PROGRESS_CHANNEL, progress),
          mergedConfig
        )
        broadcast(HOME_GRAPH_BUILD_COMPLETE_CHANNEL, {
          scope,
          entityCount: result.entities.length,
          relationCount: result.relations.length
        })
        scheduleEntityIndex(scope)
      } catch (error) {
        logger.error('Error in notes:graph-build-start:', error)
        broadcast(HOME_GRAPH_BUILD_ERROR_CHANNEL, {
          scope,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    } catch (error) {
      logger.error('Error in notes:graph-build-start (unexpected):', error)
      broadcast(HOME_GRAPH_BUILD_ERROR_CHANNEL, {
        scope,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
}

export const graphIpcHandlers: IpcHandlerMap = {
  ...graphBuildStartHandler,

  'notes:graph-data-get': async (rawScope: GraphScope, typeFilter?: string, docIds?: number[]) => {
    try {
      return await getFullGraphData(requireScope(rawScope), typeFilter, docIds)
    } catch (error) {
      logger.error('Error in notes:graph-data-get:', error)
      throw error
    }
  },

  'notes:graph-entity-get': async (entityId: number) => {
    try {
      return await getEntityById(entityId)
    } catch (error) {
      logger.error('Error in notes:graph-entity-get:', error)
      throw error
    }
  },

  'notes:graph-entity-search': async (rawScope: GraphScope, query: string) => {
    try {
      return await searchEntities(requireScope(rawScope), query)
    } catch (error) {
      logger.error('Error in notes:graph-entity-search:', error)
      throw error
    }
  },

  'notes:graph-entity-update': async (id: number, updates: Record<string, unknown>) => {
    try {
      return await updateEntity(id, updates as Record<string, unknown>)
    } catch (error) {
      logger.error('Error in notes:graph-entity-update:', error)
      throw error
    }
  },

  'notes:graph-entity-delete': async (id: number) => {
    try {
      const deleted = await deleteEntity(id)
      if (deleted) {
        void import('../../search/entity-index')
          .then(({ forgetEntityVector }) => forgetEntityVector(id))
          .catch(() => undefined)
      }
      return deleted
    } catch (error) {
      logger.error('Error in notes:graph-entity-delete:', error)
      throw error
    }
  },

  'notes:graph-relation-delete': async (id: number) => {
    try {
      return await deleteRelation(id)
    } catch (error) {
      logger.error('Error in notes:graph-relation-delete:', error)
      throw error
    }
  },

  'notes:graph-build-status': async (rawScope: GraphScope) => {
    try {
      return await getLatestBuildJob(requireScope(rawScope))
    } catch (error) {
      logger.error('Error in notes:graph-build-status:', error)
      throw error
    }
  },

  'notes:graph-processed-docs-get': async (rawScope: GraphScope) => {
    try {
      const job = await getBuildJobByScope(requireScope(rawScope))
      if (job?.processed_note_ids) {
        return JSON.parse(job.processed_note_ids) as number[]
      }
      return []
    } catch (error) {
      logger.error('Error in notes:graph-processed-docs-get:', error)
      throw error
    }
  },

  'notes:graph-docs-append': async (rawScope: GraphScope, docIds: number[]) => {
    const scope = requireScope(rawScope)
    const model = await createGraphModel()
    if (!model) {
      broadcast(HOME_GRAPH_BUILD_ERROR_CHANNEL, {
        scope,
        error: mainMessages().error.graphModelNotConfigured
      })
      return { entitiesAdded: 0, relationsAdded: 0 }
    }
    const graphService = new KnowledgeGraphService(model)
    try {
      const result = await graphService.appendDocs(scope, docIds, (progress) => {
        broadcast(HOME_GRAPH_BUILD_PROGRESS_CHANNEL, progress)
      })
      broadcast(HOME_GRAPH_BUILD_COMPLETE_CHANNEL, {
        scope,
        entityCount: result.entitiesAdded,
        relationCount: result.relationsAdded
      })
      scheduleEntityIndex(scope)
      return result
    } catch (error) {
      logger.error('Error in notes:graph-docs-append:', error)
      broadcast(HOME_GRAPH_BUILD_ERROR_CHANNEL, {
        scope,
        error: error instanceof Error ? error.message : String(error)
      })
      throw error
    }
  }
}

export default graphIpcHandlers
