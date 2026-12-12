import logger from 'electron-log'
import { dialog } from 'electron'
import * as fs from 'fs'
import { randomBytes } from 'crypto'
import { dirname, isAbsolute, join, relative, resolve } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import * as cheerio from 'cheerio'
import mammoth from 'mammoth'
import TurndownService from 'turndown'
import { JSDOM } from 'jsdom'
import { Readability } from '@mozilla/readability'
import { mainMessages } from '../../i18n'
import { workspaceImageDataUrl } from '../../services/harness/workspace-image'
import { MAX_DOCUMENT_FILE_BYTES } from '../../runtime/harness/document-extract'
import type { IpcHandlerMap } from '../register'
import { deleteNodePosition } from '../../database/mapper/notes/node-position'
import {
  getDocById,
  getAllDocs,
  getDocPage,
  addDoc,
  updateDoc,
  deleteDoc,
  getDocIdsByTimeRange,
  deleteDocsByTimeRange,
  DocRow
} from '../../database/mapper/notes/document'

/* ════════════════════════════════════════════════════════════════════════
   Import / export policies
   ════════════════════════════════════════════════════════════════════════ */

/**
 * Per-file import cap. Single-sourced from the shared document policy (N-07): the same 25 MB
 * limit guards the harness `read_document` tool (`MAX_DOCUMENT_FILE_BYTES` in
 * `runtime/harness/document-extract.ts`). The import path is a UI action, so an oversized file
 * must be refused with a readable error instead of freezing the renderer on a huge body.
 */
export const MAX_IMPORT_FILE_BYTES = MAX_DOCUMENT_FILE_BYTES

/**
 * Inline (data URL) limit for one image referenced by an imported HTML file. The document body
 * lives in the database and is re-parsed by the editor, so only small local images are embedded;
 * larger images keep their original source (unchanged from the pre-fix behaviour).
 */
export const MAX_IMPORT_INLINE_IMAGE_BYTES = 2 * 1024 * 1024

/** Windows filename component limit is 255 bytes; leave headroom for the `.md` extension. */
const MAX_EXPORT_FILENAME_BYTES = 200

/** Characters that are illegal in a Windows filename (the save dialog runs on every platform). */
const ILLEGAL_FILENAME_CHARS = /[<>:"/\\|?*]/g

/** Replace C0/DEL control characters (they are legal in JS strings but not in filenames). */
function stripControlCharacters(value: string): string {
  let out = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    out += code < 0x20 || code === 0x7f ? ' ' : char
  }
  return out
}

/** Windows reserved device names must not be suggested as a filename. */
const WINDOWS_RESERVED_FILENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

/** How many leading bytes are inspected for a binary signature / NUL byte. */
const BINARY_SNIFF_BYTES = 8192

const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b]) // "PK"
const OLE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

/** Byte-order marks that identify a text import's encoding. */
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf])
const UTF16LE_BOM = Buffer.from([0xff, 0xfe])
const UTF16BE_BOM = Buffer.from([0xfe, 0xff])

/** Decodes UTF-8 strictly; throws on invalid byte sequences (used as a binary-content check). */
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true })
const utf16LeDecoder = new TextDecoder('utf-16le')
const utf16BeDecoder = new TextDecoder('utf-16be')

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Readable import failure. English on purpose: the renderer currently maps every import failure
 * to the localized generic toast, so this text is diagnostics (logs/tests), never mojibake.
 * The localized `notes.doc.importFailed` toast plus dedicated keys would need i18n changes (the
 * needed keys are listed in the fix report, not edited here).
 */
function importError(message: string): Error {
  return new Error(`Notes import rejected: ${message}`)
}

type BinarySignature = 'zip' | 'pdf' | 'ole'

/** Detect the binary container signatures Notes import must not read as text. */
function sniffBinarySignature(buffer: Buffer): BinarySignature | null {
  const head = buffer.subarray(0, Math.min(buffer.length, BINARY_SNIFF_BYTES))
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf'
  if (head.subarray(0, OLE_SIGNATURE.length).equals(OLE_SIGNATURE)) return 'ole'
  if (head.subarray(0, ZIP_SIGNATURE.length).equals(ZIP_SIGNATURE)) return 'zip'
  return null
}

