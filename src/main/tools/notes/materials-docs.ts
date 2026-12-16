/**
 * Document tools of the materials organization — split into four by **intent**, not just domain.
 *
 * History: `manage_materials` (one 35-command entry) → four domain tools (`materials_docs` +
 * todos / folders / graph) on 2026-11-28 → `materials_docs` split again into search / read / write /
 * edit because its 14 commands still mixed four very different parameter sets (search paging,
 * whole-document writes, line/column edits, batch patches). Now each document tool only declares
 * the fields its commands actually use, and the model can pick the tool from the verb alone.
 *
 * All four, like the other domains, stay behind the single `materials-tools` picker entry
 * (see MATERIALS_TOOL_GROUP in shared/harness/mcp.ts); the UI never shows them one by one.
 */
import * as z from 'zod/v4'
import { tool } from '../../ai/tools'
import type { StructuredToolInterface } from '../../ai/tools'
import type { DocEdit } from './doc-edit'
import {
  createDocHandler,
  deleteDocHandler,
  deleteDocLinesHandler,
  deleteDocRangeHandler,
  findInDocHandler,
  getDocHandler,
  getDocTocHandler,
  insertDocTextHandler,
  moveDocHandler,
  patchDocHandler,
  replaceDocLinesHandler,
  replaceDocRangeHandler,
  replaceDocTextHandler,
  searchDocsHandler,
  updateDocHandler
} from './docs'
import { missingParamText, tagsInputSchema } from './materials-shared'
import { COVER_FIELD_DESCRIPTION, COVER_TOOL_NOTE } from './materials-cover'

export const MATERIALS_DOCS_SEARCH_TOOL = 'materials_docs_search'
export const MATERIALS_DOCS_READ_TOOL = 'materials_docs_read'
export const MATERIALS_DOCS_WRITE_TOOL = 'materials_docs_write'
export const MATERIALS_DOCS_EDIT_TOOL = 'materials_docs_edit'

// ============================================================================
// Search — cross-document full-text search (no command: the tool is the operation)
// ============================================================================

const SEARCH_DESCRIPTION = `Search documents in the unified library (titles, summaries, tags and full body) and return ranked document IDs with the matching snippet and location.

Pass the user's own words as the query: the search combines keyword ranking with semantic recall when an embedding model is configured, so it also finds documents that do not contain the exact phrase. Results include a relevance score, the fields that matched and a snippet; use the returned docId with materials_docs_read (outline/body) or materials_docs_edit (line/text edits).

Omit query (or pass an empty string) to list the most recently updated documents as an index. Paginate with page / pageSize (defaults 1 / 10, pageSize max 50). Narrow to one library with libraryId, or to a folder subtree with folderId (the folder and its nested subfolders). Use materials_folders to discover library/folder IDs.`

const searchSchema = z.object({
  query: z
    .string()
    .optional()
    .describe(
      'Natural-language or keyword query over title/summary/tags/body; omit or leave empty to list documents'
    ),
  libraryId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Only search documents placed in this library'),
  folderId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Only search documents in this folder and its nested subfolders'),
  page: z.number().int().min(1).optional().describe('Page number (default 1)'),
  pageSize: z.number().int().min(1).max(50).optional().describe('Page size (default 10, max 50)')
})

type SearchParams = z.infer<typeof searchSchema>

async function dispatchSearch(params: SearchParams): Promise<string> {
  return searchDocsHandler({
    query: params.query,
    page: params.page,
    pageSize: params.pageSize,
    libraryId: params.libraryId,
    folderId: params.folderId
  })
}

export function buildMaterialsDocsSearchTool(): StructuredToolInterface {
  return tool(dispatchSearch, {
    name: MATERIALS_DOCS_SEARCH_TOOL,
    isConcurrencySafe: () => true,
    description: SEARCH_DESCRIPTION,
    schema: searchSchema
  })
}

