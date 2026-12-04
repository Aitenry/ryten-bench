/** A slice of document text with its ProseMirror document position. */
export interface TextNodeSlice {
  text: string
  /** Absolute position of the first character in the ProseMirror document. */
  pos: number
}

export interface TextMatch {
  from: number
  to: number
}

/**
 * Find every non-overlapping occurrence of `query` in the given text slices.
 *
 * This is deliberately pure: ProseMirror text nodes are split by marks (bold, links, …), so the
 * caller flattens `doc.descendants` into slices and this function only does offset arithmetic.
 * A match crossing two text nodes is not reported (the editor's marks would make a replacement
 * ambiguous); this matches the common editor behaviour for inline formatting boundaries.
 */
export function findTextMatches(
  nodes: TextNodeSlice[],
  query: string,
  caseSensitive = false
): TextMatch[] {
  const needle = caseSensitive ? query : query.toLowerCase()
  if (!needle) return []
  const matches: TextMatch[] = []
  for (const node of nodes) {
    const haystack = caseSensitive ? node.text : node.text.toLowerCase()
    let index = 0
    while (index <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, index)
      if (found === -1) break
      matches.push({ from: node.pos + found, to: node.pos + found + needle.length })
      index = found + Math.max(1, needle.length)
    }
  }
  return matches
}

/** Index of the match at/after `position`; wraps to 0. */
export function nextMatchIndex(matches: TextMatch[], position: number, backwards = false): number {
  if (matches.length === 0) return -1
  if (backwards) {
    for (let i = matches.length - 1; i >= 0; i--) {
      if (matches[i].from < position) return i
    }
    return matches.length - 1
  }
  const found = matches.findIndex((match) => match.from >= position)
  return found === -1 ? 0 : found
}
