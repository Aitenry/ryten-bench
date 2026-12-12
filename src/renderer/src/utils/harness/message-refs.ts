/**
 * Inline message markup helpers: turn file / folder mentions in a sent user message into the same
 * chip visual the composer uses for `@` references.
 *
 * Since 2026-12-12 the composer serializes every chip as an explicit mention (`@src/foo.ts`;
 * folders keep a trailing `/`), so the model prompt carries the same `@` form the user sees. Older
 * messages (and hand-typed paths) have no marker, so a sent bubble still recognizes the bare path
 * shapes the composer used to produce:
 *
 * - `@src/components/Button.tsx` — an explicit mention (the current spelling);
 * - `src/components/Button.tsx` — a nested path with a file extension (older messages);
 * - `src/components/` — a folder (the composer appends the slash);
 * - `README.md` — a root file with a known extension;
 * - `@src/components` / `@Makefile` — an explicit mention typed by hand (no slash needed).
 *
 * Conservative on purpose: a plain word pair such as `and/or`, a date (`2026/12/09`), a version
 * (`1.2.3`) or a URL must stay plain text, otherwise ordinary prose would sprout chips.
 */

export interface MessageTextPart {
  type: 'text'
  text: string
}

export interface MessageFileRefPart {
  type: 'fileRef'
  /** Path as written in the message (backslashes preserved, folders keep their trailing `/`) */
  path: string
  isDirectory: boolean
}

export type MessageContentPart = MessageTextPart | MessageFileRefPart

/**
 * Extensions accepted for a **root** file (`package.json`, `README.md`). Nested paths accept any
 * extension: a slash already proves the token is a path, so an unusual suffix is still a file.
 */
const KNOWN_ROOT_EXTENSIONS = new Set([
  'md',
  'markdown',
  'mdx',
  'txt',
  'json',
  'jsonc',
  'json5',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'lock',
  'log',
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'vue',
  'svelte',
  'html',
  'htm',
  'css',
  'scss',
  'sass',
  'less',
  'py',
  'rs',
  'go',
  'java',
  'kt',
  'kts',
  'c',
  'h',
  'cpp',
  'cc',
  'hpp',
  'cs',
  'php',
  'rb',
  'swift',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'cmd',
  'sql',
  'graphql',
  'gql',
  'proto',
  'xml',
  'svg',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'csv',
  'tar',
  'gz',
  'zip'
])

/**
 * One scanning pass. Alternatives, in order:
 * 1. explicit mention (`@…`, the user typed it by hand);
 * 2. nested path (`src/a.ts`, `src/components/`, optional Windows drive);
 * 3. single folder with a trailing slash (`components/`);
 * 4. root file with an extension (`README.md`, validated against the extension set later).
 *
 * The first segment is limited to ASCII path characters so a path written directly after CJK
 * prose starts at the path instead of swallowing the preceding character into the file name.
 * Later segments allow CJK, so a nested path with non-ASCII folder names still works.
 */
const TOKEN_PATTERN =
  /@[^\s]+|\/[A-Za-z0-9_.~-]+(?:[\\/][\p{L}\p{N}_.~-]+)*[\\/]?|(?:[A-Za-z]:[\\/])?[A-Za-z0-9_.~-]+(?:[\\/][\p{L}\p{N}_.~-]+)+[\\/]?|(?:[A-Za-z]:[\\/])?[A-Za-z0-9_.~-]+[\\/]|[A-Za-z0-9_.~-]+\.[A-Za-z0-9]{1,12}/gu

/** Characters that continue a path token; used to reject matches inside a longer word / URL. */
const ASCII_PATH_CHAR = /[A-Za-z0-9_.~@\\/-]/

/**
 * Trailing punctuation that may have been swallowed by the broad `@…` alternative. The fullwidth
 * CJK sentence marks are written as `\uXXXX` escapes so this source stays ASCII.
 */
const TRAILING_PUNCTUATION = /[.,;:!?\uFF0C\u3002\uFF1B\uFF1A\uFF01\uFF1F\u3001)\]}>»”’"'`]$/u