// ============================================================================
// Read — outline / body / find inside one document
// ============================================================================

const COMMANDS = ['doc.toc', 'doc.get', 'doc.find'] as const

const READ_DESCRIPTION = `Materials · document read — open a document or locate content inside it. Results include the document's library/folder location.

  doc.toc   heading tree with line numbers and revision: docId
  doc.get   read the body (line numbers by default, returns revision): docId, headingId? or startLine?/endLine?, maxChars?
  doc.find  search inside the document, returning line/column (code point) and context: docId, query, regex?, caseSensitive?, contextLines?, maxMatches?

For large documents read by startLine/endLine or headingId; the revision returned by doc.get / doc.find can be passed to
materials_docs_write / materials_docs_edit as expectedRevision to avoid overwriting concurrent edits. Line and column numbers are 1-based;
columns count Unicode characters.`

const readSchema = z.object({
  command: z.enum(COMMANDS).describe('Operation to run; see the tool description'),
  docId: z.number().int().positive().optional().describe('Document ID'),
  headingId: z.string().optional().describe('[doc.get] Heading ID from doc.toc (e.g. h-2)'),
  startLine: z.number().int().min(1).optional().describe('[doc.get] Start line (1-based)'),
  endLine: z.number().int().min(1).optional().describe('[doc.get] End line (1-based, inclusive)'),
  maxChars: z
    .number()
    .int()
    .min(1000)
    .max(200000)
    .optional()
    .describe('[doc.get] Max output characters (default 30000)'),
  query: z.string().optional().describe('[doc.find] Search text'),
  regex: z.boolean().optional().describe('[doc.find] Treat query as a regular expression'),
  caseSensitive: z
    .boolean()
    .optional()
    .describe('[doc.find] Case-sensitive search (default false)'),
  contextLines: z
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe('[doc.find] Context lines around each match'),
  maxMatches: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('[doc.find] Max matches to show (default 20)')
})

type ReadParams = z.infer<typeof readSchema>

async function dispatchRead(params: ReadParams): Promise<string> {
  const p = params as Record<string, unknown>
  switch (params.command) {
    case 'doc.toc':
      return missingParamText(p, ['docId']) || getDocTocHandler({ docId: params.docId! })
    case 'doc.get':
      return (
        missingParamText(p, ['docId']) ||
        getDocHandler({
          docId: params.docId!,
          headingId: params.headingId,
          startLine: params.startLine,
          endLine: params.endLine,
          maxChars: params.maxChars
        })
      )
    case 'doc.find':
      return (
        missingParamText(p, ['docId', 'query']) ||
        findInDocHandler({
          docId: params.docId!,
          query: params.query!,
          regex: params.regex,
          caseSensitive: params.caseSensitive,
          maxMatches: params.maxMatches,
          contextLines: params.contextLines
        })
      )
    default:
      return `Unknown command: ${String(params.command)}`
  }
}

export function buildMaterialsDocsReadTool(): StructuredToolInterface {
  return tool(dispatchRead, {
    name: MATERIALS_DOCS_READ_TOOL,
    isConcurrencySafe: () => true,
    description: READ_DESCRIPTION,
    schema: readSchema
  })
}

// ============================================================================
// Write — create / whole-document update / delete
// ============================================================================

const WRITE_COMMANDS = ['doc.create', 'doc.update', 'doc.move', 'doc.delete'] as const

const WRITE_DESCRIPTION = `Materials · document write — create a whole document in a library folder, update it or its metadata, move it, or delete it.

  doc.create  create: title, cover (REQUIRED), summary?, tags? (string array or JSON array string), content?, libraryId?, folderId? or folderPath?
              (location defaults to the default library root; folderPath uses "/" between names, e.g. "Finance/2026-11")
  doc.update  whole document or metadata update: docId, title?, summary?, tags?, content?, cover?, expectedRevision?
  doc.move    move to another folder/library: docId, libraryId?, folderId? or folderPath? (at least one target; libraryId alone = library root)
  doc.delete  delete (irreversible): docId

To change one line or fragment do not rewrite the whole document; use materials_docs_edit. doc.update accepts expectedRevision
(returned by materials_docs_read) and rejects a mismatch, avoiding overwrites of concurrent edits from the editor or other tools.

${COVER_TOOL_NOTE}`

