// Graph domain handlers (dispatched by the materials_graph tool).
//
// 2026-11 materials organization rework:
// - Search no longer returns only "names": it adds entity ID, type, aliases, confidence and source
//   documents, so after getting results the model can open the source via doc.get or inspect
//   relations via graph.entity;
// - Fix for "only the first 10 knowledge bases are searched": getAllWikis defaults to pageSize=10
//   and the old implementation passed no arguments, so the 11th and later knowledge bases could
//   never be found;
// - New graph.entity: entity details + incoming/outgoing relations + source documents, completing
//   the "what to do after a graph lookup" step.
import logger from 'electron-log'
import { mainFormat, mainPlural } from '../../i18n'
import { getDocsToolTexts } from '../../i18n/tool-results-docs'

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

/** Source-document line for one entity (the cross-wiki search batches titles itself). */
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
  wikiId?: number
  type?: string
  limit?: number
}): Promise<string> {
  const tr = getDocsToolTexts()
  // Like materials_docs_search: an omitted / blank query lists entities (across the selected wiki
  // or all wikis) instead of failing with "missing query".
  const query = params.query?.trim() ?? ''
  const isList = query === ''
  const { getAllWikis, getWikiById } = await import('../../database/mapper/notes/wiki')
  const { searchEntitiesAcrossWikis } = await import('../../database/mapper/notes/graph')
  const { analyzeQuery, scoreDocument } = await import('../../search/text-search')

  const wikis = params.wikiId
    ? [await getWikiById(params.wikiId)].filter((wiki): wiki is NonNullable<typeof wiki> =>
        Boolean(wiki)
      )
    : (await getAllWikis(1, 1000)).items
  if (params.wikiId && wikis.length === 0) {
    return mainFormat(tr.wikis.notFound, { wikiId: params.wikiId })
  }
  const wikiById = new Map(wikis.map((wiki) => [wiki.id, wiki]))

  // One query for every requested wiki (previously one query per wiki).
  const candidates = await searchEntitiesAcrossWikis({
    wikiIds: params.wikiId ? [params.wikiId] : undefined,
    query,
    type: params.type,
    limit: 1000
  })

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
  // in one batch; their wiki/type filters are applied below.
  const { getEntitiesByIds } = await import('../../database/mapper/notes/graph')
  const byId = new Map(candidates.map((entity) => [entity.id, entity]))
  if (semanticScores.size > 0) {
    const semanticEntities = await getEntitiesByIds([...semanticScores.keys()])
    for (const entity of semanticEntities) {
      if (!byId.has(entity.id)) byId.set(entity.id, entity)
    }
  }
  const mergedEntities = [...byId.values()].filter((entity) => {
    if (!wikiById.has(entity.wiki_id)) return false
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

  const grouped = new Map<number, typeof selected>()
  for (const entry of selected) {
    const list = grouped.get(entry.entity.wiki_id) ?? []
    list.push(entry)
    grouped.set(entry.entity.wiki_id, list)
  }

  const lines: string[] = []
  for (const [wikiId, entries] of grouped) {
    const wiki = wikiById.get(wikiId)
    lines.push(
      mainFormat(tr.graph.wikiTitleLabel, {
        wikiId,
        title: wiki?.title ?? '?'
      })
    )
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
      wikis: grouped.size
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
  const { getEntityById, getRelationsByWikiId } = await import('../../database/mapper/notes/graph')
  const { getWikiById } = await import('../../database/mapper/notes/wiki')
  const entity = await getEntityById(params.entityId)
  if (!entity) return mainFormat(tr.graph.entityNotFound, { entityId: params.entityId })

  const wiki = await getWikiById(entity.wiki_id)
  const aliases = parseStringArray(entity.aliases)
  const sourceIds = parseNumberArray(entity.source_note_ids)
  const lines: string[] = [
    mainFormat(tr.graph.entityHeader, {
      entityId: entity.id,
      name: entity.name,
      wikiId: entity.wiki_id,
      wikiTitle: wiki?.title ?? ''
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
    const relations = (await getRelationsByWikiId(entity.wiki_id)).filter(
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
