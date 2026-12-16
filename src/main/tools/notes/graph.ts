// Graph domain handlers (dispatched by the materials_graph tool).
//
// 2026-11 materials organization rework:
// - Search no longer returns only "names": it adds entity ID, type, aliases, confidence and source
//   documents, so after getting results the model can open the source via doc.get or inspect
//   relations via graph.entity;
// - Search spans every library, or narrows by library/folder scope via `libraryId` / `folderId`;
// - New graph.entity: entity details + incoming/outgoing relations + source documents, completing
//   the "what to do after a graph lookup" step.
import logger from 'electron-log'
import { mainFormat, mainPlural } from '../../i18n'
import { getDocsToolTexts } from '../../i18n/tool-results-docs'
import { getFoldersToolTexts } from '../../i18n/tool-results-folders'

function parseStringArray(value: string | null | undefined): string[] {
  if (!value) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : []
  } catch {
    return []
  }
}

function parseNumberArray(value: string | null | undefined): number[] {
  if (!value) return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed)
      ? parsed.map((item) => Number(item)).filter((item) => Number.isInteger(item) && item > 0)
      : []
  } catch {
    return []
  }
}

function clip(text: string, max = 200): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine
}

function confidenceText(confidence: number | null | undefined): string {
  return mainFormat(getDocsToolTexts().graph.confidenceValue, {
    percent: ((confidence ?? 1) * 100).toFixed(0)
  })
}

/** Source-document line for one entity (the scoped search batches titles itself). */
async function sourceDocsText(sourceIds: number[], max = 5): Promise<string> {
  if (!sourceIds.length) return ''
  const { getDocTitlesByIds } = await import('../../database/mapper/notes/document')
  const shownIds = sourceIds.slice(0, max)
  const titles = await getDocTitlesByIds(shownIds)
  const docs = shownIds.map((id) => `[${id}] ${titles.get(id) ?? '?'}`)
  const suffix = sourceIds.length > max ? ` …(+${sourceIds.length - max})` : ''
  return mainFormat(getDocsToolTexts().graph.sourceDocsLabel, {
    docs: docs.join(getDocsToolTexts().listSeparator) + suffix
  })
}

// ============================================================================
// Search
// ============================================================================

