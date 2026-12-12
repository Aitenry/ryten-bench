import { EditorState } from '@codemirror/state'

/**
 * Chinese and English copy for CodeMirror's built-in UI (search panel / merge view buttons /
 * accessibility announcements).
 *
 * All CodeMirror built-in UI text goes through the `EditorState.phrases` facet; without
 * overriding it the UI mixes languages (English Find/Replace in the panel while the surrounding
 * app UI is Chinese). Keys are taken from the `phrase()` calls in @codemirror/search and
 * @codemirror/merge, maintained in one place.
 *
 * The Chinese values are written as `\uXXXX` escapes so this source stays ASCII; they decode to the
 * same CJK phrases the panel has always shown (same convention as `tool-router.ts` in the main
 * process).
 */
type Phrases = Record<string, string>

// Chinese CodeMirror phrases as \uXXXX escapes (ASCII source, runtime values unchanged):
const ZH: Phrases = {
  // Find / replace panel
  Find: '\u67E5\u627E',
  Replace: '\u66FF\u6362',
  next: '\u4E0B\u4E00\u4E2A',
  previous: '\u4E0A\u4E00\u4E2A',
  all: '\u5168\u9009\u5339\u914D',
  'match case': '\u533A\u5206\u5927\u5C0F\u5199',
  regexp: '\u6B63\u5219\u8868\u8FBE\u5F0F',
  'by word': '\u5168\u8BCD\u5339\u914D',
  replace: '\u66FF\u6362',
  'replace all': '\u5168\u90E8\u66FF\u6362',
  close: '\u5173\u95ED',
  'current match': '\u5F53\u524D\u5339\u914D',
  'on line': '\u4F4D\u4E8E\u7B2C',
  'Go to line': '\u8DF3\u8F6C\u5230\u884C',
  go: '\u8DF3\u8F6C',
  'replaced $ matches': '\u5DF2\u66FF\u6362 $ \u5904',
  'replaced match on line $': '\u5DF2\u66FF\u6362\u7B2C $ \u884C\u7684\u5339\u914D',
  // Merge view (diff)
  Accept: '\u4FDD\u7559',
  Reject: '\u64A4\u9500',
  'Revert this chunk': '\u64A4\u9500\u8FD9\u4E00\u5904',
  '$ unchanged lines': '$ \u884C\u672A\u6539\u52A8',
  // Autocomplete
  Completions: '\u8865\u5168',
  Diagnostics: '\u8BCA\u65AD'
}

const EN: Phrases = {
  Find: 'Find',
  Replace: 'Replace',
  next: 'next',
  previous: 'previous',
  all: 'all',
  'match case': 'match case',
  regexp: 'regexp',
  'by word': 'by word',
  replace: 'replace',
  'replace all': 'replace all',
  close: 'close',
  'current match': 'current match',
  'on line': 'on line',
  'Go to line': 'Go to line',
  go: 'go',
  'replaced $ matches': 'replaced $ matches',
  'replaced match on line $': 'replaced match on line $',
  Accept: 'Keep',
  Reject: 'Revert',
  'Revert this chunk': 'Revert this chunk',
  '$ unchanged lines': '$ unchanged lines',
  Completions: 'Completions',
  Diagnostics: 'Diagnostics'
}

/** Pick the CodeMirror phrase extension for the UI language */
export function editorPhrases(language: string): ReturnType<typeof EditorState.phrases.of> {
  return EditorState.phrases.of(language.startsWith('zh') ? ZH : EN)
}