const writeSchema = z.object({
  command: z.enum(WRITE_COMMANDS).describe('Operation to run; see the tool description'),
  docId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('[doc.update/doc.move/doc.delete] Document ID'),
  title: z.string().optional().describe('[doc.create/doc.update] Title'),
  summary: z.string().optional().describe('[doc.create/doc.update] Summary/description'),
  tags: tagsInputSchema
    .nullable()
    .optional()
    .describe('Tags as a string array or JSON array string, e.g. ["tag1","tag2"]'),
  content: z.string().optional().describe('[doc.create/doc.update] Full body content (Markdown)'),
  cover: z
    .string()
    .nullable()
    .optional()
    .describe(`[doc.create/doc.update] ${COVER_FIELD_DESCRIPTION}`),
  libraryId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('[doc.create/doc.move] Target library ID'),
  folderId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('[doc.create/doc.move] Target folder ID'),
  folderPath: z
    .string()
    .optional()
    .describe('[doc.create/doc.move] Target folder path using "/" (empty or "/" = library root)'),
  expectedRevision: z
    .string()
    .optional()
    .describe(
      '[doc.update] Revision from materials_docs_read; mismatches abort to avoid overwriting concurrent edits'
    )
})

type WriteParams = z.infer<typeof writeSchema>

async function dispatchWrite(params: WriteParams): Promise<string> {
  const p = params as Record<string, unknown>
  switch (params.command) {
    case 'doc.create':
      return (
        missingParamText(p, ['title']) ||
        createDocHandler({
          title: params.title!,
          summary: params.summary,
          tags: params.tags,
          content: params.content,
          cover: params.cover,
          libraryId: params.libraryId,
          folderId: params.folderId,
          folderPath: params.folderPath
        })
      )
    case 'doc.update':
      return (
        missingParamText(p, ['docId']) ||
        updateDocHandler({
          docId: params.docId!,
          title: params.title,
          summary: params.summary,
          tags: params.tags,
          content: params.content,
          cover: params.cover,
          expectedRevision: params.expectedRevision
        })
      )
    case 'doc.move':
      return (
        missingParamText(p, ['docId']) ||
        moveDocHandler({
          docId: params.docId!,
          libraryId: params.libraryId,
          folderId: params.folderId,
          folderPath: params.folderPath
        })
      )
    case 'doc.delete':
      return missingParamText(p, ['docId']) || deleteDocHandler({ docId: params.docId! })
    default:
      return `Unknown command: ${String(params.command)}`
  }
}

export function buildMaterialsDocsWriteTool(): StructuredToolInterface {
  return tool(dispatchWrite, {
    name: MATERIALS_DOCS_WRITE_TOOL,
    description: WRITE_DESCRIPTION,
    schema: writeSchema
  })
}

// ============================================================================
// Edit — fine-grained line / range / text-fragment edits + atomic batch patch
// ============================================================================

const EDIT_COMMANDS = [
  'doc.replace_lines',
  'doc.replace_text',
  'doc.replace_range',
  'doc.insert',
  'doc.delete_lines',
  'doc.delete_range',
  'doc.patch'
] as const