export async function searchGraphHandler(params: {
  query?: string
  libraryId?: number
  folderId?: number
  type?: string
  limit?: number
}): Promise<string> {
  const tr = getDocsToolTexts()
  const folderTr = getFoldersToolTexts()
  // Like materials_docs_search: an omitted / blank query lists entities (across the selected scope
  // or all libraries) instead of failing with "missing query".
  const query = params.query?.trim() ?? ''
  const isList = query === ''
  const { listLibraries, getFolderContext } = await import('../../database/mapper/notes/library')
  const { searchEntitiesAcrossScopes } = await import('../../database/mapper/notes/graph')
  const { analyzeQuery, scoreDocument } = await import('../../search/text-search')

  const libraries = await listLibraries()
  let libraryIds: number[] | undefined
  let folderId: number | undefined
  if (params.folderId) {
    const context = await getFolderContext(params.folderId)
    if (!context) {
      return mainFormat(folderTr.location.folderNotFound, { folderId: params.folderId })
    }
    if (params.libraryId && params.libraryId !== context.library.id) {
      return mainFormat(folderTr.location.folderLibraryMismatch, {
        folderId: params.folderId,
        libraryId: params.libraryId
      })
    }
    libraryIds = [context.library.id]
    folderId = params.folderId
  } else if (params.libraryId) {
    if (!libraries.some((library) => library.id === params.libraryId)) {
      return mainFormat(folderTr.location.libraryNotFound, { libraryId: params.libraryId })
    }
    libraryIds = [params.libraryId]
  }

  const candidates = await searchEntitiesAcrossScopes({
    libraryIds,
    folderId,
    query,
    type: params.type,
    limit: 1000
  })

  let folderDocIds: Set<number> | null = null
  if (folderId && libraryIds?.[0]) {
    const { listDocumentIdsInScope } = await import('../../database/mapper/notes/search')
    folderDocIds = new Set(await listDocumentIdsInScope({ libraryId: libraryIds[0], folderId }))
  }
  const entityInRequestedScope = (entity: {
    library_id: number
    source_note_ids: string | null
  }): boolean => {
    if (libraryIds && !libraryIds.includes(entity.library_id)) return false
    if (folderDocIds) {
      return parseNumberArray(entity.source_note_ids).some((id) => folderDocIds!.has(id))
    }
    return true
  }

  const analysis = analyzeQuery(query)
  const semanticScores = new Map<number, number>()
  let semanticConfigured = false
  let semanticUsed = false
  let semanticNote: string | null = null

  if (!isList) {
    const { tryResolveEmbeddingConfig } = await import('../../embedding/config')
    const config = await tryResolveEmbeddingConfig()
    if (config) {
      semanticConfigured = true
      try {
        const { embedSearchQuery } = await import('../../search/query-embedding')
        const { ensureEntityVectorCache, queryEntityVectorCache, cachedEntityVectorCount } =
          await import('../../search/entity-vector-cache')
        const queryVector = await embedSearchQuery(config, query)
        await ensureEntityVectorCache(config.modelKey)
        for (const hit of queryEntityVectorCache(queryVector, 300)) {
          semanticScores.set(hit.entityId, Math.max(0, Math.min(1, hit.score)))
        }
        semanticUsed = semanticScores.size > 0
        if (!semanticUsed) {
          semanticNote =
            cachedEntityVectorCount() > 0
              ? 'No semantically similar entities were found'
              : 'The entity semantic index is empty; rebuild it in Settings → Graph'
        }
      } catch (error) {
        semanticNote = error instanceof Error ? error.message : String(error)
        logger.warn('[entity-index] Semantic entity search unavailable:', error)
      }
    }
  }

  // Merge lexical candidates with semantic-only hits, then score both. Semantic rows are fetched
  // in one batch; their scope/type filters are applied below.
  const { getEntitiesByIds } = await import('../../database/mapper/notes/graph')
  const byId = new Map(candidates.map((entity) => [entity.id, entity]))
  if (semanticScores.size > 0) {
    const semanticEntities = await getEntitiesByIds([...semanticScores.keys()])
    for (const entity of semanticEntities) {
      if (!byId.has(entity.id)) byId.set(entity.id, entity)
    }
  }
  const mergedEntities = [...byId.values()].filter((entity) => {
    if (!entityInRequestedScope(entity)) return false
    if (params.type && entity.type !== params.type) return false
    return true
  })

  if (mergedEntities.length === 0) {
    return isList ? tr.graph.listEmpty : mainFormat(tr.graph.searchEmpty, { query })
  }

  const scored = mergedEntities.map((entity) => {
    const aliases = parseStringArray(entity.aliases)
    const lexical = isList
      ? 0
      : scoreDocument(analysis, [
          { field: 'title', text: entity.name },
          { field: 'tags', text: aliases.join(' ') },
          { field: 'summary', text: entity.description },
          { field: 'content', text: entity.type }
        ]).score
    return { entity, aliases, lexical, semantic: semanticScores.get(entity.id) ?? 0, fused: 0 }
  })
  const maxLexical = Math.max(1, ...scored.map((entry) => entry.lexical))
  for (const entry of scored) {
    const lexicalNorm = entry.lexical / maxLexical
    entry.fused = semanticUsed ? 0.55 * lexicalNorm + 0.45 * entry.semantic : lexicalNorm
  }
  const ranked = scored
    .filter((entry) => isList || entry.fused > 0)
    .sort((a, b) => b.fused - a.fused || a.entity.name.localeCompare(b.entity.name))

  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)))
  const selected = ranked.slice(0, limit)

  // One batch query for every source document title instead of one query per entity.
  const sourceIds = [
    ...new Set(selected.flatMap((entry) => parseNumberArray(entry.entity.source_note_ids)))
  ]
  const titles =
    sourceIds.length > 0
      ? await (await import('../../database/mapper/notes/document')).getDocTitlesByIds(sourceIds)
      : new Map<number, string>()

  const grouped = new Map<string, typeof selected>()
  for (const entry of selected) {
    const key = `${entry.entity.library_id}:${entry.entity.folder_id ?? 'root'}`
    const list = grouped.get(key) ?? []
    list.push(entry)
    grouped.set(key, list)
  }

  const lines: string[] = []
  for (const entries of grouped.values()) {
    const sample = entries[0].entity
    const library = libraries.find((item) => item.id === sample.library_id)
    let scopeTitle = library?.name ?? `#${sample.library_id}`
    if (sample.folder_id != null) {
      const context = await getFolderContext(sample.folder_id)
      const folderPath = context?.path.map((node) => node.name).join(' / ')
      scopeTitle += ` / ${folderPath ?? `#${sample.folder_id}`}`
    }
    lines.push(mainFormat(tr.graph.scopeTitleLabel, { title: scopeTitle }))
    for (const { entity, aliases } of entries) {
      const aliasText = aliases.length
        ? mainFormat(tr.graph.aliasSuffix, { aliases: aliases.join(', ') })
        : ''
      lines.push(
        `    [${entity.id}] [${entity.type}] ${entity.name}${aliasText}` +
          ` (${confidenceText(entity.confidence)})`
      )
      if (entity.description)
        lines.push(`      ${tr.graph.descriptionLabel}${clip(entity.description)}`)
      const ids = parseNumberArray(entity.source_note_ids)
      if (ids.length > 0) {
        const docs = ids.slice(0, 5).map((id) => `[${id}] ${titles.get(id) ?? '?'}`)
        const suffix = ids.length > 5 ? ` …(+${ids.length - 5})` : ''
        lines.push(
          `      ${mainFormat(tr.graph.sourceDocsLabel, {
            docs: docs.join(tr.listSeparator) + suffix
          })}`
        )
      }
    }
  }

  const header = [
    isList ? tr.graph.listHeader : mainFormat(tr.graph.searchHeader, { query }),
    mainFormat(tr.graph.searchSummary, {
      count: mainPlural(tr.graph.entityCount_one, tr.graph.entityCount_other, selected.length),
      scopes: grouped.size
    })
  ]
  if (ranked.length > selected.length) {
    lines.push('', `…(+${ranked.length - selected.length} more; raise limit or narrow the query)`)
  }
  if (!isList && semanticConfigured && !semanticUsed && semanticNote) {
    lines.push('', mainFormat(tr.graph.semanticNote, { note: semanticNote }))
  }
  return [...header, '', ...lines].join('\n')
}