/** Human-readable reason for a binary/unsupported file selected via the import dialog. */
function unsupportedContentReason(ext: string, signature: BinarySignature | null): string {
  if (signature === 'pdf' || ext === 'pdf') {
    return 'PDF files are not supported by the Notes importer.'
  }
  if (ext === 'xlsx' || ext === 'xls') {
    return 'Excel workbooks are not supported by the Notes importer; convert the sheet to Markdown or CSV first.'
  }
  if (ext === 'pptx' || ext === 'ppt') {
    return 'PowerPoint presentations are not supported by the Notes importer.'
  }
  if (ext === 'doc' || ext === 'dot' || signature === 'ole') {
    return 'legacy Office binary formats (.doc/.xls/.ppt) are not supported; re-save the file as .docx first.'
  }
  if (ext === 'zip' || signature === 'zip') {
    return 'the content is a ZIP-based document (for example .docx/.xlsx/.pptx or a plain .zip), not UTF-8 text. Please check the file extension.'
  }
  return 'the content is binary data, not UTF-8 text.'
}

/** Readable reason for non-UTF-8 legacy text (a zh-CN product still meets GBK/GB18030 files). */
function unsupportedEncodingReason(): string {
  return 'the content is binary data or legacy-encoded text, not UTF-8 text (GBK/GB18030 files must be re-saved as UTF-8, or UTF-16 with a BOM).'
}

/**
 * Decode a text import (N-06).
 *
 * Policy: UTF-8 is the storage encoding; UTF-16 text files are transcoded when their byte-order
 * mark identifies the endianness (common for Windows-generated `.txt`/`.md` files); a UTF-8 BOM is
 * stripped so the stored body does not start with U+FEFF. Everything else that is not valid UTF-8
 * is rejected with a readable reason (the previous behaviour decoded it as U+FFFD mojibake, and a
 * GBK heuristic would risk corrupting legacy Latin-1 files — the honest reject names the fix).
 */
export function decodeImportText(buffer: Buffer): string {
  if (buffer.subarray(0, UTF16LE_BOM.length).equals(UTF16LE_BOM)) {
    return utf16LeDecoder.decode(buffer.subarray(UTF16LE_BOM.length))
  }
  if (buffer.subarray(0, UTF16BE_BOM.length).equals(UTF16BE_BOM)) {
    return utf16BeDecoder.decode(buffer.subarray(UTF16BE_BOM.length))
  }
  const content = buffer.subarray(0, UTF8_BOM.length).equals(UTF8_BOM)
    ? buffer.subarray(UTF8_BOM.length)
    : buffer
  let text: string
  try {
    text = strictUtf8Decoder.decode(content)
  } catch {
    throw importError(unsupportedEncodingReason())
  }
  if (text.includes('\u0000')) {
    throw importError(unsupportedContentReason('', null))
  }
  return text
}

/**
 * Validate a chosen file for the Notes importer and decode its text before any conversion runs.
 *
 * - `.docx` must carry the ZIP package signature (otherwise mammoth only produces an opaque
 *   "corrupted zip" error); it is converted by mammoth, so no text is returned for it;
 * - every other branch must decode to real text: binary payloads are rejected instead of being
 *   stored as U+FFFD mojibake (old behaviour for files picked via the "All files" filter), and
 *   UTF-16 files with a BOM are transcoded rather than rejected (N-06).
 *
 * @returns the decoded text, or `null` for `.docx` (the caller runs the DOCX converter).
 */
function readImportableContent(ext: string, buffer: Buffer): string | null {
  const signature = sniffBinarySignature(buffer)
  if (ext === 'docx') {
    if (signature !== 'zip') {
      throw importError(
        'the file is not a valid .docx document (missing the ZIP package signature).'
      )
    }
    return null
  }
  if (signature) {
    throw importError(unsupportedContentReason(ext, signature))
  }
  return decodeImportText(buffer)
}

/**
 * Sanitize a document title into a safe suggested filename (without extension).
 *
 * Replaces characters Windows/POSIX reject, drops trailing dots/spaces, escapes reserved device
 * names and bounds the UTF-8 length so the save dialog receives a name the OS can actually create.
 */
