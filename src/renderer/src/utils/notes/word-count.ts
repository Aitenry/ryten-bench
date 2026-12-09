/**
 * Character counting for notes.
 *
 * "Characters" means visible characters: whitespace is not counted. The editor status bar, the
 * document list count and the properties panel must all use this one function — they previously
 * used three different definitions (editor text, markdown source without whitespace, SQL
 * `LENGTH(content)`), so the same document showed e.g. "76 characters" in the header and
 * "Words 80" in the properties panel, and the value even changed after reopening the document.
 */
export function countCharacters(text: string | null | undefined): number {
  if (!text) return 0
  return text.replace(/\s/g, '').length
}
