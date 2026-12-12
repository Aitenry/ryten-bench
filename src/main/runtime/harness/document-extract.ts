/**
 * Document text extraction (docx / xlsx / pptx / plain text) — pure logic, no electron
 * dependencies, testable offline.
 *
 * Why this exists: `read_file` reads UTF-8 text only, so Office documents are a "binary black
 * box" to the model, yet Word/Excel/PPT files are the most common material in a workspace.
 * Extraction dispatches by extension:
 *
 * - `.docx` -> mammoth extracts plain text (the same reliable path used by notes import);
 * - `.xlsx` -> JSZip + cheerio parse the workbook XML: sheet names, cell values (shared strings,
 *   inline strings, numbers, dates, booleans, formulas, aligned empty cells);
 * - `.pptx` -> JSZip + cheerio parse the `<a:t>` text of each slide;
 * - `.csv/.tsv/.md/.txt/.json/.log/.yaml` -> returned as-is as UTF-8;
 * - `.pdf` -> explicitly returns unsupported (so the model does not read binary as text).
 *
 * Output is capped (20k characters by default) with the excess truncated and flagged; parse
 * failures return a structured reason that the tool layer translates for the UI.
 */
import JSZip from 'jszip'
import mammoth from 'mammoth'
import * as cheerio from 'cheerio'

/** Recognized document kinds */
export type DocumentKind = 'docx' | 'xlsx' | 'pptx' | 'text' | 'pdf' | 'unsupported'

export const DEFAULT_MAX_DOCUMENT_CHARS = 20_000

/**
 * Per-file size cap for document reads (checked *before* Office files are decompressed; decompression
 * bombs fail inside the extractor).
 *
 * Single source of the 25 MB document policy (N-07): the Notes importer
 * (`src/main/ipc/notes/document.ts`) re-exports this as its own import cap. `fs-backend.ts`
 * (`read_document`) originally declared the same literal and should import this constant when its
 * file is next touched (a maintainability follow-up, not a behaviour change).
 */
export const MAX_DOCUMENT_FILE_BYTES = 25 * 1024 * 1024

export interface ExtractDocumentInput {
  fileName: string
  buffer: Buffer
  maxChars?: number
}

export type DocumentExtraction =
  | {
      ok: true
      kind: DocumentKind
      /** Structural summary (sheet count, slide count, etc.), one per line */
      meta: string[]
      text: string
      truncated: boolean
      totalChars: number
    }
  | { ok: false; reason: 'unsupported' | 'empty' | 'failed'; message?: string }

/** Determine the kind by extension (case-insensitive) */
export function detectDocumentKind(fileName: string): DocumentKind {
  const ext = (fileName.split('.').pop() ?? '').toLowerCase()
  if (ext === 'docx') return 'docx'
  if (ext === 'xlsx') return 'xlsx'
  if (ext === 'pptx') return 'pptx'
  if (['csv', 'tsv', 'md', 'markdown', 'txt', 'json', 'log', 'yaml', 'yml'].includes(ext)) {
    return 'text'
  }
  if (ext === 'pdf') return 'pdf'
  return 'unsupported'
}

/** Truncate text to the limit (keeping the beginning) */
function clip(
  text: string,
  maxChars: number
): { text: string; truncated: boolean; totalChars: number } {
  const totalChars = text.length
  if (totalChars <= maxChars) return { text, truncated: false, totalChars }
  return { text: text.slice(0, maxChars), truncated: true, totalChars }
}

/** Minimal XML node shape (avoids depending on cheerio's internal AnyNode export) */
interface XmlNode {
  tagName?: string
}

/** Get all elements of a tag (XML namespace prefixes compared by full tagName) */
function elementsByTag($: cheerio.CheerioAPI, tagName: string): XmlNode[] {
  const out: XmlNode[] = []
  $('*').each((_, element) => {
    const tag = (element as { tagName?: string }).tagName?.toLowerCase?.()
    if (tag === tagName) out.push(element as unknown as XmlNode)
  })
  return out
}