export function sanitizeExportFileName(title: string | null | undefined): string {
  const cleaned = stripControlCharacters((title ?? '').replace(ILLEGAL_FILENAME_CHARS, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  let result = ''
  for (const char of cleaned) {
    if (Buffer.byteLength(result + char, 'utf8') > MAX_EXPORT_FILENAME_BYTES) break
    result += char
  }
  result = result.trim().replace(/[. ]+$/g, '')
  if (!result) return 'document'
  return WINDOWS_RESERVED_FILENAME.test(result) ? `_${result}` : result
}

/** Save-dialog default path for a document export (`<sanitized title>.md`). */
export function buildExportDefaultPath(title: string | null | undefined): string {
  return `${sanitizeExportFileName(title)}.md`
}

/* ════════════════════════════════════════════════════════════════════════
   HTML -> Markdown conversion (DOCX via mammoth, HTML articles via Readability)
   ════════════════════════════════════════════════════════════════════════ */

/** A token occupies the place of a converted table/image so Turndown leaves it untouched. */
interface MarkdownToken {
  token: string
  markdown: string
}

interface MarkdownTokenRegistry {
  add: (markdown: string) => string
  restore: (markdown: string) => string
}

/** Random per-conversion tag for the placeholder tokens (24 hex chars). */
function createTokenTag(): string {
  return randomBytes(12).toString('hex')
}

/**
 * Placeholder registry: tables/images are serialized locally (Turndown has no GFM table rules and
 * its default image rule drops width/caption), replaced by inert text tokens, and substituted
 * back after Turndown ran. Tokens contain only letters/digits so Turndown never escapes them.
 *
 * N-02: the token used to be the guessable literal `RYTENCONVERTED<n>TOKEN`, so a document whose
 * own text contained that string had it replaced by a table/figure. The tag is now random per
 * conversion and checked against the document text, so imported text can neither collide with nor
 * forge a token.
 */
function createMarkdownTokenRegistry(sourceText: string): MarkdownTokenRegistry {
  const entries: MarkdownToken[] = []
  let tag = createTokenTag()
  while (sourceText.includes(tag)) tag = createTokenTag()
  const tokenPrefix = `RYTENCONVERTED${tag}T`
  return {
    add(markdown) {
      const token = `${tokenPrefix}${entries.length}TOKEN`
      entries.push({ token, markdown })
      return token
    },
    restore(markdown) {
      let out = markdown
      // Reverse order: an image is converted before the table that contains it, so a table's
      // serialized Markdown can embed an earlier image token. Restoring from the outside in
      // replaces the container first and then the tokens it introduced.
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index]
        out = out.split(entry.token).join(entry.markdown)
      }
      return out
    }
  }
}

/** Escape a table cell so its pipes cannot split the row (cell input is already Markdown). */
function gfmTableCell(value: string): string {
  return value.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')
}

/** GFM has no `colspan`; pad the row so the following columns keep their workbook/web positions. */
const MAX_DEGRADED_COLSPAN = 64

/** Serialize collected table rows as a GFM pipe table (header row + separator + body). */
function gfmTableFromRows(rows: string[][], headerIndex: number): string | null {
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0)
  if (columnCount === 0) return null
  const pad = (row: string[]): string[] => {
    const cells = [...row]
    while (cells.length < columnCount) cells.push('')
    return cells
  }
  const line = (row: string[]): string => `| ${pad(row).join(' | ')} |`
  const separator = line(new Array<string>(columnCount).fill('---'))
  if (headerIndex < 0) {
    // GFM always needs a header row; keep data rows as data and leave the header empty.
    return [line(new Array<string>(columnCount).fill('')), separator, ...rows.map(line)].join('\n')
  }
  const header = rows[headerIndex]
  const body = rows.filter((_, index) => index !== headerIndex)
  return [line(header), separator, ...body.map(line)].join('\n')
}

