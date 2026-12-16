import logger from 'electron-log'
import {
  batchUpsertEntities,
  batchUpsertRelations,
  batchUpdateEntityConfidence,
  upsertBuildJob,
  deleteEntitiesByScope,
  deleteRelationsByScope,
  getFullGraphData,
  GraphData,
  updateBuildJob,
  persistEntityMerges
} from '../../database/mapper/notes/graph'
import { splitByMarkdownHeaders, filterEntitiesInText, applyHybridConfidence } from '../utils'
import type {
  BuildConfig,
  ExtractedEntity,
  ExtractedRelation,
  ProgressCallback,
  TextChunk
} from '../types'
import type { ServiceContext } from './llm-invoke'
import { collectScopeDocs } from './collect-docs'
import { extractEntitiesAndRelations, gleanEntities } from './extraction'
import { mergeEntities } from './merging'
import { extractIncrementalCrossChunkRelations } from './cross-chunk'
import { mainFormat, mainMessages } from '../../i18n'
import type { GraphScope } from '../../../shared/notes/types'

export async function buildGraph(
  ctx: ServiceContext,
  scope: GraphScope,
  onProgress?: ProgressCallback,
  config?: BuildConfig
): Promise<GraphData> {
  const maxConcurrency = config?.maxConcurrency ?? 8
  const startTime = Date.now()
  const gp = mainMessages().graphProgress

  const PHASES = {
    cleanup: { label: gp.labels.cleanup, weight: 5 },
    collect: { label: gp.labels.collect, weight: 5 },
    extract: { label: gp.labels.extract, weight: 40 },
    gleaning: { label: gp.labels.gleaning, weight: 10 },
    merge_entities: { label: gp.labels.mergeEntities, weight: 10 },
    cross_chunk: { label: gp.labels.crossChunk, weight: 10 },
    adjust_confidence: { label: gp.labels.adjustConfidence, weight: 5 },
    update_confidence: { label: gp.labels.updateConfidence, weight: 5 },
    save_relations: { label: gp.labels.saveRelations, weight: 10 }
  }

  const PHASE_ORDER = [
    'cleanup',
    'collect',
    'extract',
    'gleaning',
    'merge_entities',
    'cross_chunk',
    'adjust_confidence',
    'update_confidence',
    'save_relations'
  ] as const
  const TOTAL_WEIGHT = PHASE_ORDER.reduce((sum, phase) => sum + PHASES[phase].weight, 0)

  let currentPhaseIndex = 0
  let phaseProgress = 0

  const sendProgress = (
    phase: string,
    message: string,
    details: {
      processedDocs?: number
      totalDocs?: number
      processedChunks?: number
      totalChunks?: number
      entityCount?: number
      relationCount?: number
      needsRefresh?: boolean
    } = {}
  ): void => {
    const phaseIndex = PHASE_ORDER.indexOf(phase as (typeof PHASE_ORDER)[number])
    if (phaseIndex >= 0 && phaseIndex > currentPhaseIndex) {
      currentPhaseIndex = phaseIndex
      phaseProgress = 0
    }

    const completedWeight = PHASE_ORDER.slice(0, currentPhaseIndex).reduce(
      (sum, p) => sum + PHASES[p].weight,
      0
    )
    const currentPhase = PHASES[phase as keyof typeof PHASES]

    let overallProgress = completedWeight
    if (currentPhase) {
      overallProgress += currentPhase.weight * phaseProgress
    }
    overallProgress = Math.min(100, Math.round((overallProgress / TOTAL_WEIGHT) * 100))

    onProgress?.({
      scope,
      phase,
      phaseLabel: currentPhase?.label || phase,
      phaseProgress: Math.round(phaseProgress * 100),
      overallProgress,
      processedDocs: details.processedDocs ?? 0,
      totalDocs: details.totalDocs ?? 0,
      processedChunks: details.processedChunks ?? 0,
      totalChunks: details.totalChunks ?? 0,
      entityCount: details.entityCount ?? 0,
      relationCount: details.relationCount ?? 0,
      message,
      needsRefresh: details.needsRefresh
    })
  }

  // 1. Create or reset the build job
  const jobId = await upsertBuildJob(scope, config as Record<string, unknown>)

  try {
    // 2. If forcing a rebuild, clear existing graph data
    if (config?.force) {
      sendProgress('cleanup', gp.messages.cleaningUp)
      await deleteRelationsByScope(scope)
      await deleteEntitiesByScope(scope)
      phaseProgress = 1
      sendProgress('cleanup', gp.messages.cleanupDone)
    }

    // 3. Collect all documents quickly
    currentPhaseIndex = PHASE_ORDER.indexOf('collect')
    phaseProgress = 0
    sendProgress('collect', gp.messages.collectingScopeDocs)
    const docEntries = await collectScopeDocs(scope)
    const totalDocs = docEntries.length
    phaseProgress = 1
    sendProgress('collect', mainFormat(gp.messages.collectDone, { count: totalDocs }))

    if (totalDocs === 0) {
      await updateBuildJob(jobId, {
        status: 'completed',
        total_notes: 0,
        entity_count: 0,
        relation_count: 0
      })
      return { entities: [], relations: [] }
    }

    await updateBuildJob(jobId, { status: 'running', total_notes: totalDocs })

    // ========== Phase 1: Chunking + unified extraction (entities + relations) ==========
    currentPhaseIndex = PHASE_ORDER.indexOf('extract')
    phaseProgress = 0
    sendProgress('extract', gp.messages.preparingChunks, {
      totalDocs,
      entityCount: 0,
      relationCount: 0
    })

    const allChunks: TextChunk[] = []
    for (const entry of docEntries) {
      const chunks = splitByMarkdownHeaders(entry.content, config?.maxChunkSize)
      chunks.forEach((chunk, idx) => {
        allChunks.push({ docId: entry.docId, chunkIndex: idx, content: chunk })
      })
    }

    const totalChunks = allChunks.length
    sendProgress('extract', mainFormat(gp.messages.extractionStarted, { count: totalChunks }), {
      totalDocs,
      totalChunks,
      entityCount: 0,
      relationCount: 0
    })

    const allExtractedEntities: ExtractedEntity[] = []
    const allExtractedRelations: (ExtractedRelation & { source_note_id: number })[] = []
    let entityNameToId = new Map<string, number>()

    for (let i = 0; i < allChunks.length; i += maxConcurrency) {
      const batch = allChunks.slice(i, i + maxConcurrency)
      const batchResults = await Promise.all(
        batch.map((chunk) => extractEntitiesAndRelations(ctx, chunk.content, chunk.docId))
      )

      const batchEntities: ExtractedEntity[] = []
      const batchRelations: (ExtractedRelation & { source_note_id: number })[] = []

      for (let j = 0; j < batch.length; j++) {
        const { entities, relations } = batchResults[j]
        const docId = batch[j].docId

        for (const e of entities) {
          batchEntities.push({ ...e, source_doc_ids: [docId] })
        }
        batchRelations.push(...relations)
      }

      allExtractedEntities.push(...batchEntities)
      allExtractedRelations.push(...batchRelations)

      const batchEntityNames = batchEntities.map((e) => e.name)
      const batchRelationsToSave = batchRelations.filter(
        (r) => batchEntityNames.includes(r.source) && batchEntityNames.includes(r.target)
      )

      const batchEntityNameToId = await batchUpsertEntities(
        batchEntities.map((e) => ({
          library_id: scope.libraryId,
          folder_id: scope.folderId ?? null,
          name: e.name,
          type: e.type,
          description: e.description,
          aliases: JSON.stringify(e.aliases),
          properties: null,
          confidence: e.confidence,
          source_note_ids: JSON.stringify(e.source_doc_ids)
        }))
      )

      for (const [name, id] of batchEntityNameToId) {
        entityNameToId.set(name, id)
      }

      const batchRelationSet = new Map<string, (typeof batchRelationsToSave)[0]>()
      for (const rel of batchRelationsToSave) {
        const sourceId = entityNameToId.get(rel.source)
        const targetId = entityNameToId.get(rel.target)
        if (!sourceId || !targetId || sourceId === targetId) continue

        const key = `${sourceId}:${targetId}:${rel.relation_type}`
        if (!batchRelationSet.has(key)) {
          batchRelationSet.set(key, rel)
        }
      }

      if (batchRelationSet.size > 0) {
        await batchUpsertRelations(
          Array.from(batchRelationSet.values()).map((rel) => ({
            library_id: scope.libraryId,
            folder_id: scope.folderId ?? null,
            source_id: entityNameToId.get(rel.source)!,
            target_id: entityNameToId.get(rel.target)!,
            relation_type: rel.relation_type,
            description: rel.description,
            properties: null,
            confidence: 1.0,
            source_note_ids: JSON.stringify([rel.source_note_id])
          }))
        )
      }

      const processedChunks = Math.min(i + maxConcurrency, totalChunks)
      const processedDocs = new Set(allChunks.slice(0, i + maxConcurrency).map((c) => c.docId)).size
      phaseProgress = processedChunks / totalChunks
      sendProgress(
        'extract',
        mainFormat(gp.messages.extractionProgress, {
          done: processedChunks,
          total: totalChunks,
          entities: entityNameToId.size,
          relations: allExtractedRelations.length
        }),
        {
          processedDocs: Math.min(processedDocs, totalDocs),
          totalDocs,
          processedChunks,
          totalChunks,
          entityCount: entityNameToId.size,
          relationCount: allExtractedRelations.length,
          needsRefresh: true
        }
      )
      await updateBuildJob(jobId, { processed_notes: processedDocs })
    }

    // ========== Phase 2: Gleaning second-pass extraction ==========
    const enableGleaning = config?.enableGleaning !== false
    if (enableGleaning && allChunks.length > 0) {
      currentPhaseIndex = PHASE_ORDER.indexOf('gleaning')
      phaseProgress = 0
      sendProgress(
        'gleaning',
        mainFormat(gp.messages.gleaningStarted, { count: allChunks.length }),
        {
          totalDocs,
          totalChunks,
          entityCount: entityNameToId.size,
          relationCount: allExtractedRelations.length
        }
      )

      for (let i = 0; i < allChunks.length; i += maxConcurrency) {
        const batch = allChunks.slice(i, i + maxConcurrency)
        const knownNames = [...entityNameToId.keys()]
        // Only names that actually occur in the chunk are useful to the gleaning pass. Passing the
        // whole graph made this prompt grow without bound (thousands of names per chunk) and
        // distracted the model; the cap protects the context window on very large graphs.
        const batchResults =
          knownNames.length > 0
            ? await Promise.all(
                batch.map((chunk) =>
                  gleanEntities(
                    ctx,
                    chunk.content,
                    filterEntitiesInText(knownNames, chunk.content).slice(0, 120)
                  )
                )
              )
            : batch.map(() => [] as Omit<ExtractedEntity, 'source_doc_ids'>[])

        for (let j = 0; j < batch.length; j++) {
          if (batchResults[j].length > 0) {
            const gleanedEntities = batchResults[j].map((e) => ({
              ...e,
              source_doc_ids: [batch[j].docId]
            }))
            allExtractedEntities.push(...gleanedEntities)

            const gleanedNameToId = await batchUpsertEntities(
              gleanedEntities.map((e) => ({
                library_id: scope.libraryId,
                folder_id: scope.folderId ?? null,
                name: e.name,
                type: e.type,
                description: e.description,
                aliases: JSON.stringify(e.aliases),
                properties: null,
                confidence: e.confidence,
                source_note_ids: JSON.stringify(e.source_doc_ids)
              }))
            )

            for (const [name, id] of gleanedNameToId) {
              entityNameToId.set(name, id)
            }
          }
        }

        const processedChunks = Math.min(i + maxConcurrency, allChunks.length)
        const processedDocs = new Set(allChunks.slice(0, i + maxConcurrency).map((c) => c.docId))
          .size
        phaseProgress = processedChunks / allChunks.length
        sendProgress(
          'gleaning',
          mainFormat(gp.messages.gleaningProgress, {
            done: processedChunks,
            total: allChunks.length,
            entities: entityNameToId.size
          }),
          {
            processedDocs: Math.min(processedDocs, totalDocs),
            totalDocs,
            processedChunks,
            totalChunks,
            entityCount: entityNameToId.size,
            relationCount: allExtractedRelations.length,
            needsRefresh: true
          }
        )
      }
    }

    // ========== Phase 3: Entity deduplication merge ==========
    currentPhaseIndex = PHASE_ORDER.indexOf('merge_entities')
    phaseProgress = 0
    sendProgress('merge_entities', gp.messages.merging, {
      totalDocs,
      entityCount: entityNameToId.size,
      relationCount: allExtractedRelations.length
    })
    const mergedResult = await mergeEntities(ctx, allExtractedEntities, (done, total) => {
      phaseProgress = Math.min(1, done / total)
      sendProgress('merge_entities', mainFormat(gp.messages.mergingBatches, { done, total }), {
        totalDocs,
        entityCount: entityNameToId.size,
        relationCount: allExtractedRelations.length,
        needsRefresh: true
      })
    })
    let mergedEntities = mergedResult.entities
    const renameMap = mergedResult.renameMap
    phaseProgress = 1
    sendProgress(
      'merge_entities',
      mainFormat(gp.messages.mergingDone, { count: mergedEntities.length }),
      {
        totalDocs,
        entityCount: mergedEntities.length,
        relationCount: allExtractedRelations.length
      }
    )

    // Persist merge results (fix: previously merging only happened in memory — old-name rows in
    // the DB were kept as-is and new canonical names had no id, so deduplication was wasted and
    // confidence updates / relation saves silently failed for new canonical names):
    // Upsert canonical-name rows (union of sources); before deleting merged-away old-name rows,
    // repoint relations referencing them to the canonical rows
    entityNameToId = await persistEntityMerges(
      scope,
      mergedEntities.map((e) => ({
        name: e.name,
        type: e.type,
        description: e.description,
        aliases: e.aliases,
        confidence: e.confidence,
        source_doc_ids: e.source_doc_ids
      })),
      renameMap
    )

    // ========== Phase 4: Cross-chunk relation completion ==========
    const allEntityNames = mergedEntities.map((e) => e.name)
    const entityDescMap = new Map(
      mergedEntities.map((e) => [
        e.name,
        { name: e.name, type: e.type, description: e.description }
      ])
    )

    const docChunksMap = new Map<number, TextChunk[]>()
    for (const chunk of allChunks) {
      if (!docChunksMap.has(chunk.docId)) docChunksMap.set(chunk.docId, [])
      docChunksMap.get(chunk.docId)!.push(chunk)
    }

    const crossChunkTasks: Array<{
      docId: number
      docTitle: string
      previousEntities: { name: string; type: string; description: string }[]
      currentEntities: { name: string; type: string; description: string }[]
      existingPairs: { source: string; target: string }[]
    }> = []

    for (const [docId, chunks] of docChunksMap) {
      if (chunks.length < 2) continue

      const docEntry = docEntries.find((e) => e.docId === docId)
      const docTitle = docEntry?.title || mainFormat(gp.messages.docFallbackTitle, { id: docId })

      const allDocPairs = allExtractedRelations
        .filter((r) => r.source_note_id === docId)
        .map((r) => ({ source: r.source, target: r.target }))

      const chunkEntityLists: { name: string; type: string; description: string }[][] = []
      for (const chunk of chunks) {
        const names = filterEntitiesInText(allEntityNames, chunk.content)
        chunkEntityLists.push(names.map((name) => entityDescMap.get(name)!).filter(Boolean))
      }

      const accumulated: { name: string; type: string; description: string }[] = [
        ...chunkEntityLists[0]
      ]
      const seen = new Set(chunkEntityLists[0].map((e) => e.name))

      for (let ci = 1; ci < chunks.length; ci++) {
        if (accumulated.length > 0 && chunkEntityLists[ci].length > 0) {
          // Bound both sides: a long document can accumulate hundreds of entities, and sending
          // all of them in every cross-chunk prompt was the slowest phase of the build.
          crossChunkTasks.push({
            docId,
            docTitle,
            previousEntities: accumulated.slice(-80),
            currentEntities: chunkEntityLists[ci].slice(0, 80),
            existingPairs: allDocPairs
          })
        }

        for (const e of chunkEntityLists[ci]) {
          if (!seen.has(e.name)) {
            seen.add(e.name)
            accumulated.push(e)
          }
        }
      }
    }

    if (crossChunkTasks.length > 0) {
      currentPhaseIndex = PHASE_ORDER.indexOf('cross_chunk')
      phaseProgress = 0
      sendProgress(
        'cross_chunk',
        mainFormat(gp.messages.crossChunkStarted, { count: crossChunkTasks.length }),
        {
          totalDocs,
          entityCount: mergedEntities.length,
          relationCount: allExtractedRelations.length
        }
      )

      for (let i = 0; i < crossChunkTasks.length; i += maxConcurrency) {
        const batch = crossChunkTasks.slice(i, i + maxConcurrency)
        const batchResults = await Promise.all(
          batch.map(({ docId, docTitle, previousEntities, currentEntities, existingPairs }) =>
            extractIncrementalCrossChunkRelations(
              ctx,
              docTitle,
              previousEntities,
              currentEntities,
              existingPairs,
              docId
            )
          )
        )
        for (let j = 0; j < batchResults.length; j++) {
          allExtractedRelations.push(...batchResults[j])
        }

        const processed = Math.min(i + maxConcurrency, crossChunkTasks.length)
        phaseProgress = processed / crossChunkTasks.length
        sendProgress(
          'cross_chunk',
          mainFormat(gp.messages.crossChunkProgress, {
            done: processed,
            total: crossChunkTasks.length
          }),
          {
            processedDocs: Math.min(
              processed,
              new Set(crossChunkTasks.slice(0, i + maxConcurrency).map((t) => t.docId)).size
            ),
            totalDocs,
            entityCount: mergedEntities.length,
            relationCount: allExtractedRelations.length,
            needsRefresh: true
          }
        )
      }
    }

    // ========== Phase 5: Hybrid confidence computation ==========
    currentPhaseIndex = PHASE_ORDER.indexOf('adjust_confidence')
    phaseProgress = 0
    sendProgress('adjust_confidence', gp.messages.adjustingConfidence, {
      totalDocs,
      entityCount: mergedEntities.length,
      relationCount: allExtractedRelations.length
    })
    const llmWeight = config?.llmConfidenceWeight ?? 0.6
    const statWeight = config?.statConfidenceWeight ?? 0.4
    mergedEntities = applyHybridConfidence(
      mergedEntities,
      allExtractedRelations,
      llmWeight,
      statWeight
    )
    phaseProgress = 1
    sendProgress('adjust_confidence', gp.messages.adjustingConfidence, {
      totalDocs,
      entityCount: mergedEntities.length,
      relationCount: allExtractedRelations.length
    })

    // ========== Phase 6: Update entity confidence ==========
    currentPhaseIndex = PHASE_ORDER.indexOf('update_confidence')
    phaseProgress = 0
    sendProgress('update_confidence', gp.messages.updatingConfidence, {
      totalDocs,
      entityCount: mergedEntities.length,
      relationCount: allExtractedRelations.length
    })
    await batchUpdateEntityConfidence(
      mergedEntities.map((e) => ({
        id: entityNameToId.get(e.name)!,
        confidence: e.confidence
      }))
    )
    phaseProgress = 1
    sendProgress('update_confidence', gp.messages.confidenceUpdated, {
      totalDocs,
      entityCount: mergedEntities.length,
      relationCount: allExtractedRelations.length
    })

    // ========== Phase 7: Save cross-chunk relations ==========
    currentPhaseIndex = PHASE_ORDER.indexOf('save_relations')
    phaseProgress = 0
    sendProgress('save_relations', gp.messages.savingRelations, {
      totalDocs,
      entityCount: mergedEntities.length,
      relationCount: allExtractedRelations.length
    })

    const relationSet = new Map<string, (typeof allExtractedRelations)[0]>()
    for (const rel of allExtractedRelations) {
      // Endpoints may be merged-away old names: map them to canonical names via renameMap before
      // looking up ids, so relations are not silently dropped
      const sourceId = entityNameToId.get(renameMap.get(rel.source) ?? rel.source)
      const targetId = entityNameToId.get(renameMap.get(rel.target) ?? rel.target)
      if (!sourceId || !targetId || sourceId === targetId) continue

      const key = `${sourceId}:${targetId}:${rel.relation_type}`
      if (!relationSet.has(key)) {
        relationSet.set(key, rel)
      }
    }

    const relationsToSave = Array.from(relationSet.values())
    const savedRelationCount = await batchUpsertRelations(
      relationsToSave.map((rel) => ({
        library_id: scope.libraryId,
        folder_id: scope.folderId ?? null,
        source_id: entityNameToId.get(renameMap.get(rel.source) ?? rel.source)!,
        target_id: entityNameToId.get(renameMap.get(rel.target) ?? rel.target)!,
        relation_type: rel.relation_type,
        description: rel.description,
        properties: null,
        confidence: 1.0,
        source_note_ids: JSON.stringify([rel.source_note_id])
      }))
    )
    phaseProgress = 1
    sendProgress(
      'save_relations',
      mainFormat(gp.messages.relationsSaved, { count: savedRelationCount }),
      {
        totalDocs,
        entityCount: mergedEntities.length,
        relationCount: savedRelationCount
      }
    )

    // ========== Done ==========
    const allDocIds = docEntries.map((e) => e.docId)
    await updateBuildJob(jobId, {
      status: 'completed',
      processed_notes: totalDocs,
      entity_count: mergedEntities.length,
      relation_count: savedRelationCount,
      processed_note_ids: JSON.stringify(allDocIds)
    })

    logger.info(
      `Graph build completed: ${mergedEntities.length} entities, ${savedRelationCount} relations in ${Date.now() - startTime}ms`
    )

    return await getFullGraphData(scope)
  } catch (error) {
    logger.error('Graph build failed:', error)
    await updateBuildJob(jobId, {
      status: 'failed',
      error_message: error instanceof Error ? error.message : String(error)
    })
    throw error
  }
}