/** Concatenate all same-name text under an element (for `<si><t>a</t><t>b</t></si>`) */
function textOfTags($: cheerio.CheerioAPI, root: XmlNode, tagName: string): string {
  let text = ''
  $(root as never)
    .find('*')
    .each((_, element) => {
      const tag = (element as { tagName?: string }).tagName?.toLowerCase?.()
      if (tag === tagName) text += $(element).text()
    })
  return text
}

/** Sort numeric file names (sheet1 < sheet2 < sheet10) */
function numericSuffix(name: string): number {
  const match = /(\d+)\.xml$/i.exec(name)
  return match ? Number(match[1]) : 0
}

/** Restore common XML entities (workbooks/presentations store them escaped) */
function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Direct children of one element with the given tag name (order preserved). */
function childElementsByTag($: cheerio.CheerioAPI, root: XmlNode, tagName: string): XmlNode[] {
  const out: XmlNode[] = []
  $(root as never)
    .children()
    .each((_, element) => {
      const tag = (element as { tagName?: string }).tagName?.toLowerCase?.()
      if (tag === tagName) out.push(element as unknown as XmlNode)
    })
  return out
}

/**
 * Built-in Excel number formats that render a numeric cell as a date or time (ECMA-376 §18.8.30).
 * A date-formatted numeric cell must be converted from its serial value, not printed as a number.
 */
const BUILTIN_DATE_FORMAT_IDS = new Set([
  14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58
])
/** Built-in formats that show only a time of day (no date part). */
const BUILTIN_TIME_FORMAT_IDS = new Set([18, 19, 20, 21, 45, 46, 47])

/** Which parts a date/time number format renders. */
interface DateFormatParts {
  date: boolean
  time: boolean
}

/**
 * Classify a custom number format code (`yyyy-mm-dd`, `[$-409]h:mm:ss`, `0.00`, …).
 * Quoted literals, bracket sections (locale/color) and escaped characters are removed first so
 * `0 "days"` is not mistaken for a date.
 */
function classifyDateFormatCode(code: string): DateFormatParts {
  const cleaned = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
  // `[yd]` always means a date; a bare `m` is a month (time formats always carry h and/or s).
  const date = /[yd]/i.test(cleaned) || (/m/i.test(cleaned) && !/[hs]/i.test(cleaned))
  const time = /[hs]/i.test(cleaned)
  return { date, time }
}

interface XlsxStyles {
  /** Number format id for each `cellXfs` entry; a cell's `s` attribute indexes this list. */
  cellFormatIds: number[]
  /** Custom `numFmts` format codes by id (ids >= 164 are workbook-defined). */
  customFormats: Map<number, string>
}

/** Read the workbook style table so date-formatted cells can be detected. */
async function readXlsxStyles(zip: JSZip): Promise<XlsxStyles> {
  const stylesFile = zip.file('xl/styles.xml')
  if (!stylesFile) return { cellFormatIds: [], customFormats: new Map() }
  const styles = cheerio.load(await stylesFile.async('string'), { xmlMode: true })

  const customFormats = new Map<number, string>()
  const numFmts = elementsByTag(styles, 'numfmts')[0]
  if (numFmts) {
    for (const numFmt of childElementsByTag(styles, numFmts, 'numfmt')) {
      const id = Number(styles(numFmt as never).attr('numFmtId'))
      const code = styles(numFmt as never).attr('formatCode') ?? ''
      if (Number.isFinite(id) && code) customFormats.set(id, code)
    }
  }

  const cellXfs = elementsByTag(styles, 'cellxfs')[0]
  const cellFormatIds = cellXfs
    ? childElementsByTag(styles, cellXfs, 'xf').map((xf) => {
        const id = Number(styles(xf as never).attr('numFmtId'))
        return Number.isFinite(id) ? id : 0
      })
    : []
  return { cellFormatIds, customFormats }
}

/** Date/time rendering of one cell's number format, or null when the cell is not date-styled. */
function dateFormatParts(styles: XlsxStyles, styleIndex: number): DateFormatParts | null {
  const formatId = styles.cellFormatIds[styleIndex]
  if (formatId === undefined) return null
  if (BUILTIN_DATE_FORMAT_IDS.has(formatId)) return { date: true, time: formatId === 22 }
  if (BUILTIN_TIME_FORMAT_IDS.has(formatId)) return { date: false, time: true }
  const code = styles.customFormats.get(formatId)
  if (!code) return null
  const parts = classifyDateFormatCode(code)
  return parts.date || parts.time ? parts : null
}