/** Convert every <table> in the document to GFM Markdown, replaced by a token. */
function replaceTablesWithTokens(
  $: cheerio.CheerioAPI,
  tokens: MarkdownTokenRegistry,
  turndown: TurndownService
): void {
  // A snapshot in document order: an outer table is converted before its (rare) nested tables.
  const tables = $('table').toArray()
  for (const table of tables) {
    const $table = $(table)
    const rows: { cells: string[]; fromHead: boolean; allHeaderCells: boolean }[] = []
    $table.find('tr').each((_, row) => {
      const $row = $(row)
      // Skip rows that belong to a nested table inside one of this table's cells.
      const owner = $row.parents('table').first().get(0)
      if (owner !== table) return
      const $cells = $row.children('th, td')
      const cells: string[] = []
      $cells.each((__, cell) => {
        // N-08: table cells used to be `cell.text()`, flattening links/bold/inline code. Run the
        // same Turndown rules over the cell's inner HTML so inline markup stays valid in-cell
        // Markdown; the block structure is flattened to one line (GFM cells have no blocks) and a
        // nested table is left to its own iteration.
        const $cell = $(cell).clone()
        $cell.find('table').remove()
        cells.push(gfmTableCell(turndown.turndown($cell.html() ?? '')))
        // GFM has no colspan: pad with empty cells so later columns keep their positions.
        const parsedSpan = Number.parseInt($(cell).attr('colspan') ?? '', 10)
        const colspan = Number.isFinite(parsedSpan)
          ? Math.min(MAX_DEGRADED_COLSPAN, Math.max(1, parsedSpan))
          : 1
        for (let extra = 1; extra < colspan; extra++) cells.push('')
      })
      const allHeaderCells = $cells.length > 0 && $cells.filter('th').length === $cells.length
      rows.push({
        cells,
        fromHead: $row.parents('thead').length > 0,
        allHeaderCells
      })
    })
    if (rows.length === 0) continue
    const headerIndex = rows.findIndex((row) => row.fromHead || row.allHeaderCells)
    const markdown = gfmTableFromRows(
      rows.map((row) => row.cells),
      headerIndex
    )
    if (!markdown) continue
    const token = tokens.add(markdown)
    $table.replaceWith($('<p></p>').text(token))
    logger.debug(`notes:doc-import: converted a ${rows.length}-row table`)
  }
}

interface ImportedImageSource {
  src: string
  alt: string
  title: string
  width: string | null
  height: string | null
  caption: string | null
  align: string | null
}

function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Escape Markdown link text (the image alt) so it cannot close or reshape the `![alt]` span.
 *
 * N-03: `alt="a]b"` used to be emitted verbatim and produced malformed Markdown
 * (`![a]b](…)`), mangling both the alt and the image on the next parse. The table-cell case
 * additionally needs `|` escaped so a pipe in the alt cannot split a GFM row.
 */
function escapeMarkdownAltText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/[[\]|]/g, '\\$&')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Escape a Markdown link title (`![alt](src "title")`). */
function escapeMarkdownLinkTitle(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim()
}

/**
 * Whether a text attribute can only be kept by the HTML image form.
 *
 * markdown-it's image `alt` rendering drops inline escape tokens (a CommonMark "stripped markup"
 * kludge), so alt text containing `[`, `]` or `\` loses those characters when the escaped
 * `![alt](src)` form is parsed back — N-03 reproduced exactly that for `a]b`. The editor parses
 * `<img …>` HTML directly, so the imported image uses the HTML form to keep the attribute verbatim;
 * alts without such characters keep the normal compact Markdown form.
 */
function requiresHtmlImageForm(image: ImportedImageSource): boolean {
  return /[[\]\\]/.test(image.alt) || /[[\]\\]/.test(image.title)
}

/** Serialize an imported image the same way the editor's Markdown serializer does. */
function markdownFromImportedImage(image: ImportedImageSource): string {
  if (image.caption || image.width || image.height || image.align || requiresHtmlImageForm(image)) {
    const attribute = (name: string, value: string | null): string =>
      value ? ` ${name}="${escapeHtmlAttribute(value)}"` : ''
    const htmlImage =
      `<img src="${escapeHtmlAttribute(image.src)}" alt="${escapeHtmlAttribute(image.alt)}"` +
      (image.title ? ` title="${escapeHtmlAttribute(image.title)}"` : '') +
      attribute('width', image.width) +
      attribute('height', image.height) +
      attribute('data-align', image.align) +
      '>'
    if (image.caption) {
      return (
        `<figure${attribute('data-align', image.align)}>${htmlImage}` +
        `<figcaption>${escapeHtmlText(image.caption)}</figcaption></figure>`
      )
    }
    return htmlImage
  }
  // Whitespace/angle brackets need the `<…>` destination form; otherwise escape parentheses so
  // they cannot terminate the destination early (same rule as the editor's image serializer).
  const markdownSource = /[\s<>]/.test(image.src)
    ? `<${image.src}>`
    : image.src.replace(/[()]/g, '\\$&')
  const title = image.title ? ` "${escapeMarkdownLinkTitle(image.title)}"` : ''
  return `![${escapeMarkdownAltText(image.alt)}](${markdownSource}${title})`
}