const EDIT_DESCRIPTION = `Materials · document edit — edit by line / in-line column range / text fragment without rewriting the whole document.

  doc.replace_lines replace a line range: docId, startLine, endLine, newText (empty string = delete those lines), expectedOld?
  doc.replace_text  replace a text fragment: docId, oldText, newText, all?/occurrence?, startLine?/endLine?, regex?, caseSensitive?
  doc.replace_range replace a column range within one line: docId, line, startColumn?, endColumn?, newText, expectedOld?
  doc.insert        insert text: docId, position(at|before|after|start|end), line?, column?, newText
  doc.delete_lines  delete a line range: docId, startLine, endLine, expectedOld?
  doc.delete_range  delete a column range within one line: docId, line, startColumn?, endColumn?, expectedOld?
  doc.patch         batch edit (atomic): docId, edits:[{type,...}], expectedRevision?, dryRun?

Recommended flow: materials_docs_read doc.get (note the revision and line numbers) → doc.find to locate → replace_lines /
replace_text / replace_range (safer with expectedOld); submit several edits with one doc.patch (applied in order, line numbers
refer to the state after the previous edit). Every edit supports dryRun=true (preview only) and accepts expectedRevision (returned
by doc.get/doc.find); a mismatch rejects the write. Line and column numbers are 1-based; columns count Unicode characters.`

const docEditSchema = z.object({
  type: z
    .enum([
      'replace_lines',
      'replace_text',
      'replace_range',
      'insert',
      'delete_lines',
      'delete_range'
    ])
    .describe(
      'Edit type. replace_lines: startLine/endLine/newText; replace_text: oldText/newText (+all/occurrence/startLine/endLine); replace_range: line/startColumn/endColumn/newText; insert: position/line/column/newText; delete_lines: startLine/endLine; delete_range: line/startColumn/endColumn'
    ),
  startLine: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_lines/delete_lines/replace_text] First line (1-based)'),
  endLine: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_lines/delete_lines/replace_text] Last line (1-based, inclusive)'),
  line: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_range/delete_range/insert] Target line (1-based)'),
  startColumn: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_range/delete_range] First character (1-based)'),
  endColumn: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_range/delete_range] Last character (1-based, inclusive)'),
  position: z
    .enum(['at', 'before', 'after', 'start', 'end'])
    .optional()
    .describe(
      '[insert] at=inside line at column; before/after=insert whole line(s); start/end=document start/end'
    ),
  oldText: z.string().optional().describe('[replace_text] Exact text to find'),
  newText: z
    .string()
    .optional()
    .describe('Replacement/inserted text (may contain newlines; empty deletes, but do not omit)'),
  expectedOld: z
    .string()
    .optional()
    .describe('Optional exact current text of the edited range; mismatches abort the edit'),
  all: z.boolean().optional().describe('[replace_text] Replace all matches'),
  occurrence: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_text] Replace only the Nth match')
})

const editSchema = z.object({
  command: z.enum(EDIT_COMMANDS).describe('Operation to run; see the tool description'),
  docId: z.number().int().positive().optional().describe('Document ID'),
  startLine: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_lines/delete_lines/replace_text] First line (1-based)'),
  endLine: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_lines/delete_lines/replace_text] Last line (1-based, inclusive)'),
  line: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_range/delete_range/insert] Target line (1-based)'),
  startColumn: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_range/delete_range] First character (1-based)'),
  endColumn: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[replace_range/delete_range] Last character (1-based, inclusive)'),
  column: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[doc.insert] Insertion column (1-based; line length+1 appends)'),
  position: z
    .enum(['at', 'before', 'after', 'start', 'end'])
    .optional()
    .describe(
      '[doc.insert] at=inside line at column; before/after=insert whole line(s); start/end=document start/end'
    ),
  oldText: z.string().optional().describe('[doc.replace_text] Exact text to find'),
  newText: z
    .string()
    .optional()
    .describe(
      '[doc.replace_*/insert] Replacement or inserted text; pass an empty string to delete, but do not omit it'
    ),
  all: z.boolean().optional().describe('[doc.replace_text] Replace all matches'),
  occurrence: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('[doc.replace_text] Replace only the Nth match'),
  regex: z
    .boolean()
    .optional()
    .describe('[doc.replace_text] Treat oldText as a regular expression'),
  caseSensitive: z
    .boolean()
    .optional()
    .describe('[doc.replace_text] Case-sensitive search (default false)'),
  expectedOld: z
    .string()
    .optional()
    .describe(
      '[doc.replace_*/delete_*] Optional exact current text of the range; mismatches abort'
    ),
  expectedRevision: z
    .string()
    .optional()
    .describe(
      '[doc.edit/patch] Revision from materials_docs_read; mismatches abort to avoid overwriting concurrent edits'
    ),
  dryRun: z.boolean().optional().describe('[doc.edit/patch] Preview only, do not write'),
  edits: z
    .array(docEditSchema)
    .optional()
    .describe('[doc.patch] Ordered edits (line numbers refer to the document after previous edits)')
})

