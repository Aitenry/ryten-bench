import { getMainLanguage } from './index'

/** Result copy for the document / library / graph tools (materials_docs_* / materials_folders / materials_graph); follows the UI language. */
export const zhCNDocsToolTexts = {
  /** List separator between documents (Chinese enumeration comma / English comma) */
  listSeparator: '、',

  // ----- Documents -----
  docs: {
    searchCount_one: '共 {{count}} 条',
    searchCount_other: '共 {{count}} 条',
    searchHeader: '**搜索 "{{query}}"**（{{count}} · {{mode}}）\n',
    searchEmpty: '没有找到匹配 "{{query}}" 的文档。',
    searchSnippetLabel: '片段：{{snippet}}',
    searchScoreLabel: '相关度 {{score}}',
    searchMatchedLabel: '命中：{{fields}}',
    searchSemanticNote: '语义检索未生效：{{note}}',
    searchLexicalFailed: '关键词检索暂不可用，结果可能不完整；请稍后重试。',
    searchIndexEmpty: '语义索引为空，可在 设置 → 图谱 中重建索引。',
    listHeader: '**文档列表**（{{count}}）\n',
    listEmpty: '资料库里还没有文档。',
    searchPage: '第 {{page}}/{{pages}} 页（用 page 参数翻页）',
    notFound: '未找到 ID 为 {{docId}} 的文档。',
    noContent: '文档 "{{title}}" 没有内容。',
    noContentRevision: '文档 "{{title}}" 没有内容（修订 {{revision}}，共 {{lineCount}} 行）。',
    noHeadings: '文档 "{{title}}" 没有标题结构。',
    headingNotFound: '未找到标题 ID "{{headingId}}"。可用标题：{{headings}}',
    headingAndRange:
      'headingId 不能与 startLine/endLine 同时使用：读整节用 headingId，读行区间用 startLine/endLine。',
    tagsLabel: '标签：{{tags}}',
    summaryLabel: '摘要：{{summary}}',
    locationLabel: '位置：{{path}}',
    hasImage: '有封面图片',
    tocCount_one: '共 {{count}} 个标题',
    tocCount_other: '共 {{count}} 个标题',
    tocHeader: '**{{title}}** 的目录结构（{{count}}）\n',
    tocLine: '{{indent}}[{{headingId}}] {{hashes}} {{title}}（第 {{line}} 行）',
    getHeader: '**{{title}}** [{{docId}}]',
    getMeta: '修订 {{revision}} · 共 {{lineCount}} 行',
    getRange: '第 {{startLine}}–{{endLine}} 行',
    getTruncated: '\n（输出已截断到第 {{lastLine}} 行；用 startLine={{nextLine}} 继续读取）',
    findHeader:
      '**在文档 [{{docId}}] "{{title}}" 中查找 "{{query}}"**（{{count}} · 修订 {{revision}}）',
    findCount_one: '共 {{count}} 处',
    findCount_other: '共 {{count}} 处',
    findEmpty: '未在文档 [{{docId}}] "{{title}}" 中找到 "{{query}}"（修订 {{revision}}）。',
    findMatch: '  第 {{line}} 行 第 {{column}}–{{endColumn}} 列：{{text}}',
    findMatchMultiLine:
      '  第 {{line}} 行 第 {{column}} 列 – 第 {{endLine}} 行 第 {{endColumn}} 列：{{text}}',
    findContext: '  上下文：\n{{snippet}}',
    findTruncated: '（仅显示前 {{shown}} 处，共 {{total}} 处；可用 maxMatches 调整）',
    created: '文档创建成功！ID: {{id}}, 标题: "{{title}}"，修订 {{revision}}。',
    moved: '文档 [{{docId}}] 已从 "{{from}}" 移动到 "{{to}}"。',
    noFieldsToUpdate: '没有需要更新的字段。',
    updated: '文档 [{{docId}}] "{{title}}" 更新成功（修订 {{revision}}）。',
    deleted: '文档 [{{docId}}] "{{title}}" 已彻底删除。',
    missingParam: '缺少参数：{{param}}。',
    titleRequired: '标题不能为空。',
    noChange: '文档 [{{docId}}] "{{title}}" 内容未变化（修订 {{revision}}）。',
    dryRunDone:
      '预览（未写入）：文档 [{{docId}}] "{{title}}" 将变更：第 {{startLine}} 行起，' +
      '-{{removed}} / +{{added}} 行（共 {{total}} 行）。',
    editDone:
      '文档 [{{docId}}] "{{title}}" 已更新：第 {{startLine}} 行起，' +
      '-{{removed}} / +{{added}} 行（共 {{total}} 行，修订 {{revision}}）。',
    changePreview:
      '变更预览：\n- 旧（第 {{oldStart}} 行起）：\n{{oldText}}\n+ 新（第 {{newStart}} 行起）：\n{{newText}}',
    revisionMismatch:
      '文档 [{{docId}}] 已被其他操作修改（读取时修订 {{expected}}，当前 {{actual}}）。请重新读取后再编辑。',
    patchEmpty: '没有提供任何编辑（edits 为空）。',
    patchEditFailed: '第 {{index}} 处编辑失败：{{message}}',
    editErrors: {
      lineOutOfRange: '行号 {{line}} 超出范围（文档共 {{lineCount}} 行）。',
      rangeOutOfRange: '行范围 {{startLine}}–{{endLine}} 无效（文档共 {{lineCount}} 行）。',
      columnOutOfRange:
        '第 {{line}} 行长度为 {{length}}，列范围 {{startColumn}}–{{endColumn}} 无效。',
      expectedOldLines:
        '第 {{startLine}}–{{endLine}} 行的内容与 expectedOld 不一致。当前内容：\n{{actual}}',
      expectedOldRange:
        '第 {{line}} 行第 {{startColumn}}–{{endColumn}} 列的内容与 expectedOld 不一致。当前内容：{{actual}}',
      emptyQuery: '查询/待替换文本不能为空。',
      noMatch: '未找到 "{{query}}"。',
      ambiguousMatch: '找到 {{count}} 处 "{{query}}"；请指定 occurrence（第几处）或 all=true。',
      occurrenceOutOfRange: 'occurrence={{occurrence}} 超出范围（共 {{count}} 处）。',
      invalidRegex: '正则表达式无效：{{message}}',
      emptyEdit: '编辑内容为空。',
      missingNewText: '编辑缺少 newText（{{type}}）；如需删除请显式传空串 ""。',
      unknownEditType: '未知编辑类型：{{type}}',
      failed: '编辑失败：{{message}}'
    },
    unknownCommand: '未知命令：{{command}}。'
  },

  // ----- Knowledge graph -----
  graph: {
    searchHeader: '**知识图谱搜索 "{{query}}"**\n',
    searchSummary: '{{count}} · {{scopes}} 个范围命中',
    searchEmpty: '未在知识图谱中找到与 "{{query}}" 相关的实体。',
    listHeader: '**知识图谱实体**\n',
    listEmpty: '知识图谱里还没有实体。',
    scopeTitleLabel: '  {{title}}：',
    aliasSuffix: '（别名：{{aliases}}）',
    confidenceSuffix: '（置信度 {{percent}}%）',
    confidenceValue: '置信度 {{percent}}%',
    entityCount_one: '共 {{count}} 个实体',
    entityCount_other: '共 {{count}} 个实体',
    descriptionLabel: '描述：',
    sourceDocsLabel: '来源文档：{{docs}}',
    entityNotFound: '未找到 ID 为 {{entityId}} 的图谱实体。',
    entityHeader: '**{{name}}** [{{entityId}}]（{{scope}}）',
    entityMeta: '类型：{{type}} · {{confidence}}',
    aliasLine: '别名：{{aliases}}',
    propertiesLine: '属性：{{properties}}',
    descriptionTitle: '**描述**',
    noRelations: '该实体还没有关系。',
    relationsHeader: '**关系**（共 {{count}} 条）',
    relationLine: '  {{arrow}} {{type}} {{peer}}{{description}}',
    relationDescription: '：{{description}}',
    relationsTruncated: '（仅显示前 {{shown}} 条，共 {{total}} 条；可用 limit 调整）',
    semanticNote: '语义检索未生效：{{note}}'
  }
}