/** Resolve a saved-HTML image source to a local filesystem path, or null for non-file sources. */
function localImagePath(src: string, baseDir?: string): string | null {
  const withoutQuery = src.replace(/[?#].*$/, '')
  if (!withoutQuery) return null
  if (/^file:/i.test(withoutQuery)) {
    try {
      return fileURLToPath(withoutQuery)
    } catch {
      return null
    }
  }
  let decoded = withoutQuery
  try {
    decoded = decodeURIComponent(withoutQuery)
  } catch {
    // Keep the raw text; an invalid escape is not a reason to drop the image.
  }
  // Absolute OS paths (`C:\…`, UNC `\\server\…`) are used as-is.
  if (/^[a-z]:[\\/]/i.test(decoded) || decoded.startsWith('\\\\')) return decoded
  // A single leading separator means the site root in HTML; map it under the HTML file's folder.
  if (decoded.startsWith('/') || decoded.startsWith('\\')) {
    if (!baseDir) return null
    return join(baseDir, decoded.replace(/^[/\\]+/, ''))
  }
  return baseDir ? resolve(baseDir, decoded) : null
}

/**
 * Portable form of a local image reference that could not be inlined (N-05).
 *
 * Residual policy: oversized (>2 MB), missing and non-raster local images cannot become data URLs,
 * but keeping an absolute `file:///…` URL in the stored document embeds a machine-specific path
 * that breaks as soon as the document or the source folder moves. When the source sits under (or
 * beside) the imported file's folder, rewrite it to a forward-slash relative path — the stored
 * body then only depends on the original file layout. Sources that cannot be expressed relative to
 * the import (different volume / root) keep their original form; remote/data URLs are untouched.
 */
function portableResidualImageSource(original: string, filePath: string, baseDir?: string): string {
  if (!baseDir) return original
  const relativePath = relative(resolve(baseDir), resolve(filePath))
  if (!relativePath || isAbsolute(relativePath)) return original
  return relativePath.split(/[\\/]/).join('/')
}

/**
 * Make a reference to a local image usable from the stored document:
 * small local files are inlined as data URLs (the document body is portable and lives in the DB),
 * remote/data sources are kept as-is, and a missing/oversized/non-raster file falls back to a
 * relative portable reference where possible (N-05).
 */
function localizeImportImageSource(src: string, baseDir?: string): string {
  const trimmed = src.trim()
  if (!trimmed || /^(?:data|blob|https?):/i.test(trimmed)) return trimmed
  const filePath = localImagePath(trimmed, baseDir)
  if (!filePath) return trimmed
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_IMPORT_INLINE_IMAGE_BYTES) {
      return portableResidualImageSource(trimmed, filePath, baseDir)
    }
    const image = workspaceImageDataUrl(fs.readFileSync(filePath))
    if (!image?.dataUrl) return portableResidualImageSource(trimmed, filePath, baseDir)
    return image.dataUrl
  } catch (error) {
    logger.debug('notes:doc-import: image not inlined:', error)
    return portableResidualImageSource(trimmed, filePath, baseDir)
  }
}

interface HtmlToMarkdownOptions {
  /** Directory used to resolve relative image paths (the imported HTML file's folder). */
  baseDir?: string
}

/**
 * HTML -> Markdown for document import.
 *
 * Why this is not a bare Turndown service: Turndown has no table rules and its default image rule
 * keeps only src/alt/title, so DOCX/HTML tables used to arrive as loose paragraphs and image
 * sizing/captions were dropped. Tables are serialized to GFM here, images to the same
 * Markdown/`<figure>` forms the editor round-trips, and only the remaining markup goes through
 * Turndown.
 */
