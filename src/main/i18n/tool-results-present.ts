import { getMainLanguage } from './index'

/**
 * Texts for the `present` (turn deliverables) tool.
 *
 * Same convention as the other `tool-results-*` modules: Chinese is the source language and the
 * English tree is checked with `typeof`.
 * List items and errors follow the UI language; paths and document titles themselves are data and
 * are not translated.
 */
export const zhCNPresentToolTexts = {
  empty: '文件路径或资料库文档 ID 不能为空。',
  both: '每个交付项只能二选一：工作区文件路径，或资料库文档 ID。',
  tooMany: '一次最多声明 {{max}} 个交付项（收到 {{count}} 个）。',
  noWorkspace: '当前会话没有工作区，present 只能声明工作区内的文件或资料库文档。',
  escape: '路径必须位于工作区内: {{path}}',
  missing: '文件不存在: {{path}}',
  notFile: '路径不是文件: {{path}}',
  missingDoc: '资料库文档不存在: {{id}}',
  docLookupFailed: '无法读取资料库文档 [{{id}}]: {{message}}',
  /** Declaration succeeded: {{list}} is a one-line summary per deliverable */
  presented: '已声明 {{count}} 个交付项（回合结束后用户会看到它们）：\n{{list}}',
  item: '- {{path}}{{description}}',
  docItem: '- 资料库文档 [{{id}}]《{{title}}》{{description}}',
  /** Note shown when the path needs fixing (virtual paths start with /) */
  hint: '请使用工作区内的虚拟路径（如 /docs/report.pdf）；若交付物是知识库文档，请改传它的 documentId（materials_docs_write / materials_docs_read 返回的 ID），不要为它编造工作区路径。'
}

export const enUSPresentToolTexts: typeof zhCNPresentToolTexts = {
  empty: 'The file path or knowledge-base document id must not be empty.',
  both: 'Each deliverable must be either a workspace file path or a knowledge-base document id, not both.',
  tooMany: 'At most {{max}} deliverables can be declared at once (got {{count}}).',
  noWorkspace:
    'This session has no workspace, so present can only declare workspace files or knowledge-base documents.',
  escape: 'The path must stay inside the workspace: {{path}}',
  missing: 'The file does not exist: {{path}}',
  notFile: 'The path is not a file: {{path}}',
  missingDoc: 'The knowledge-base document does not exist: {{id}}',
  docLookupFailed: 'Could not read knowledge-base document [{{id}}]: {{message}}',
  presented:
    'Declared {{count}} deliverable(s); the user sees them after the turn ends:\n{{list}}',
  item: '- {{path}}{{description}}',
  docItem: '- Knowledge-base document [{{id}}] "{{title}}"{{description}}',
  hint: 'Use a workspace virtual path such as /docs/report.pdf. If the deliverable is a knowledge-base document, pass its documentId (the ID printed by materials_docs_write / materials_docs_read) instead of inventing a workspace path for it.'
}

/** Return the present tool texts for the current UI language */
export function getPresentToolTexts(): typeof zhCNPresentToolTexts {
  return getMainLanguage() === 'en-US' ? enUSPresentToolTexts : zhCNPresentToolTexts
}
