import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Checkbox, Input, Space, theme } from '@renderer/ui'
import type { InputRef } from '@renderer/ui'
import { RiArrowDownLine, RiArrowUpLine, RiCloseLine } from '@remixicon/react'
import type { Editor } from '@tiptap/react'
import { useTranslation } from '@renderer/i18n'
import { findTextMatches, nextMatchIndex, type TextMatch, type TextNodeSlice } from './text-find'

interface EditorFindBarProps {
  editor: Editor
  open: boolean
  onClose: () => void
}

/** Collect every text-node slice of the document in document order. */
function collectTextSlices(editor: Editor): TextNodeSlice[] {
  const slices: TextNodeSlice[] = []
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text) slices.push({ text: node.text, pos })
    return true
  })
  return slices
}

/**
 * Find/replace bar for the WYSIWYG editor.
 *
 * Matches are recalculated from the current document after every edit, so replacing one match and
 * continuing to the next works without reopening the bar. The bar is rendered in normal flow under
 * the toolbar (not as a floating popup) so it never covers the first line of the document.
 */
const EditorFindBar: React.FC<EditorFindBarProps> = ({ editor, open, onClose }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [version, setVersion] = useState(0)
  const [current, setCurrent] = useState(0)
  const inputRef = useRef<InputRef | null>(null)

  useEffect(() => {
    if (!open) return
    const handler = (): void => setVersion((value) => value + 1)
    editor.on('update', handler)
    inputRef.current?.focus()
    return () => {
      editor.off('update', handler)
    }
  }, [editor, open])

  const matches = useMemo<TextMatch[]>(() => {
    if (!open || !query) return []
    // `version` is a dependency on purpose: the document changes without `query` changing.
    void version
    return findTextMatches(collectTextSlices(editor), query, caseSensitive)
  }, [editor, open, query, caseSensitive, version])

  useEffect(() => {
    setCurrent((value) => (matches.length === 0 ? 0 : Math.min(value, matches.length - 1)))
  }, [matches.length])

  const goTo = useCallback(
    (index: number) => {
      const match = matches[index]
      if (!match) return
      setCurrent(index)
      // Keep focus in the find input: moving it into the editor would make Enter run the document
      // instead of "next match". The selection is still applied to the hidden-but-live editor.
      editor.chain().setTextSelection({ from: match.from, to: match.to }).scrollIntoView().run()
      inputRef.current?.focus()
    },
    [editor, matches]
  )

  const handleNext = useCallback(
    (backwards: boolean) => {
      if (matches.length === 0) return
      const index = nextMatchIndex(matches, editor.state.selection.from, backwards)
      if (index >= 0) goTo(index)
    },
    [editor, matches, goTo]
  )

  const handleReplace = useCallback(() => {
    const match = matches[current]
    if (!match) return
    editor
      .chain()
      .command(({ tr }) => {
        // Insert literal text: `insertContentAt` with a string parses HTML/Markdown, which would
        // turn a replacement like "<tag>" into a node instead of the text the user typed.
        tr.insertText(replacement, match.from, match.to)
        return true
      })
      .run()
    inputRef.current?.focus()
  }, [current, editor, matches, replacement])

  const handleReplaceAll = useCallback(() => {
    if (matches.length === 0) return
    editor
      .chain()
      .command(({ tr }) => {
        // Descending order keeps the earlier positions valid while replacing.
        for (let i = matches.length - 1; i >= 0; i--) {
          tr.insertText(replacement, matches[i].from, matches[i].to)
        }
        return true
      })
      .run()
    inputRef.current?.focus()
  }, [editor, matches, replacement])

  if (!open) return null

  return (
    <div
      className="tiptap-find-bar"
      style={{ borderColor: token.colorBorderSecondary, background: token.colorBgElevated }}
    >
      <Input
        ref={inputRef}
        size="small"
        value={query}
        placeholder={t('markdown.find.placeholder')}
        style={{ width: 170 }}
        onChange={(event) => {
          setQuery(event.target.value)
          setCurrent(0)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            handleNext(event.shiftKey)
          }
          if (event.key === 'Escape') onClose()
        }}
      />
      <span className="tiptap-find-count" style={{ color: token.colorTextTertiary }}>
        {query
          ? matches.length > 0
            ? t('markdown.find.matchCount', { current: current + 1, total: matches.length })
            : t('markdown.find.noMatches')
          : ''}
      </span>
      <Button
        size="small"
        type="text"
        icon={<RiArrowUpLine size={14} />}
        title={t('markdown.find.previous')}
        disabled={matches.length === 0}
        onClick={() => handleNext(true)}
      />
      <Button
        size="small"
        type="text"
        icon={<RiArrowDownLine size={14} />}
        title={t('markdown.find.next')}
        disabled={matches.length === 0}
        onClick={() => handleNext(false)}
      />
      <Input
        size="small"
        value={replacement}
        placeholder={t('markdown.find.replacePlaceholder')}
        style={{ width: 150 }}
        onChange={(event) => setReplacement(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            handleReplace()
          }
          if (event.key === 'Escape') onClose()
        }}
      />
      <Space size={4}>
        <Button size="small" disabled={matches.length === 0} onClick={handleReplace}>
          {t('markdown.find.replace')}
        </Button>
        <Button size="small" disabled={matches.length === 0} onClick={handleReplaceAll}>
          {t('markdown.find.replaceAll')}
        </Button>
      </Space>
      <Checkbox
        checked={caseSensitive}
        onChange={(event) => setCaseSensitive(event.target.checked)}
        style={{ fontSize: 12 }}
      >
        {t('markdown.find.caseSensitive')}
      </Checkbox>
      <Button
        size="small"
        type="text"
        icon={<RiCloseLine size={14} />}
        title={t('markdown.find.close')}
        onClick={onClose}
      />
    </div>
  )
}

export default EditorFindBar