type EditParams = z.infer<typeof editSchema>

async function dispatchEdit(params: EditParams): Promise<string> {
  const p = params as Record<string, unknown>
  switch (params.command) {
    case 'doc.replace_lines':
      return (
        missingParamText(p, ['docId', 'startLine', 'endLine']) ||
        replaceDocLinesHandler({
          docId: params.docId,
          startLine: params.startLine,
          endLine: params.endLine,
          newText: params.newText,
          expectedOld: params.expectedOld,
          expectedRevision: params.expectedRevision,
          dryRun: params.dryRun
        })
      )
    case 'doc.replace_text':
      return (
        missingParamText(p, ['docId', 'oldText']) ||
        replaceDocTextHandler({
          docId: params.docId,
          oldText: params.oldText,
          newText: params.newText,
          all: params.all,
          occurrence: params.occurrence,
          startLine: params.startLine,
          endLine: params.endLine,
          regex: params.regex,
          caseSensitive: params.caseSensitive,
          expectedRevision: params.expectedRevision,
          dryRun: params.dryRun
        })
      )
    case 'doc.replace_range':
      return (
        missingParamText(p, ['docId', 'line']) ||
        replaceDocRangeHandler({
          docId: params.docId,
          line: params.line,
          startColumn: params.startColumn,
          endColumn: params.endColumn,
          newText: params.newText,
          expectedOld: params.expectedOld,
          expectedRevision: params.expectedRevision,
          dryRun: params.dryRun
        })
      )
    case 'doc.insert':
      return (
        missingParamText(p, ['docId', 'newText']) ||
        insertDocTextHandler({
          docId: params.docId,
          position: params.position,
          line: params.line,
          column: params.column,
          newText: params.newText,
          expectedRevision: params.expectedRevision,
          dryRun: params.dryRun
        })
      )
    case 'doc.delete_lines':
      return (
        missingParamText(p, ['docId', 'startLine', 'endLine']) ||
        deleteDocLinesHandler({
          docId: params.docId,
          startLine: params.startLine,
          endLine: params.endLine,
          expectedOld: params.expectedOld,
          expectedRevision: params.expectedRevision,
          dryRun: params.dryRun
        })
      )
    case 'doc.delete_range':
      return (
        missingParamText(p, ['docId', 'line']) ||
        deleteDocRangeHandler({
          docId: params.docId,
          line: params.line,
          startColumn: params.startColumn,
          endColumn: params.endColumn,
          expectedOld: params.expectedOld,
          expectedRevision: params.expectedRevision,
          dryRun: params.dryRun
        })
      )
    case 'doc.patch':
      return (
        missingParamText(p, ['docId']) ||
        patchDocHandler({
          docId: params.docId,
          edits: params.edits as unknown as DocEdit[],
          expectedRevision: params.expectedRevision,
          dryRun: params.dryRun
        })
      )
    default:
      return `Unknown command: ${String(params.command)}`
  }
}

export function buildMaterialsDocsEditTool(): StructuredToolInterface {
  return tool(dispatchEdit, {
    name: MATERIALS_DOCS_EDIT_TOOL,
    description: EDIT_DESCRIPTION,
    schema: editSchema
  })
}