export function htmlToMarkdown(html: string, options: HtmlToMarkdownOptions = {}): string {
  const $ = cheerio.load(html)
  // The placeholder tag is collision-checked against the document's own text (N-02).
  const tokens = createMarkdownTokenRegistry($.root().text())
  const baseDir = options.baseDir
  const turndown = new TurndownService({
    // Explicit `#` headings survive the H5/H6 editor levels and avoid setext ambiguity with `---`.
    headingStyle: 'atx'
  })

  // <figure><img …><figcaption>…</figcaption></figure> → the editor's captioned-image form.
  $('figure').each((_, figure) => {
    const $figure = $(figure)
    const $image = $figure.find('img').first()
    if ($image.length === 0) return
    const token = tokens.add(
      markdownFromImportedImage({
        src: localizeImportImageSource($image.attr('src') ?? '', baseDir),
        alt: $image.attr('alt') ?? '',
        title: $image.attr('title') ?? '',
        width: $image.attr('width') ?? null,
        height: $image.attr('height') ?? null,
        caption: $figure.find('figcaption').first().text().trim() || null,
        align:
          $figure.attr('data-align') ?? $image.attr('data-align') ?? $image.attr('align') ?? null
      })
    )
    $figure.replaceWith($('<p></p>').text(token))
  })

  // Remaining <img> elements (plain Markdown, or the sized HTML form when attributes are set).
  $('img').each((_, element) => {
    const $image = $(element)
    const token = tokens.add(
      markdownFromImportedImage({
        src: localizeImportImageSource($image.attr('src') ?? '', baseDir),
        alt: $image.attr('alt') ?? '',
        title: $image.attr('title') ?? '',
        width: $image.attr('width') ?? null,
        height: $image.attr('height') ?? null,
        caption: null,
        align: $image.attr('data-align') ?? $image.attr('align') ?? null
      })
    )
    $image.replaceWith(token)
  })

  replaceTablesWithTokens($, tokens, turndown)

  const source = $('body').html() ?? ''
  return tokens.restore(turndown.turndown(source)).trim()
}

/** Convert an HTML file: Readability article body, falling back to the cleaned <body> content. */
function htmlFileToMarkdown(rawHtml: string, filePath: string): string {
  const baseDir = dirname(resolve(filePath))
  // A proper file URL (not `file://${path}`) so relative sources resolve correctly on Windows.
  const dom = new JSDOM(rawHtml, { url: pathToFileURL(resolve(filePath)).href })
  const reader = new Readability(dom.window.document)
  const article = reader.parse()
  if (article?.content) {
    return htmlToMarkdown(article.content, { baseDir })
  }
  // Fallback: extract the <body> content
  const bodyMatch = rawHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i)
  const bodyContent = bodyMatch ? bodyMatch[1] : rawHtml
  const cleaned = bodyContent
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  return htmlToMarkdown(cleaned, { baseDir })
}

/**
 * Document library IPC handler map (the notes plugin's second domain: import/export/CRUD/time-range
 * cleanup).
 *
 * All channel names are `notes:<channel>`; migration note: the 9 flat channels (`doc-*`) of the old
 * `src/main/ipc/document.ts` were renamed one by one, with parameters and return types unchanged
 * and only ipcMain's `_event` parameter dropped.
 */