/** UTC instant of an Excel serial date, including Excel's 1900 leap-year compatibility offset. */
function excelSerialToUtc(serial: number): Date {
  // Serial 1 is 1900-01-01; Excel pretends 1900 was a leap year, so serials below the phantom
  // 1900-02-29 (60) are one day later in the real calendar when anchored at 1899-12-30.
  const days = serial < 60 ? serial + 1 : serial
  return new Date(Date.UTC(1899, 11, 30) + Math.round(days * 86_400_000))
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** Render a date-styled serial as ISO 8601 (`YYYY-MM-DD`, `YYYY-MM-DDTHH:mm:ss`, `HH:mm:ss`). */
function formatExcelDateSerial(serial: number, parts: DateFormatParts): string | null {
  if (!Number.isFinite(serial)) return null
  const date = excelSerialToUtc(serial)
  if (Number.isNaN(date.getTime())) return null
  const datePart = `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
  const timePart = `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`
  if (parts.date && parts.time) return `${datePart}T${timePart}`
  if (parts.date) return datePart
  return timePart
}

/** Zero-based column index of a cell reference (`A1` -> 0, `AB12` -> 27); -1 when unparseable. */
function excelColumnIndex(reference: string): number {
  const letters = /^([A-Za-z]+)/.exec(reference)?.[1]
  if (!letters) return -1
  let index = 0
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64)
  return index - 1
}

/** Format one typed `<c>` value (`t` attribute) as displayed text. */
function formatXlsxCellValue(
  type: string | undefined,
  raw: string,
  inlineText: string,
  sharedStrings: string[],
  dateParts: DateFormatParts | null
): string {
  if (type === 's') {
    const index = Number(raw)
    return Number.isInteger(index) ? (sharedStrings[index] ?? '') : ''
  }
  if (type === 'inlineStr') return inlineText
  if (type === 'b') return raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw
  if (type === 'str' || type === 'e' || type === 'd') return raw
  // Numeric (or type-less) value: date-styled serials render as ISO dates instead of serials.
  if (raw !== '' && dateParts) {
    const formatted = formatExcelDateSerial(Number(raw), dateParts)
    if (formatted) return formatted
  }
  return raw
}

/** Extract xlsx: sheet names + per-row cell values with cell types preserved. */
async function extractXlsx(buffer: Buffer): Promise<{ meta: string[]; text: string }> {
  const zip = await JSZip.loadAsync(buffer)
  const workbookFile = zip.file('xl/workbook.xml')
  const workbookXml = workbookFile ? await workbookFile.async('string') : ''
  const workbook = workbookXml ? cheerio.load(workbookXml, { xmlMode: true }) : null
  const sheetNames = workbook
    ? elementsByTag(workbook, 'sheet')
        .map((element) => workbook(element as never).attr('name') ?? '')
        .filter(Boolean)
    : []
  const styles = await readXlsxStyles(zip)

  // Shared string table: <si><t>...</t></si>; the <v> of a cell with t="s" is an index into it
  const sharedStrings: string[] = []
  const sharedFile = zip.file('xl/sharedStrings.xml')
  if (sharedFile) {
    const shared = cheerio.load(await sharedFile.async('string'), { xmlMode: true })
    for (const si of elementsByTag(shared, 'si')) {
      sharedStrings.push(decodeXmlEntities(textOfTags(shared, si, 't')))
    }
  }

  const sheetFiles = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => numericSuffix(a) - numericSuffix(b))

  const parts: string[] = []
  const meta: string[] = []
  for (let index = 0; index < sheetFiles.length; index++) {
    const file = zip.file(sheetFiles[index])
    if (!file) continue
    const sheet = cheerio.load(await file.async('string'), { xmlMode: true })
    const title = sheetNames[index] || `sheet${index + 1}`
    const rows: string[] = []
    for (const row of elementsByTag(sheet, 'row')) {
      const cells: string[] = []
      for (const cell of childElementsByTag(sheet, row, 'c')) {
        const node = sheet(cell as never)
        const type = node.attr('t')
        const styleIndex = Number(node.attr('s') ?? '') || 0
        const raw = node.find('v').first().text().trim()
        const inlineText = decodeXmlEntities(textOfTags(sheet, cell, 't'))
        const formula = node.find('f').first().text().trim()
        // A cached value wins (that is what Excel displays); without one the formula itself is
        // shown so a formula cell is not silently blank. Shared-formula dependents have neither.
        const value =
          raw !== '' || type === 'inlineStr'
            ? formatXlsxCellValue(
                type,
                raw,
                inlineText,
                sharedStrings,
                dateFormatParts(styles, styleIndex)
              )
            : formula
              ? `=${formula}`
              : ''
        // `r="C2"` gives the column; keep empty cells so the tab positions match the workbook.
        const column = excelColumnIndex(node.attr('r') ?? '')
        const target = column >= 0 ? column : cells.length
        while (cells.length < target) cells.push('')
        cells[target] = value
      }
      // Trim only trailing empty cells; interior blanks stay so columns keep their positions.
      while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop()
      if (cells.length > 0) rows.push(cells.join('\t'))
    }
    meta.push(`${title}: ${rows.length} rows`)
    parts.push(`## ${title}\n${rows.join('\n')}`)
  }
  return { meta, text: parts.join('\n\n') }
}