export const enUSDocsToolTexts: typeof zhCNDocsToolTexts = {
  listSeparator: ', ',

  docs: {
    searchCount_one: '{{count}} result',
    searchCount_other: '{{count}} results',
    searchHeader: '**Search "{{query}}"** ({{count}} · {{mode}})\n',
    searchEmpty: 'No documents match "{{query}}".',
    searchSnippetLabel: 'Snippet: {{snippet}}',
    searchScoreLabel: 'relevance {{score}}',
    searchMatchedLabel: 'matched: {{fields}}',
    searchSemanticNote: 'Semantic recall unavailable: {{note}}',
    searchLexicalFailed:
      'Keyword search is unavailable right now, so these results may be incomplete; try again shortly.',
    searchIndexEmpty: 'The semantic index is empty; rebuild it in Settings → Graph.',
    listHeader: '**Documents** ({{count}})\n',
    listEmpty: 'No documents yet.',
    searchPage: 'Page {{page}}/{{pages}} (use the page parameter to paginate)',
    notFound: 'Document {{docId}} not found.',
    noContent: 'Document "{{title}}" has no content.',
    noContentRevision:
      'Document "{{title}}" has no content (revision {{revision}}, {{lineCount}} lines).',
    noHeadings: 'Document "{{title}}" has no heading structure.',
    headingNotFound: 'Heading ID "{{headingId}}" not found. Available headings: {{headings}}',
    headingAndRange:
      'headingId cannot be combined with startLine/endLine: use headingId for a section or startLine/endLine for a line range.',
    tagsLabel: 'Tags: {{tags}}',
    summaryLabel: 'Summary: {{summary}}',
    locationLabel: 'Location: {{path}}',
    hasImage: 'Has a cover image',
    tocCount_one: '{{count}} heading',
    tocCount_other: '{{count}} headings',
    tocHeader: "**{{title}}**'s table of contents ({{count}})\n",
    tocLine: '{{indent}}[{{headingId}}] {{hashes}} {{title}} (line {{line}})',
    getHeader: '**{{title}}** [{{docId}}]',
    getMeta: 'revision {{revision}} · {{lineCount}} lines',
    getRange: 'lines {{startLine}}–{{endLine}}',
    getTruncated: '\n(output truncated at line {{lastLine}}; continue with startLine={{nextLine}})',
    findHeader:
      '**Search "{{query}}" in document [{{docId}}] "{{title}}"** ({{count}} · revision {{revision}})',
    findCount_one: '{{count}} match',
    findCount_other: '{{count}} matches',
    findEmpty: 'No "{{query}}" found in document [{{docId}}] "{{title}}" (revision {{revision}}).',
    findMatch: '  line {{line}}, columns {{column}}–{{endColumn}}: {{text}}',
    findMatchMultiLine:
      '  line {{line}} column {{column}} – line {{endLine}} column {{endColumn}}: {{text}}',
    findContext: '  context:\n{{snippet}}',
    findTruncated: '(showing the first {{shown}} of {{total}} matches; adjust maxMatches)',
    created: 'Document created! ID: {{id}}, title: "{{title}}", revision {{revision}}.',
    moved: 'Document [{{docId}}] moved from "{{from}}" to "{{to}}".',
    noFieldsToUpdate: 'No fields to update.',
    updated: 'Document [{{docId}}] "{{title}}" updated (revision {{revision}}).',
    deleted: 'Document [{{docId}}] "{{title}}" permanently deleted.',
    missingParam: 'Missing parameter: {{param}}.',
    titleRequired: 'Title cannot be empty.',
    noChange: 'Document [{{docId}}] "{{title}}" is unchanged (revision {{revision}}).',
    dryRunDone:
      'Preview (not written): document [{{docId}}] "{{title}}" would change at line {{startLine}}, ' +
      '-{{removed}} / +{{added}} lines ({{total}} lines total).',
    editDone:
      'Document [{{docId}}] "{{title}}" updated at line {{startLine}}, ' +
      '-{{removed}} / +{{added}} lines ({{total}} lines total, revision {{revision}}).',
    changePreview:
      'Change preview:\n- old (from line {{oldStart}}):\n{{oldText}}\n+ new (from line {{newStart}}):\n{{newText}}',
    revisionMismatch:
      'Document [{{docId}}] was changed elsewhere (expected revision {{expected}}, current {{actual}}). Re-read it before editing.',
    patchEmpty: 'No edits were provided (edits is empty).',
    patchEditFailed: 'Edit #{{index}} failed: {{message}}',
    editErrors: {
      lineOutOfRange: 'Line {{line}} is out of range (document has {{lineCount}} lines).',
      rangeOutOfRange:
        'Line range {{startLine}}–{{endLine}} is invalid (document has {{lineCount}} lines).',
      columnOutOfRange:
        'Line {{line}} has {{length}} characters; column range {{startColumn}}–{{endColumn}} is invalid.',
      expectedOldLines:
        'Lines {{startLine}}–{{endLine}} do not match expectedOld. Current content:\n{{actual}}',
      expectedOldRange:
        'Line {{line}} columns {{startColumn}}–{{endColumn}} do not match expectedOld. Current content: {{actual}}',
      emptyQuery: 'The query/text to replace cannot be empty.',
      noMatch: 'No match for "{{query}}".',
      ambiguousMatch:
        'Found {{count}} matches for "{{query}}"; specify occurrence (which match) or all=true.',
      occurrenceOutOfRange: 'occurrence={{occurrence}} is out of range ({{count}} matches).',
      invalidRegex: 'Invalid regular expression: {{message}}',
      emptyEdit: 'The edit content is empty.',
      missingNewText:
        'The edit is missing newText ({{type}}); pass an explicit empty string "" to delete.',
      unknownEditType: 'Unknown edit type: {{type}}',
      failed: 'Edit failed: {{message}}'
    },
    unknownCommand: 'Unknown command: {{command}}.'
  },

  graph: {
    searchHeader: '**Knowledge graph search "{{query}}"**\n',
    searchSummary: '{{count}} · {{scopes}} scopes matched',
    searchEmpty: 'No entities related to "{{query}}" were found in the knowledge graph.',
    listHeader: '**Graph entities**\n',
    listEmpty: 'The knowledge graph has no entities yet.',
    scopeTitleLabel: '  {{title}}:',
    aliasSuffix: ' (aliases: {{aliases}})',
    confidenceSuffix: ' (confidence {{percent}}%)',
    confidenceValue: 'confidence {{percent}}%',
    entityCount_one: '{{count}} entity',
    entityCount_other: '{{count}} entities',
    descriptionLabel: 'Description: ',
    sourceDocsLabel: 'Source documents: {{docs}}',
    entityNotFound: 'Graph entity {{entityId}} not found.',
    entityHeader: '**{{name}}** [{{entityId}}] ({{scope}})',
    entityMeta: 'Type: {{type}} · {{confidence}}',
    aliasLine: 'Aliases: {{aliases}}',
    propertiesLine: 'Properties: {{properties}}',
    descriptionTitle: '**Description**',
    noRelations: 'This entity has no relations yet.',
    relationsHeader: '**Relations** ({{count}} total)',
    relationLine: '  {{arrow}} {{type}} {{peer}}{{description}}',
    relationDescription: ': {{description}}',
    relationsTruncated: '(showing the first {{shown}} of {{total}}; adjust limit)',
    semanticNote: 'Semantic recall unavailable: {{note}}'
  }
}

export function getDocsToolTexts(): typeof zhCNDocsToolTexts {
  return getMainLanguage() === 'en-US' ? enUSDocsToolTexts : zhCNDocsToolTexts
}