// ============================================================================
// Entity details
// ============================================================================

export async function getGraphEntityHandler(params: {
  entityId: number
  includeRelations?: boolean
  limit?: number
}): Promise<string> {
  const tr = getDocsToolTexts()
  const { getEntityById, getRelationsByScope } = await import('../../database/mapper/notes/graph')
  const { listLibraries, getFolderContext } = await import('../../database/mapper/notes/library')
  const entity = await getEntityById(params.entityId)
  if (!entity) return mainFormat(tr.graph.entityNotFound, { entityId: params.entityId })

  const libraries = await listLibraries()
  const library = libraries.find((item) => item.id === entity.library_id)
  let scopeTitle = library?.name ?? `#${entity.library_id}`
  if (entity.folder_id != null) {
    const context = await getFolderContext(entity.folder_id)
    const folderPath = context?.path.map((node) => node.name).join(' / ')
    scopeTitle += ` / ${folderPath ?? `#${entity.folder_id}`}`
  }
  const aliases = parseStringArray(entity.aliases)
  const sourceIds = parseNumberArray(entity.source_note_ids)
  const lines: string[] = [
    mainFormat(tr.graph.entityHeader, {
      entityId: entity.id,
      name: entity.name,
      scope: scopeTitle
    }),
    mainFormat(tr.graph.entityMeta, {
      type: entity.type,
      confidence: confidenceText(entity.confidence)
    })
  ]
  if (aliases.length) {
    lines.push(mainFormat(tr.graph.aliasLine, { aliases: aliases.join(', ') }))
  }
  const sourceText = await sourceDocsText(sourceIds, 20)
  if (sourceText) lines.push(sourceText)
  const properties = entity.properties?.trim()
  if (properties)
    lines.push(mainFormat(tr.graph.propertiesLine, { properties: clip(properties, 500) }))
  if (entity.description) {
    lines.push('', tr.graph.descriptionTitle, entity.description)
  }

  if (params.includeRelations !== false) {
    const limit = Math.min(200, Math.max(1, Math.floor(params.limit ?? 50)))
    const relations = (
      await getRelationsByScope({ libraryId: entity.library_id, folderId: entity.folder_id })
    ).filter(
      (relation) => relation.source_id === entity.id || relation.target_id === entity.id
    )
    if (relations.length === 0) {
      lines.push('', tr.graph.noRelations)
    } else {
      lines.push('', mainFormat(tr.graph.relationsHeader, { count: relations.length }))
      const shown = relations.slice(0, limit)
      for (const relation of shown) {
        const outgoing = relation.source_id === entity.id
        const otherId = outgoing ? relation.target_id : relation.source_id
        const other = await getEntityById(otherId)
        const arrow = outgoing ? '→' : '←'
        const name = other ? `[${other.id}] ${other.name}` : `[${otherId}] ?`
        const description = relation.description
          ? mainFormat(tr.graph.relationDescription, {
              description: clip(relation.description, 120)
            })
          : ''
        lines.push(
          mainFormat(tr.graph.relationLine, {
            arrow,
            type: relation.relation_type,
            peer: name,
            description
          })
        )
      }
      if (relations.length > shown.length) {
        lines.push(
          mainFormat(tr.graph.relationsTruncated, { shown: shown.length, total: relations.length })
        )
      }
    }
  }

  return lines.join('\n')
}