interface ClassifiedToken {
  path: string
  isDirectory: boolean
  /** How many characters of the match the chip consumes (trailing punctuation stays as text) */
  consumed: number
}

/** Lower-cased extension of a path's last segment, if any */
function extensionOf(path: string): string | null {
  const last =
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? ''
  const match = /\.([A-Za-z0-9]{1,12})$/.exec(last)
  return match ? match[1].toLowerCase() : null
}

/**
 * Classify one regex match and decide how much of it belongs to the chip.
 * Returns null for tokens that must stay plain text.
 */
export function classifyMessageFileRef(raw: string): ClassifiedToken | null {
  let token = raw
  let consumed = token.length
  while (token.length > 0 && TRAILING_PUNCTUATION.test(token) && !/[\\/]$/.test(token)) {
    token = token.slice(0, -1)
    consumed -= 1
  }
  if (!token) return null

  const explicit = token.startsWith('@')
  const path = explicit ? token.slice(1) : token
  if (!path || path.includes('://')) return null
  // A mention with no path shape still names a file/folder (`@README.md`, `@Makefile`).
  const normalized = path.replace(/\\/g, '/')
  const endsWithSlash = /\/$/.test(normalized)
  const hasSeparator = /[\\/]/.test(path)

  if (endsWithSlash) {
    return { path: `${normalized.replace(/\/+$/, '')}/`, isDirectory: true, consumed }
  }

  const extension = extensionOf(normalized)
  if (hasSeparator) {
    // A slash proves this is a path: a dotted last segment is a file, otherwise require an
    // explicit mention or the trailing slash handled above (plain `and/or` must stay text).
    if (extension) return { path, isDirectory: false, consumed }
    if (explicit) return { path, isDirectory: true, consumed }
    return null
  }

  if (explicit) {
    // No separator: an extensionless explicit mention is far more likely a root file
    // (`@Makefile`) than a root folder; folders produced by the picker carry a trailing slash.
    return { path, isDirectory: false, consumed }
  }

  if (extension && KNOWN_ROOT_EXTENSIONS.has(extension)) {
    return { path, isDirectory: false, consumed }
  }
  return null
}

/**
 * Split a user message body into plain text and file-reference chips.
 *
 * Matches are only accepted at word boundaries: a path inside a longer token (or the tail of a URL)
 * is left as text. Plain paths are kept character-for-character; an explicit `@` marker is dropped
 * from the chip's `path` (the chip itself represents the mention).
 */
export function splitMessageReferences(text: string): MessageContentPart[] {
  if (!text) return []
  // Fast path: no separator and no known root file shape means there is nothing to classify.
  if (!/[\\/]/.test(text) && !/@[^\s]+/.test(text) && !/\.[A-Za-z0-9]{1,12}\b/.test(text)) {
    return [{ type: 'text', text }]
  }
  const parts: MessageContentPart[] = []
  let cursor = 0
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const raw = match[0]
    const start = match.index ?? 0
    const classified = classifyMessageFileRef(raw)
    if (!classified) continue
    const end = start + classified.consumed
    const before = start > 0 ? text[start - 1] : ''
    const after = end < text.length ? text[end] : ''
    if (before && (ASCII_PATH_CHAR.test(before) || before === ':')) continue
    if (after && ASCII_PATH_CHAR.test(after)) {
      // A sentence period may follow a chip (`see README.md.`). A dot followed by more path
      // characters (`README.md.backup`) is still part of a longer token, not punctuation.
      const punctuationPeriod = after === '.' && !/[A-Za-z0-9]/.test(text[end + 1] ?? '')
      if (!punctuationPeriod) continue
    }
    if (start > cursor) parts.push({ type: 'text', text: text.slice(cursor, start) })
    parts.push({
      type: 'fileRef',
      path: classified.path,
      isDirectory: classified.isDirectory
    })
    cursor = end
  }
  if (cursor < text.length) parts.push({ type: 'text', text: text.slice(cursor) })
  return parts
}