export const documentIpcHandlers: IpcHandlerMap = {
  'notes:doc-get-by-id': async (id: number) => {
    try {
      return await getDocById(id)
    } catch (error) {
      logger.error('Error in notes:doc-get-by-id:', error)
      throw error
    }
  },

  'notes:doc-get-all': async (
    page?: number,
    pageSize?: number,
    excludeWikiId?: number,
    search?: string
  ) => {
    try {
      return await getAllDocs(page, pageSize, excludeWikiId, search)
    } catch (error) {
      logger.error('Error in notes:doc-get-all:', error)
      throw error
    }
  },

  'notes:doc-search-hybrid': async (
    query: string,
    page?: number,
    pageSize?: number,
    wikiId?: number
  ) => {
    try {
      const { searchDocumentsHybrid } = await import('../../search/document-search')
      return await searchDocumentsHybrid({ query, page, pageSize, wikiId })
    } catch (error) {
      logger.error('Error in notes:doc-search-hybrid:', error)
      throw error
    }
  },

  'notes:doc-list-in-wiki': async (wikiId: number) => {
    try {
      const { listDocumentTitlesInWiki } = await import('../../database/mapper/notes/search')
      return await listDocumentTitlesInWiki(wikiId)
    } catch (error) {
      logger.error('Error in notes:doc-list-in-wiki:', error)
      throw error
    }
  },

  'notes:doc-page-get': async (query: string, page?: number, pageSize?: number) => {
    try {
      return await getDocPage(query, page, pageSize)
    } catch (error) {
      logger.error('Error in notes:doc-page-get:', error)
      throw error
    }
  },

  'notes:doc-add': async (
    doc: Omit<DocRow, 'id' | 'created_at' | 'updated_at'> & {
      image?: string | null
      content?: string | null
    }
  ) => {
    try {
      return await addDoc(doc)
    } catch (error) {
      logger.error('Error in notes:doc-add:', error)
      throw error
    }
  },

  'notes:doc-update': async (
    id: number,
    updates: Partial<Omit<DocRow, 'id' | 'created_at'>> & {
      image?: string | null
      content?: string | null
    }
  ) => {
    try {
      return await updateDoc(id, updates)
    } catch (error) {
      logger.error('Error in notes:doc-update:', error)
      throw error
    }
  },

  'notes:doc-delete': async (id: number) => {
    try {
      const result = await deleteDoc(id)
      deleteNodePosition(`doc-${id}`).catch((err) =>
        logger.error('Failed to delete node position for doc:', err)
      )
      return result
    } catch (error) {
      logger.error('Error in notes:doc-delete:', error)
      throw error
    }
  },

  'notes:doc-delete-by-time-range': async (startTime: string, endTime: string) => {
    try {
      // Query the ids that will be deleted first, so their node positions can be cleaned up
      const deletedIds = await getDocIdsByTimeRange(startTime, endTime)

      const result = await deleteDocsByTimeRange(startTime, endTime)

      // Clean up the corresponding node positions
      for (const id of deletedIds) {
        deleteNodePosition(`doc-${id}`).catch((err) =>
          logger.error('Failed to delete node position for doc:', err)
        )
      }

      return result
    } catch (error) {
      logger.error('Error in notes:doc-delete-by-time-range:', error)
      throw error
    }
  },

  'notes:doc-import': async () => {
    try {
      const m = mainMessages().dialog
      const result = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [
          {
            name: m.filterDocumentFiles,
            extensions: ['txt', 'md', 'docx', 'html', 'htm']
          },
          { name: m.filterAllFiles, extensions: ['*'] }
        ]
      })

      if (result.canceled || result.filePaths.length === 0) {
        return null
      }

      const filePath = result.filePaths[0]
      const fileName = filePath.split(/[\\/]/).pop() || 'file'
      const ext = filePath.split('.').pop()?.toLowerCase() || ''
      const title = fileName.replace(/\.[^/.]+$/, '')

      // Bound the work before reading: an oversized file is refused with a readable error instead
      // of being read whole and converted synchronously on the main thread.
      const stat = await fs.promises.stat(filePath)
      if (!stat.isFile()) {
        throw importError('the selected path is not a regular file.')
      }
      if (stat.size > MAX_IMPORT_FILE_BYTES) {
        throw importError(
          `the file is too large (${stat.size.toLocaleString()} bytes; the import limit is ${formatBytes(MAX_IMPORT_FILE_BYTES)}).`
        )
      }

      const buffer = await fs.promises.readFile(filePath)
      // Validates binary signatures and decodes the text (UTF-8 or BOM-marked UTF-16); returns
      // null for .docx, which is converted from its package bytes by mammoth.
      const decodedText = readImportableContent(ext, buffer)

      let content: string
      if (ext === 'docx') {
        const conversionResult = await mammoth.convertToHtml({ buffer })
        // mammoth's HTML output has no <head>/<body>, so it can be converted directly
        content = htmlToMarkdown(conversionResult.value)
      } else if (ext === 'html' || ext === 'htm') {
        content = htmlFileToMarkdown(decodedText ?? '', filePath)
      } else {
        // Plain .txt/.md and the "All files" catch-all: the decoded text is the document body.
        content = decodedText ?? ''
      }

      return { title, content }
    } catch (error) {
      logger.error('Error in notes:doc-import:', error)
      throw error
    }
  },

  'notes:doc-export': async (id: number) => {
    try {
      const doc = await getDocById(id)
      if (!doc) {
        return false
      }

      const result = await dialog.showSaveDialog({
        defaultPath: buildExportDefaultPath(doc.title),
        filters: [{ name: 'Markdown', extensions: ['md'] }]
      })

      if (result.canceled || !result.filePath) {
        return false
      }

      fs.writeFileSync(result.filePath, doc.content || '', 'utf-8')
      return true
    } catch (error) {
      logger.error('Error in notes:doc-export:', error)
      throw error
    }
  }
}

export default documentIpcHandlers