/** Extract pptx: per-slide text */
async function extractPptx(buffer: Buffer): Promise<{ meta: string[]; text: string }> {
  const zip = await JSZip.loadAsync(buffer)
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => numericSuffix(a) - numericSuffix(b))
  const parts: string[] = []
  for (let index = 0; index < slideFiles.length; index++) {
    const file = zip.file(slideFiles[index])
    if (!file) continue
    const slide = cheerio.load(await file.async('string'), { xmlMode: true })
    const texts = elementsByTag(slide, 'a:t')
      .map((element) => decodeXmlEntities(slide(element as never).text()).trim())
      .filter(Boolean)
    parts.push(`## Slide ${index + 1}\n${texts.join('\n')}`)
  }
  return { meta: [`slides: ${slideFiles.length}`], text: parts.join('\n\n') }
}

/**
 * Extract the text of one document.
 *
 * Failures always return a structured result (no exception): the caller localizes the message from it.
 */
export async function extractDocument(input: ExtractDocumentInput): Promise<DocumentExtraction> {
  const kind = detectDocumentKind(input.fileName)
  const maxChars = Math.max(1, Math.floor(input.maxChars ?? DEFAULT_MAX_DOCUMENT_CHARS))
  if (kind === 'unsupported') return { ok: false, reason: 'unsupported' }
  if (kind === 'pdf') return { ok: false, reason: 'unsupported', message: 'pdf' }

  try {
    if (kind === 'text') {
      const clipped = clip(input.buffer.toString('utf-8'), maxChars)
      if (!clipped.text.trim()) return { ok: false, reason: 'empty' }
      return { ok: true, kind, meta: [], ...clipped }
    }
    if (kind === 'docx') {
      const result = await mammoth.extractRawText({ buffer: input.buffer })
      const clipped = clip(result.value ?? '', maxChars)
      if (!clipped.text.trim()) return { ok: false, reason: 'empty' }
      return { ok: true, kind, meta: [], ...clipped }
    }
    if (kind === 'xlsx') {
      const { meta, text } = await extractXlsx(input.buffer)
      const clipped = clip(text, maxChars)
      if (!clipped.text.trim()) return { ok: false, reason: 'empty' }
      return { ok: true, kind, meta, ...clipped }
    }
    const { meta, text } = await extractPptx(input.buffer)
    const clipped = clip(text, maxChars)
    if (!clipped.text.trim()) return { ok: false, reason: 'empty' }
    return { ok: true, kind, meta, ...clipped }
  } catch (err) {
    return {
      ok: false,
      reason: 'failed',
      message: err instanceof Error ? err.message : String(err)
    }
  }
}
