/**
 * Pure YAML front-matter source helpers for the Markdown editor/preview.
 *
 * Kept free of TipTap imports so both the editor extension set and the read-only preview can use
 * the same rules, and so the protection can be unit-tested without an editor.
 */

/** The leading YAML block: opening `---` line, body, then a `---` or `...` closing line. */
const FRONT_MATTER_BLOCK = /^(\uFEFF?)---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/

/** Opening delimiter of a potential front-matter block (used for the cheap pre-check). */
const FRONT_MATTER_START = /^\uFEFF?---[ \t]*\r?\n/

/**
 * A YAML top-level mapping entry (N-04).
 *
 * Front matter written by real tools is not limited to `[A-Za-z_]` keys: `标题: 中文` (CJK key),
 * `"title": x` / `'title': x` (quoted key) and keys such as `2026-release` or `foo.bar` are all
 * valid YAML and must be protected, not turned into a rule + setext heading on the next save.
 * The entry is recognised by its `key:` separator shape only:
 * - quoted keys may contain anything (spaces, `:`, CJK) before the closing quote;
 * - plain keys start at column 0 (never indented, so block-scalar continuations cannot qualify)
 *   with a character YAML does not reserve as an indicator, and contain no whitespace or `:`
 *   (conservative: a prose line such as `This is a note: with a colon` is not misread);
 * - the colon must be followed by a space or end the line (`http://…` is not a key).
 */
const YAML_MAPPING_LINE =
  /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|(?![\s#:{}&*!|>'"%@`,?[\]-])[^\s:]*?)[ \t]*:(?:[ \t]|$)/u

/** A YAML comment line (`# …`), which may precede the first mapping entry. */
const YAML_COMMENT_LINE = /^[ \t]*#/

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Whether a `---` … `---` span really is YAML front matter.
 *
 * A plain horizontal rule at the start of a document can be followed by another `---` further down,
 * so the delimiter pair alone is not enough: require at least one top-level `key:` line (the shape
 * every front-matter consumer expects). Documents that do not look like YAML are left untouched.
 */
function looksLikeYamlFrontMatter(body: string): boolean {
  if (!body.trim()) return false
  const lines = body.split(/\r?\n/)
  const contentLines = lines.filter((line) => line.trim() !== '')
  if (contentLines.length === 0) return false
  const first = contentLines.find((line) => !YAML_COMMENT_LINE.test(line))
  if (!first || !YAML_MAPPING_LINE.test(first)) return false
  return contentLines.some((line) => YAML_MAPPING_LINE.test(line))
}

/**
 * Replace a leading YAML front-matter block with an inert `<pre>` element.
 *
 * Returns the source unchanged when it does not start with a complete, YAML-looking front-matter
 * block (a plain horizontal rule, a code fence, or prose). Only the document-leading block is
 * protected — a `---` later in the body keeps its normal meaning.
 */
export function protectFrontMatter(source: string): string {
  if (!FRONT_MATTER_START.test(source)) return source
  const match = FRONT_MATTER_BLOCK.exec(source)
  if (!match || !looksLikeYamlFrontMatter(match[2])) return source
  // Keep the BOM (it is part of the stored document) and drop only the block's trailing newline;
  // the serializer re-adds block separation. Newlines become `&#10;` entities so the protected
  // block stays a single HTML line: the MDX protection hook (which walks lines) must never parse
  // YAML values as MDX, and markdown-it's html_block pass-through keeps the raw line.
  const raw = match[0].replace(/\r?\n$/, '')
  const html = escapeHtml(raw).replace(/\n/g, '&#10;')
  return `<pre data-front-matter-src>${html}</pre>\n${source.slice(match[0].length)}`
}

/** Remove a leading YAML front-matter block (metadata is not document body content). */
export function stripFrontMatter(source: string): string {
  if (!FRONT_MATTER_START.test(source)) return source
  const match = FRONT_MATTER_BLOCK.exec(source)
  return match && looksLikeYamlFrontMatter(match[2]) ? source.slice(match[0].length) : source
}
