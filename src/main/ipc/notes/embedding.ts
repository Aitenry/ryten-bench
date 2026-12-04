import logger from 'electron-log'
import { getEmbeddingIndexStats } from '../../database/mapper/notes/embedding'
import { getEntityIndexStats } from '../../database/mapper/notes/entity-index'
import { resolveEmbeddingConfig } from '../../embedding/config'
import { getIndexRuntimeStatus, rebuildDocumentIndex, runIndexBackfill } from '../../search/indexer'
import type { IpcHandlerMap } from '../register'

/**
 * Knowledge-index status and maintenance channels.
 *
 * The status call is intentionally cheap (counters + the configured model); the settings page polls
 * it while a rebuild runs instead of relying on a long-blocking IPC call.
 */
let rebuildPromise: Promise<{ documents: number }> | null = null

async function describeIndex(): Promise<{
  configured: boolean
  model: string | null
  modelKey: string | null
  error: string | null
  rebuilding: boolean
  stats: Awaited<ReturnType<typeof getEmbeddingIndexStats>>
  entities: Awaited<ReturnType<typeof getEntityIndexStats>>
  runtime: ReturnType<typeof getIndexRuntimeStatus>
}> {
  let model: string | null = null
  let modelKey: string | null = null
  let error: string | null = null
  try {
    const config = await resolveEmbeddingConfig()
    if (config) {
      model = `${config.provider}:${config.model}`
      modelKey = config.modelKey
    }
  } catch (configError) {
    error = configError instanceof Error ? configError.message : String(configError)
  }

  const entities = modelKey
    ? await getEntityIndexStats(modelKey).catch((statsError) => {
        logger.warn('[entity-index] Failed to read entity index stats:', statsError)
        return { entities: 0, indexedEntities: 0 }
      })
    : { entities: 0, indexedEntities: 0 }

  return {
    configured: modelKey != null,
    model,
    modelKey,
    error,
    rebuilding: rebuildPromise != null,
    stats: await getEmbeddingIndexStats(),
    entities,
    runtime: getIndexRuntimeStatus()
  }
}

export const embeddingIpcHandlers: IpcHandlerMap = {
  'notes:embedding-index-status': async () => {
    try {
      return await describeIndex()
    } catch (error) {
      logger.error('Error in notes:embedding-index-status:', error)
      throw error
    }
  },

  'notes:embedding-index-run': async (limit?: number) => {
    try {
      const documents = await runIndexBackfill(
        typeof limit === 'number' && Number.isFinite(limit) ? limit : 40
      )
      return { documents }
    } catch (error) {
      logger.error('Error in notes:embedding-index-run:', error)
      throw error
    }
  },

  'notes:embedding-index-rebuild': async () => {
    if (rebuildPromise) return { started: false, reason: 'already-running' }
    try {
      // Validate the model before starting so the UI gets an immediate, actionable error.
      const config = await resolveEmbeddingConfig()
      if (!config) {
        return { started: false, reason: 'not-configured' }
      }
      rebuildPromise = rebuildDocumentIndex()
      void rebuildPromise
        .then((result) => {
          logger.info(
            `[embedding-index] Rebuild finished: ${result.documents} document(s) processed`
          )
        })
        .catch((error) => {
          logger.error('[embedding-index] Rebuild failed:', error)
        })
        .finally(() => {
          rebuildPromise = null
        })
      return { started: true }
    } catch (error) {
      logger.error('Error in notes:embedding-index-rebuild:', error)
      return {
        started: false,
        reason: error instanceof Error ? error.message : String(error)
      }
    }
  }
}
