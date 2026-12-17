import React, { useCallback, useEffect, useRef, useState } from 'react'
import { App, theme, Dropdown, Tooltip } from '@renderer/ui'
import type { GlobalToken } from '@renderer/ui'
import { useEditor, EditorContent, useEditorState, type Editor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { NodeSelection } from '@tiptap/pm/state'
import {
  RiArrowGoBackLine,
  RiArrowGoForwardLine,
  RiArrowDropDownLine,
  RiAlignLeft,
  RiAlignCenter,
  RiAlignRight,
  RiBold,
  RiItalic,
  RiUnderline,
  RiStrikethrough,
  RiCodeLine,
  RiMarkPenLine,
  RiLink,
  RiLinkUnlinkM,
  RiDoubleQuotesL,
  RiListUnordered,
  RiListOrdered,
  RiCheckboxLine,
  RiCodeBoxLine,
  RiSeparator,
  RiFormatClear,
  RiAddLine,
  RiImageLine,
  RiVideoLine,
  RiMusic2Line,
  RiGlobalLine,
  RiInsertRowTop,
  RiInsertRowBottom,
  RiDeleteRow,
  RiInsertColumnLeft,
  RiInsertColumnRight,
  RiDeleteColumn,
  RiDeleteBin6Line,
  RiTable2,
  RiSearchLine,
  RiCodeSSlashLine,
  RiText
} from '@remixicon/react'
import { buildMarkdownEditorExtensions, getMarkdownSafe } from './markdownExtensions'
import { isCodeBlockSelection, isEditingTable } from './markdown-selection'
import { countCharacters } from '@renderer/utils/notes/word-count'
import { buildSlashMenuExtension, MEDIA_INSERT_EVENT } from './slash-menu'
import type { SlashMenuTheme } from './slash-menu'
import MediaInsertModal from './MediaInsertModal'
import type { MediaInsertKind, MediaInsertPayload } from './MediaInsertModal'
import EditorFindBar from './EditorFindBar'
import ImageCaptionModal from './ImageCaptionModal'
import { useTranslation, Trans } from '@renderer/i18n'
import { FIND_OWNER_PROPS, isFindShortcut } from '@renderer/utils/find-shortcut'
import { formatShortcut, matchesShortcut } from '@renderer/utils/platform'
import 'katex/dist/katex.min.css'
import './tiptap-content.css'

/**
 * Monospace font stack (used only for digits/Latin characters, same stack as the route
 * skeleton and the model settings page).
 * Monospace families lack Chinese glyphs, so Chinese text inside them would fall back
 * to SimSun in Chromium; that is why Chinese is never wrapped in it.
 */
const MONO_FONT = "'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace"

export interface TipTapMarkdownEditorProps {
  /** Markdown source text (synced into the editor when updated externally) */
  value?: string
  /** Called on every content change (Markdown text) */
  onChange?: (markdown: string) => void
  /** Ctrl+S save callback */
  onSave?: (markdown: string) => void
  placeholder?: string
  readOnly?: boolean
  /**
   * Called when the editor instance is ready (used for outline extraction and other
   * external wiring)
   */
  onReady?: (editor: Editor) => void
  /** Ref to the body scroll container (used for outline scroll sync) */
  scrollRef?: React.RefObject<HTMLDivElement | null>
  autofocus?: boolean | 'end'
  showToolbar?: boolean
  /**
   * Show the toolbar's "source" toggle. The workspace file editor owns a richer source view
   * (CodeMirror, line numbers), so it passes false to avoid two competing source switches.
   */
  showSourceToggle?: boolean
  /**
   * Quote the current text selection (workspace file editor). When provided, the selection bubble
   * menu gets a "Quote text" entry next to the formatting buttons.
   */
  onQuote?: (text: string) => void
  className?: string
}

/* ──────────── Image file → dataURL (compressed to limit size) ──────────── */

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('read file failed'))
    reader.readAsDataURL(file)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('load image failed'))
    img.src = src
  })
}

const MAX_IMAGE_SIZE = 1600

/** Local media is inlined as a data URL; keep it small enough that autosave stays responsive. */
const MAX_MEDIA_FILE_BYTES = 25 * 1024 * 1024

/**
 * Image compression strategy:
 * - GIF: kept as-is (canvas can only capture the first frame, so no compression)
 * - PNG (screenshots): downscaled proportionally only when too wide, kept as PNG for sharp text
 * - JPEG/WebP etc.: downscaled proportionally when too wide, then converted to JPEG q0.85
 */
async function compressImageFile(file: File): Promise<string | null> {
  try {
    if (file.type === 'image/gif') {
      return await readFileAsDataUrl(file)
    }
    const raw = await readFileAsDataUrl(file)
    const img = await loadImage(raw)
    let { width, height } = img
    const ratio = Math.min(1, MAX_IMAGE_SIZE / Math.max(width, height))
    if (ratio >= 1) {
      return file.type === 'image/png' ? raw : compressToJpeg(img, width, height)
    }
    width = Math.round(width * ratio)
    height = Math.round(height * ratio)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return raw
    ctx.drawImage(img, 0, 0, width, height)
    if (file.type === 'image/png') {
      return canvas.toDataURL('image/png')
    }
    return canvas.toDataURL('image/jpeg', 0.85)
  } catch (error) {
    console.error('Failed to compress image:', error)
    return null
  }
}

function compressToJpeg(img: HTMLImageElement, width: number, height: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return img.src
  ctx.drawImage(img, 0, 0)
  return canvas.toDataURL('image/jpeg', 0.85)
}

function normalizeUrl(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  if (/^(https?:\/\/|mailto:|tel:|#|\/)/i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

/* ──────────── Main component ──────────── */

const TipTapMarkdownEditor: React.FC<TipTapMarkdownEditorProps> = ({
  value = '',
  onChange,
  onSave,
  placeholder,
  readOnly = false,
  onReady,
  scrollRef,
  autofocus = false,
  showToolbar = true,
  showSourceToggle = true,
  onQuote,
  className
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { message } = App.useApp()
  const editorRef = useRef<Editor | null>(null)
  const [mediaModal, setMediaModal] = useState<{ open: boolean; kind: MediaInsertKind }>({
    open: false,
    kind: 'image'
  })
  const [findOpen, setFindOpen] = useState(false)
  const [bubbleScrollTarget, setBubbleScrollTarget] = useState<HTMLDivElement | null>(null)
  const [captionModal, setCaptionModal] = useState<{ open: boolean; value: string }>({
    open: false,
    value: ''
  })
  const [sourceMode, setSourceMode] = useState(false)
  const [sourceText, setSourceText] = useState('')
  const sourceTextRef = useRef('')
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const lastMdRef = useRef(value)

  /* The default placeholder comes from a translation key; the editor is created on mount only
     (empty deps) and is not rebuilt after a language switch, so a ref holds the placeholder for
     the current language. NodeViews read it from the same ref so their text does not stay in the
     old language. */
  const placeholderRef = useRef('')
  placeholderRef.current = placeholder ?? t('markdown.editor.placeholder')

  /* Slash menu theme (the popup mounts on body, so tokens are passed in through a ref for it
     to read) */
  const slashThemeRef = useRef<SlashMenuTheme>({
    bg: token.colorBgElevated,
    border: token.colorBorderSecondary,
    text: token.colorText,
    textSecondary: token.colorTextSecondary,
    textTertiary: token.colorTextTertiary,
    accent: token.colorPrimary,
    accentSoft: token.colorPrimaryBg,
    hoverBg: token.colorFillTertiary
  })
  slashThemeRef.current = {
    bg: token.colorBgElevated,
    border: token.colorBorderSecondary,
    text: token.colorText,
    textSecondary: token.colorTextSecondary,
    textTertiary: token.colorTextTertiary,
    accent: token.colorPrimary,
    accentSoft: token.colorPrimaryBg,
    hoverBg: token.colorFillTertiary
  }

  /* Callbacks go through refs to avoid rebuilding the editor */
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave

  /* Link edit popup state */
  const [linkPop, setLinkPop] = useState<{ top: number; left: number; value: string } | null>(null)
  const linkInputRef = useRef<HTMLInputElement | null>(null)

  const insertImageAt = useCallback((dataUrl: string, pos?: number, alt?: string) => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    const insertPos = pos ?? ed.state.selection.from
    ed.chain()
      .focus()
      .insertContentAt(insertPos, { type: 'image', attrs: { src: dataUrl, alt: alt ?? null } })
      .run()
  }, [])

  const insertMediaAt = useCallback(
    (
      attrs: {
        src: string
        mediaType: 'video' | 'audio' | 'embed'
        title?: string
        poster?: string
      },
      pos?: number
    ) => {
      const ed = editorRef.current
      if (!ed || ed.isDestroyed) return
      const insertPos = pos ?? ed.state.selection.from
      ed.chain().focus().insertContentAt(insertPos, { type: 'media', attrs }).run()
    },
    []
  )

  const handleInsertMedia = useCallback(
    async (payload: MediaInsertPayload): Promise<void> => {
      if (payload.file) {
        if (payload.kind === 'image') {
          const dataUrl = await compressImageFile(payload.file)
          if (dataUrl) insertImageAt(dataUrl, undefined, payload.title)
          else message.error(t('markdown.media.fileReadFailed'))
          return
        }
        if (payload.file.size > MAX_MEDIA_FILE_BYTES) {
          message.warning(t('markdown.media.fileTooLarge', { limit: 25 }))
          return
        }
        try {
          const dataUrl = await readFileAsDataUrl(payload.file)
          insertMediaAt({
            src: dataUrl,
            mediaType: payload.kind,
            title: payload.title,
            poster: payload.poster
          })
        } catch {
          message.error(t('markdown.media.fileReadFailed'))
        }
        return
      }
      if (!payload.src) return
      if (payload.kind === 'image') {
        insertImageAt(payload.src, undefined, payload.title)
      } else {
        insertMediaAt({
          src: payload.src,
          mediaType: payload.kind,
          title: payload.title,
          poster: payload.poster
        })
      }
    },
    [insertImageAt, insertMediaAt, message, t]
  )

  const openMediaDialog = useCallback((kind: MediaInsertKind) => {
    setMediaModal({ open: true, kind })
  }, [])

  const appendBubbleToBody = useCallback(() => document.body, [])

  const openCaptionDialog = useCallback(() => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    const caption = (ed.getAttributes('image').caption as string | null) ?? ''
    setCaptionModal({ open: true, value: caption })
  }, [])

  /**
   * Toggle between WYSIWYG and raw Markdown. The source textarea is the escape hatch for syntax the
   * WYSIWYG layer cannot represent well (complex tables, raw HTML, MDX), so toggling back writes
   * the text through the editor's parser and triggers one normal update.
   */
  const toggleSourceMode = useCallback(() => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    if (!sourceMode) {
      const markdown = getMarkdownSafe(ed)
      sourceTextRef.current = markdown
      setSourceText(markdown)
      setFindOpen(false)
      setSourceMode(true)
      return
    }
    ed.commands.setContent(sourceTextRef.current, { emitUpdate: false })
    setSourceMode(false)
    onChangeRef.current?.(getMarkdownSafe(ed))
  }, [sourceMode])

  const editor = useEditor({
    extensions: [
      ...buildMarkdownEditorExtensions(placeholderRef.current),
      ...(readOnly ? [] : [buildSlashMenuExtension(slashThemeRef)])
    ],
    content: value,
    editable: !readOnly,
    autofocus: autofocus === true ? true : autofocus === 'end' ? 'end' : false,
    editorProps: {
      attributes: {
        class: 'tiptap-editor',
        // The document body is plain-text editing, so disable the browser's spell/grammar squiggles
        spellcheck: 'false',
        autocorrect: 'off',
        autocapitalize: 'off'
      },
      handleKeyDown: (_view, event) => {
        // Ctrl/Cmd + K: open the link popup
        if (matchesShortcut(event, { key: 'K', mod: true })) {
          event.preventDefault()
          openLinkPop()
          return true
        }
        return false
      },
      handlePaste: (view, event) => {
        const files = event.clipboardData?.files
        const media = files
          ? Array.from(files).filter(
              (file) =>
                file.type.startsWith('image/') ||
                file.type.startsWith('video/') ||
                file.type.startsWith('audio/')
            )
          : []
        if (media.length === 0) return false
        // Pasted screenshots/images are compressed; audio/video are inlined when small enough.
        event.preventDefault()
        const pos = view.state.selection.from
        void (async () => {
          let p = pos
          for (const file of media) {
            if (file.type.startsWith('image/')) {
              const dataUrl = await compressImageFile(file)
              if (dataUrl) {
                insertImageAt(dataUrl, p)
                p += 1
              }
              continue
            }
            if (file.size > MAX_MEDIA_FILE_BYTES) {
              message.warning(t('markdown.media.fileTooLarge', { limit: 25 }))
              continue
            }
            try {
              const dataUrl = await readFileAsDataUrl(file)
              insertMediaAt(
                {
                  src: dataUrl,
                  mediaType: file.type.startsWith('audio/') ? 'audio' : 'video',
                  title: file.name
                },
                p
              )
              p += 1
            } catch {
              message.error(t('markdown.media.fileReadFailed'))
            }
          }
        })()
        return true
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false
        const files = event.dataTransfer?.files
        const media = files
          ? Array.from(files).filter(
              (file) =>
                file.type.startsWith('image/') ||
                file.type.startsWith('video/') ||
                file.type.startsWith('audio/')
            )
          : []
        if (media.length === 0) return false
        event.preventDefault()
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY })
        const pos = coords?.pos ?? view.state.selection.from
        void (async () => {
          let p = pos
          for (const file of media) {
            if (file.type.startsWith('image/')) {
              const dataUrl = await compressImageFile(file)
              if (dataUrl) {
                insertImageAt(dataUrl, p)
                p += 1
              }
              continue
            }
            if (file.size > MAX_MEDIA_FILE_BYTES) {
              message.warning(t('markdown.media.fileTooLarge', { limit: 25 }))
              continue
            }
            try {
              const dataUrl = await readFileAsDataUrl(file)
              insertMediaAt(
                {
                  src: dataUrl,
                  mediaType: file.type.startsWith('audio/') ? 'audio' : 'video',
                  title: file.name
                },
                p
              )
              p += 1
            } catch {
              message.error(t('markdown.media.fileReadFailed'))
            }
          }
        })()
        return true
      }
    },
    onUpdate: ({ editor: ed }) => {
      const md = getMarkdownSafe(ed)
      lastMdRef.current = md
      onChangeRef.current?.(md)
    }
  })
  editorRef.current = editor

  /* The bubble menu listens to this element's scroll events; without it, scrolling the document
     would leave a body-portaled menu at its old screen position. */
  useEffect(() => {
    if (!editor) return
    const node =
      scrollRef?.current ??
      (editor.view.dom.closest('.tiptap-editor-scroll') as HTMLDivElement | null)
    setBubbleScrollTarget(node)
  }, [editor, scrollRef])

  /* Slash-menu entries cannot reach React state, so they dispatch a DOM event on the editor. */
  useEffect(() => {
    if (!editor) return
    const dom = editor.view.dom
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<{ kind: MediaInsertKind }>).detail
      if (!detail?.kind) return
      openMediaDialog(detail.kind)
    }
    dom.addEventListener(MEDIA_INSERT_EVENT, handler)
    return () => dom.removeEventListener(MEDIA_INSERT_EVENT, handler)
  }, [editor, openMediaDialog])

  /* Sync when the external value changes (switching documents when a modal reuses the same
     instance) */
  useEffect(() => {
    if (sourceMode) {
      if (value !== sourceTextRef.current) {
        sourceTextRef.current = value
        setSourceText(value)
      }
      return
    }
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    const current = getMarkdownSafe(ed)
    if (value !== current) {
      lastMdRef.current = value
      ed.commands.setContent(value, { emitUpdate: false })
    }
  }, [value, sourceMode])

  /* Ready callback */
  useEffect(() => {
    if (editor && onReady) onReady(editor)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  /* ── Open the link popup ── */
  const openLinkPop = useCallback(() => {
    const ed = editorRef.current
    if (!ed) return
    const sel = window.getSelection()
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    if (!range) return
    const rect = range.getBoundingClientRect()
    const href = (ed.getAttributes('link').href as string | undefined) ?? ''
    // Use the selection content when there is one, otherwise default to the current link
    const top = Math.min(rect.bottom + 8, window.innerHeight - 72)
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 320))
    setLinkPop({ top: Math.max(top, 8), left, value: href })
  }, [])

  const applyLink = useCallback((url: string) => {
    const ed = editorRef.current
    setLinkPop(null)
    if (!ed || ed.isDestroyed) return
    const normalized = normalizeUrl(url)
    const chain = ed.chain().focus()
    if (!normalized) {
      chain.extendMarkRange('link').unsetLink().run()
    } else if (ed.state.selection.empty) {
      chain.extendMarkRange('link').setLink({ href: normalized }).run()
    } else {
      chain.setLink({ href: normalized }).run()
    }
  }, [])

  /* Close when clicking outside the popup */
  useEffect(() => {
    if (!linkPop) return
    const handler = (e: MouseEvent): void => {
      const target = e.target as HTMLElement
      if (!target.closest('.tiptap-link-pop')) setLinkPop(null)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [linkPop])

  /* ── Ctrl+S save / Ctrl+F find ── */
  useEffect(() => {
    if (readOnly) return
    const handler = (e: KeyboardEvent): void => {
      if (matchesShortcut(e, { key: 'S', mod: true })) {
        e.preventDefault()
        if (sourceMode) {
          onSaveRef.current?.(sourceTextRef.current)
          return
        }
        const ed = editorRef.current
        if (ed && !ed.isDestroyed) onSaveRef.current?.(getMarkdownSafe(ed))
        return
      }
      if (isFindShortcut(e)) {
        if (e.defaultPrevented) return
        if (sourceMode) return
        const ed = editorRef.current
        if (!ed || ed.isDestroyed || !ed.isFocused) return
        e.preventDefault()
        setFindOpen(true)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [readOnly, sourceMode])

  /* ── Theme CSS variables ── */
  const cssVars = {
    '--ed-text': token.colorText,
    '--ed-text-secondary': token.colorTextSecondary,
    '--ed-text-tertiary': token.colorTextTertiary,
    '--ed-border': token.colorBorderSecondary,
    '--ed-accent': token.colorPrimary,
    '--ed-accent-soft': token.colorPrimaryBg,
    '--ed-hover-bg': token.colorFillTertiary,
    '--ed-toolbar-bg': token.colorBgContainer,
    '--ed-quote-bg': token.colorFillQuaternary,
    '--ed-code-inline-bg': token.colorFillTertiary,
    '--ed-code-inline-text': token.colorText,
    '--ed-code-bg': token.colorFillQuaternary,
    '--ed-code-border': token.colorBorderSecondary,
    '--ed-code-text': token.colorText,
    '--ed-mark-bg': token.colorWarningBg,
    '--ed-selection-bg': token.colorPrimaryBg,
    '--ed-th-bg': token.colorFillQuaternary,
    '--ed-bubble-bg': token.colorBgElevated,
    '--ed-input-bg': token.colorBgContainer
  } as React.CSSProperties

  return (
    <div className={`tiptap-editor-root ${className ?? ''}`} style={cssVars} {...FIND_OWNER_PROPS}>
      {editor && !readOnly && showToolbar && (
        <EditorToolbar
          editor={editor}
          token={token}
          onLinkClick={openLinkPop}
          onInsertMedia={openMediaDialog}
          onFind={() => setFindOpen(true)}
          onToggleSource={toggleSourceMode}
          sourceMode={sourceMode}
          showSourceToggle={showSourceToggle}
        />
      )}

      {editor && !readOnly && !sourceMode && (
        <EditorFindBar editor={editor} open={findOpen} onClose={() => setFindOpen(false)} />
      )}

      <div className="tiptap-editor-scroll custom-scrollbar" ref={scrollRef}>
        <div className="tiptap-editor-body">
          {sourceMode ? (
            <textarea
              ref={sourceTextareaRef}
              className="tiptap-source-editor"
              value={sourceText}
              spellCheck={false}
              onChange={(event) => {
                const next = event.target.value
                sourceTextRef.current = next
                setSourceText(next)
                onChangeRef.current?.(next)
              }}
            />
          ) : (
            <EditorContent editor={editor} />
          )}
        </div>
      </div>

      {editor && !readOnly && !sourceMode && (
        <BubbleMenu
          editor={editor}
          className="tiptap-bubble-menu"
          // The menu defaults to the editor's parent, which lives inside the scroll container
          // (`overflow-y: auto`). Near the top of the document the menu was clipped by that
          // container/toolbar. Render it on body with fixed positioning instead; Floating UI's
          // flip middleware then keeps it inside the viewport.
          appendTo={appendBubbleToBody}
          // The portal is outside `.tiptap-editor-root`, so pass the editor's CSS variables along;
          // otherwise the menu's border/background tokens would be unresolved on body.
          style={cssVars}
          options={{
            strategy: 'fixed',
            placement: 'top',
            offset: 8,
            scrollTarget: bubbleScrollTarget ?? undefined
          }}
          shouldShow={({ state }) => {
            const { selection } = state
            // Text-format buttons are useless for atomic nodes (Mermaid/KaTeX/media); images and
            // media blocks are the exceptions: they carry alignment (and images width/caption).
            if (selection instanceof NodeSelection) {
              return selection.node.type.name === 'image' || selection.node.type.name === 'media'
            }
            // Code blocks are literal text: marks are not allowed, so every formatting action in
            // the bubble would be a no-op. The quote entry is still useful, so show the bubble for
            // a code selection only when the file editor provides `onQuote`.
            if (isCodeBlockSelection(selection)) return Boolean(onQuote)
            return Boolean(selection && !selection.empty)
          }}
        >
          <BubbleButtons
            editor={editor}
            onLinkClick={openLinkPop}
            onEditCaption={openCaptionDialog}
            onQuote={onQuote}
          />
        </BubbleMenu>
      )}

      {!readOnly && (
        <MediaInsertModal
          open={mediaModal.open}
          kind={mediaModal.kind}
          onCancel={() => setMediaModal((current) => ({ ...current, open: false }))}
          onInsert={(payload) => {
            void handleInsertMedia(payload)
          }}
        />
      )}

      {!readOnly && (
        <ImageCaptionModal
          open={captionModal.open}
          initialValue={captionModal.value}
          onCancel={() => setCaptionModal((current) => ({ ...current, open: false }))}
          onSave={(caption) => {
            const ed = editorRef.current
            if (ed && !ed.isDestroyed) {
              ed.chain().updateAttributes('image', { caption }).run()
            }
            setCaptionModal((current) => ({ ...current, open: false }))
          }}
        />
      )}

      {linkPop && (
        <div className="tiptap-link-pop" style={{ top: linkPop.top, left: linkPop.left }}>
          <input
            ref={linkInputRef}
            autoFocus
            defaultValue={linkPop.value}
            placeholder={t('markdown.editor.linkPlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyLink(e.currentTarget.value)
              if (e.key === 'Escape') setLinkPop(null)
            }}
          />
          <button
            className="link-apply"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (linkInputRef.current) applyLink(linkInputRef.current.value)
            }}
          >
            {t('common.action.confirm')}
          </button>
          <button
            className="link-cancel"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setLinkPop(null)}
          >
            {t('common.action.cancel')}
          </button>
        </div>
      )}
    </div>
  )
}

/* ──────────── Toolbar ──────────── */

interface EditorToolbarProps {
  editor: Editor
  token: GlobalToken
  onLinkClick: () => void
  onInsertMedia: (kind: MediaInsertKind) => void
  onFind: () => void
  onToggleSource: () => void
  sourceMode: boolean
  showSourceToggle: boolean
}

/**
 * Label keys for the toolbar heading dropdown (i18next keys are resource-typed, so they are
 * narrowed to literals)
 */
type ToolbarHeadingLabelKey =
  | 'markdown.toolbar.paragraph'
  | 'markdown.toolbar.heading1'
  | 'markdown.toolbar.heading2'
  | 'markdown.toolbar.heading3'
  | 'markdown.toolbar.heading4'

const EditorToolbar: React.FC<EditorToolbarProps> = ({
  editor,
  onLinkClick,
  onInsertMedia,
  onFind,
  onToggleSource,
  sourceMode,
  showSourceToggle
}) => {
  const { t } = useTranslation()
  const platform = window.api.platform
  const modShortcut = (key: string): string => formatShortcut(key, { mod: true }, platform)
  const state = useEditorState({
    editor,
    selector: ({ editor: ed }) =>
      ed
        ? {
            canUndo: ed.can().undo(),
            canRedo: ed.can().redo(),
            bold: ed.isActive('bold'),
            italic: ed.isActive('italic'),
            underline: ed.isActive('underline'),
            strike: ed.isActive('strike'),
            code: ed.isActive('code'),
            highlight: ed.isActive('highlight'),
            link: ed.isActive('link'),
            blockquote: ed.isActive('blockquote'),
            bulletList: ed.isActive('bulletList'),
            orderedList: ed.isActive('orderedList'),
            taskList: ed.isActive('taskList'),
            table: ed.isActive('table'),
            codeBlock: ed.isActive('codeBlock'),
            heading:
              ([1, 2, 3, 4, 5, 6] as const).find((l) => ed.isActive('heading', { level: l })) ?? 0,
            chars: countCharacters(ed.state.doc.textContent)
          }
        : null
  })

  if (!state) return null

  // Source mode edits the raw Markdown string, not the ProseMirror document. Showing formatting
  // buttons here would mutate a hidden document and then be overwritten when the user returns.
  if (sourceMode) {
    return (
      <div className="tiptap-toolbar">
        <Tooltip title={t('markdown.toolbar.sourceActive')} placement="bottom">
          <button
            className="tiptap-toolbar-btn tiptap-toolbar-btn-active"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onToggleSource}
          >
            <RiCodeSSlashLine size={15} />
          </button>
        </Tooltip>
        <span className="tiptap-toolbar-label">{t('markdown.toolbar.source')}</span>
        <div className="tiptap-toolbar-spacer" />
      </div>
    )
  }

  const prevent = (e: React.MouseEvent): void => e.preventDefault()

  const btn = (
    title: string,
    icon: React.ReactNode,
    action: () => void,
    active = false,
    disabled = false
  ): React.ReactNode => (
    /* The toolbar sits flush against the top edge of the editor, so tooltips always open downward:
       upward would cover the row of buttons/tabs above (reported by the user on 2026-09-26) */
    <Tooltip title={title} key={title} placement="bottom">
      <button
        className={`tiptap-toolbar-btn${active ? ' tiptap-toolbar-btn-active' : ''}`}
        onMouseDown={prevent}
        onClick={action}
        disabled={disabled}
      >
        {icon}
      </button>
    </Tooltip>
  )

  const headingItems: { key: string; label: string }[] = [
    { key: 'p', label: t('markdown.toolbar.paragraph') },
    { key: 'h1', label: t('markdown.toolbar.heading1') },
    { key: 'h2', label: t('markdown.toolbar.heading2') },
    { key: 'h3', label: t('markdown.toolbar.heading3') },
    { key: 'h4', label: t('markdown.toolbar.heading4') }
  ]

  /* Current label of the heading dropdown: uses the same source as the dropdown options to
     avoid drift between the two */
  const headingLabelKeys: Record<number, ToolbarHeadingLabelKey> = {
    1: 'markdown.toolbar.heading1',
    2: 'markdown.toolbar.heading2',
    3: 'markdown.toolbar.heading3',
    4: 'markdown.toolbar.heading4'
  }

  return (
    <div className="tiptap-toolbar">
      {btn(
        t('markdown.toolbar.undo'),
        <RiArrowGoBackLine size={15} />,
        () => editor.chain().focus().undo().run(),
        false,
        !state.canUndo
      )}
      {btn(
        t('markdown.toolbar.redo'),
        <RiArrowGoForwardLine size={15} />,
        () => editor.chain().focus().redo().run(),
        false,
        !state.canRedo
      )}
      <div className="tiptap-toolbar-divider" />
      <Dropdown
        trigger={['click']}
        menu={{
          items: headingItems,
          selectable: true,
          selectedKeys: [state.heading ? `h${state.heading}` : 'p'],
          onClick: ({ key }) => {
            if (key === 'p') {
              editor.chain().focus().setParagraph().run()
            } else {
              editor
                .chain()
                .focus()
                .toggleHeading({ level: Number(key.slice(1)) as 1 | 2 | 3 | 4 })
                .run()
            }
          }
        }}
      >
        <button className="tiptap-toolbar-btn" onMouseDown={prevent}>
          {state.heading ? t(headingLabelKeys[state.heading]) : t('markdown.toolbar.paragraph')}
          <RiArrowDropDownLine size={14} style={{ marginLeft: 1 }} />
        </button>
      </Dropdown>
      <div className="tiptap-toolbar-divider" />
      {btn(
        t('markdown.toolbar.bold', { shortcut: modShortcut('B') }),
        <RiBold size={15} />,
        () => editor.chain().focus().toggleBold().run(),
        state.bold
      )}
      {btn(
        t('markdown.toolbar.italic', { shortcut: modShortcut('I') }),
        <RiItalic size={15} />,
        () => editor.chain().focus().toggleItalic().run(),
        state.italic
      )}
      {btn(
        t('markdown.toolbar.underline', { shortcut: modShortcut('U') }),
        <RiUnderline size={15} />,
        () => editor.chain().focus().toggleUnderline().run(),
        state.underline
      )}
      {btn(
        t('markdown.toolbar.strike'),
        <RiStrikethrough size={15} />,
        () => editor.chain().focus().toggleStrike().run(),
        state.strike
      )}
      {btn(
        t('markdown.toolbar.inlineCode'),
        <RiCodeLine size={15} />,
        () => editor.chain().focus().toggleCode().run(),
        state.code
      )}
      {btn(
        t('markdown.toolbar.highlight'),
        <RiMarkPenLine size={15} />,
        () => editor.chain().focus().toggleHighlight().run(),
        state.highlight
      )}
      <div className="tiptap-toolbar-divider" />
      {btn(
        t('markdown.toolbar.link', { shortcut: modShortcut('K') }),
        <RiLink size={15} />,
        onLinkClick,
        state.link
      )}
      {state.link &&
        btn(t('markdown.toolbar.unlink'), <RiLinkUnlinkM size={15} />, () =>
          editor.chain().focus().extendMarkRange('link').unsetLink().run()
        )}
      {btn(
        t('markdown.toolbar.blockquote'),
        <RiDoubleQuotesL size={15} />,
        () => editor.chain().focus().toggleBlockquote().run(),
        state.blockquote
      )}
      {btn(
        t('markdown.toolbar.bulletList'),
        <RiListUnordered size={15} />,
        () => editor.chain().focus().toggleBulletList().run(),
        state.bulletList
      )}
      {btn(
        t('markdown.toolbar.orderedList'),
        <RiListOrdered size={15} />,
        () => editor.chain().focus().toggleOrderedList().run(),
        state.orderedList
      )}
      {btn(
        t('markdown.toolbar.taskList'),
        <RiCheckboxLine size={15} />,
        () => editor.chain().focus().toggleTaskList().run(),
        state.taskList
      )}
      {state.table && (
        <Dropdown
          trigger={['click']}
          menu={{
            items: [
              {
                key: 'addRowBefore',
                icon: <RiInsertRowTop size={15} />,
                label: t('markdown.toolbar.tableAddRowBefore')
              },
              {
                key: 'addRowAfter',
                icon: <RiInsertRowBottom size={15} />,
                label: t('markdown.toolbar.tableAddRowAfter')
              },
              {
                key: 'deleteRow',
                icon: <RiDeleteRow size={15} />,
                label: t('markdown.toolbar.tableDeleteRow')
              },
              { type: 'divider' as const },
              {
                key: 'addColumnBefore',
                icon: <RiInsertColumnLeft size={15} />,
                label: t('markdown.toolbar.tableAddColumnBefore')
              },
              {
                key: 'addColumnAfter',
                icon: <RiInsertColumnRight size={15} />,
                label: t('markdown.toolbar.tableAddColumnAfter')
              },
              {
                key: 'deleteColumn',
                icon: <RiDeleteColumn size={15} />,
                label: t('markdown.toolbar.tableDeleteColumn')
              },
              { type: 'divider' as const },
              {
                key: 'deleteTable',
                icon: <RiDeleteBin6Line size={15} />,
                label: t('markdown.toolbar.tableDelete')
              }
            ],
            onClick: ({ key }) => {
              const chain = editor.chain().focus()
              if (key === 'addRowBefore') chain.addRowBefore().run()
              else if (key === 'addRowAfter') chain.addRowAfter().run()
              else if (key === 'deleteRow') chain.deleteRow().run()
              else if (key === 'addColumnBefore') chain.addColumnBefore().run()
              else if (key === 'addColumnAfter') chain.addColumnAfter().run()
              else if (key === 'deleteColumn') chain.deleteColumn().run()
              else if (key === 'deleteTable') chain.deleteTable().run()
            }
          }}
        >
          <button className="tiptap-toolbar-btn" onMouseDown={prevent}>
            <RiTable2 size={15} />
          </button>
        </Dropdown>
      )}
      {btn(
        t('markdown.toolbar.codeBlock'),
        <RiCodeBoxLine size={15} />,
        () => editor.chain().focus().toggleCodeBlock().run(),
        state.codeBlock
      )}
      <Dropdown
        trigger={['click']}
        menu={{
          items: [
            {
              key: 'image',
              icon: <RiImageLine size={15} />,
              label: t('markdown.toolbar.insertImage')
            },
            {
              key: 'video',
              icon: <RiVideoLine size={15} />,
              label: t('markdown.toolbar.insertVideo')
            },
            {
              key: 'audio',
              icon: <RiMusic2Line size={15} />,
              label: t('markdown.toolbar.insertAudio')
            },
            {
              key: 'embed',
              icon: <RiGlobalLine size={15} />,
              label: t('markdown.toolbar.insertEmbed')
            },
            { type: 'divider' as const },
            {
              key: 'table',
              icon: <RiTable2 size={15} />,
              label: t('markdown.slash.table')
            }
          ],
          onClick: ({ key }) => {
            if (key === 'table') {
              editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
              return
            }
            onInsertMedia(key as MediaInsertKind)
          }
        }}
      >
        <button
          className="tiptap-toolbar-btn"
          onMouseDown={prevent}
          title={t('markdown.toolbar.insert')}
        >
          <RiAddLine size={16} />
          <RiArrowDropDownLine size={12} />
        </button>
      </Dropdown>
      {btn(t('markdown.toolbar.horizontalRule'), <RiSeparator size={15} />, () =>
        editor.chain().focus().setHorizontalRule().run()
      )}
      <div className="tiptap-toolbar-divider" />
      {btn(
        t('markdown.toolbar.find', { shortcut: modShortcut('F') }),
        <RiSearchLine size={15} />,
        onFind
      )}
      {showSourceToggle
        ? btn(
            sourceMode ? t('markdown.toolbar.sourceActive') : t('markdown.toolbar.source'),
            <RiCodeSSlashLine size={15} />,
            onToggleSource,
            sourceMode
          )
        : null}
      <div className="tiptap-toolbar-spacer" />
      <span className="tiptap-toolbar-label">
        {/*
          Digits use the monospace font, Chinese uses the default UI font (see the font rules
          at the top of the file)
        */}
        <Trans
          i18nKey="markdown.editor.charCount"
          count={state.chars}
          components={{ mono: <span style={{ fontFamily: MONO_FONT }} /> }}
        />
      </span>
    </div>
  )
}

/* ──────────── Bubble menu (floats on text selection) ──────────── */

interface BubbleButtonsProps {
  editor: Editor
  onLinkClick: () => void
  onEditCaption: () => void
  /** Workspace file editor: quote the selection into the composer */
  onQuote?: (text: string) => void
}

const BubbleButtons: React.FC<BubbleButtonsProps> = ({
  editor,
  onLinkClick,
  onEditCaption,
  onQuote
}) => {
  const { t } = useTranslation()
  const platform = window.api.platform
  const modShortcut = (key: string): string => formatShortcut(key, { mod: true }, platform)
  const state = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      if (!ed) return null
      const selection = ed.state.selection
      const image =
        selection instanceof NodeSelection && selection.node.type.name === 'image'
          ? {
              width: selection.node.attrs.width as string | null,
              align: (selection.node.attrs.align as string | null) ?? null
            }
          : null
      const media =
        selection instanceof NodeSelection && selection.node.type.name === 'media'
          ? { align: (selection.node.attrs.align as string | null) ?? null }
          : null
      return {
        bold: ed.isActive('bold'),
        italic: ed.isActive('italic'),
        underline: ed.isActive('underline'),
        strike: ed.isActive('strike'),
        code: ed.isActive('code'),
        highlight: ed.isActive('highlight'),
        link: ed.isActive('link'),
        codeBlock: isCodeBlockSelection(selection),
        // Row/column commands only apply while editing inside a cell. `isActive('table')` is also
        // true when the selection merely *contains* a table (or a table node is selected), which
        // showed buttons that could not do anything for the current selection.
        inTable: isEditingTable(ed),
        image,
        media
      }
    }
  })

  if (!state) return null

  const prevent = (e: React.MouseEvent): void => e.preventDefault()
  const btn = (
    title: string,
    icon: React.ReactNode,
    action: () => void,
    active = false
  ): React.ReactNode => (
    <Tooltip title={title} key={title} placement="bottom">
      <button
        className={`tiptap-toolbar-btn${active ? ' tiptap-toolbar-btn-active' : ''}`}
        onMouseDown={prevent}
        onClick={action}
      >
        {icon}
      </button>
    </Tooltip>
  )

  const alignButton = (
    type: 'image' | 'media',
    current: string | null,
    value: 'left' | 'center' | 'right',
    label: string,
    icon: React.ReactNode
  ): React.ReactNode =>
    btn(
      label,
      icon,
      () =>
        editor
          .chain()
          .focus()
          .updateAttributes(type, { align: value === 'left' ? null : value })
          .run(),
      (current ?? 'left') === value
    )

  /** Quote the current formatting selection as plain text; the file editor adds the source lines. */
  const quoteSelection = (): void => {
    const { from, to } = editor.state.selection
    if (from === to) return
    onQuote?.(editor.state.doc.textBetween(from, to, '\n'))
  }

  const quoteButton = onQuote
    ? btn(
        t('markdown.toolbar.quoteText'),
        <RiDoubleQuotesL size={14} aria-hidden="true" />,
        quoteSelection
      )
    : null

  if (state.codeBlock) return quoteButton

  if (state.media) {
    return (
      <>
        <span className="tiptap-toolbar-label">{t('markdown.image.align')}</span>
        {alignButton(
          'media',
          state.media.align,
          'left',
          t('markdown.image.alignLeft'),
          <RiAlignLeft size={14} />
        )}
        {alignButton(
          'media',
          state.media.align,
          'center',
          t('markdown.image.alignCenter'),
          <RiAlignCenter size={14} />
        )}
        {alignButton(
          'media',
          state.media.align,
          'right',
          t('markdown.image.alignRight'),
          <RiAlignRight size={14} />
        )}
      </>
    )
  }

  if (state.image) {
    const currentWidth = state.image.width == null ? null : String(state.image.width)
    const presets: Array<string | null> = [null, '25%', '50%', '75%', '100%']
    return (
      <>
        <span className="tiptap-toolbar-label">{t('markdown.image.align')}</span>
        {alignButton(
          'image',
          state.image.align,
          'left',
          t('markdown.image.alignLeft'),
          <RiAlignLeft size={14} />
        )}
        {alignButton(
          'image',
          state.image.align,
          'center',
          t('markdown.image.alignCenter'),
          <RiAlignCenter size={14} />
        )}
        {alignButton(
          'image',
          state.image.align,
          'right',
          t('markdown.image.alignRight'),
          <RiAlignRight size={14} />
        )}
        <div className="tiptap-toolbar-divider" />
        <span className="tiptap-toolbar-label">{t('markdown.image.width')}</span>
        {presets.map((width) =>
          btn(
            width ?? t('markdown.image.auto'),
            <span style={{ fontSize: 11, padding: '0 3px' }}>
              {width ?? t('markdown.image.autoShort')}
            </span>,
            () => editor.chain().updateAttributes('image', { width }).run(),
            (width ?? null) === currentWidth
          )
        )}
        {btn(t('markdown.image.caption'), <RiText size={14} />, onEditCaption)}
      </>
    )
  }

  return (
    <>
      {quoteButton ? (
        <>
          {quoteButton}
          <div className="tiptap-toolbar-divider" />
        </>
      ) : null}
      {btn(
        t('markdown.toolbar.boldShort'),
        <RiBold size={14} />,
        () => editor.chain().focus().toggleBold().run(),
        state.bold
      )}
      {btn(
        t('markdown.toolbar.italicShort'),
        <RiItalic size={14} />,
        () => editor.chain().focus().toggleItalic().run(),
        state.italic
      )}
      {btn(
        t('markdown.toolbar.underlineShort'),
        <RiUnderline size={14} />,
        () => editor.chain().focus().toggleUnderline().run(),
        state.underline
      )}
      {btn(
        t('markdown.toolbar.strike'),
        <RiStrikethrough size={14} />,
        () => editor.chain().focus().toggleStrike().run(),
        state.strike
      )}
      {btn(
        t('markdown.toolbar.inlineCode'),
        <RiCodeLine size={14} />,
        () => editor.chain().focus().toggleCode().run(),
        state.code
      )}
      {btn(
        t('markdown.toolbar.highlight'),
        <RiMarkPenLine size={14} />,
        () => editor.chain().focus().toggleHighlight().run(),
        state.highlight
      )}
      {btn(
        t('markdown.toolbar.link', { shortcut: modShortcut('K') }),
        <RiLink size={14} />,
        onLinkClick,
        state.link
      )}
      {state.inTable && (
        <>
          <div className="tiptap-toolbar-divider" />
          {btn(t('markdown.toolbar.tableAddRowBefore'), <RiInsertRowTop size={14} />, () =>
            editor.chain().focus().addRowBefore().run()
          )}
          {btn(t('markdown.toolbar.tableAddRowAfter'), <RiInsertRowBottom size={14} />, () =>
            editor.chain().focus().addRowAfter().run()
          )}
          {btn(t('markdown.toolbar.tableDeleteRow'), <RiDeleteRow size={14} />, () =>
            editor.chain().focus().deleteRow().run()
          )}
          {btn(t('markdown.toolbar.tableAddColumnBefore'), <RiInsertColumnLeft size={14} />, () =>
            editor.chain().focus().addColumnBefore().run()
          )}
          {btn(t('markdown.toolbar.tableAddColumnAfter'), <RiInsertColumnRight size={14} />, () =>
            editor.chain().focus().addColumnAfter().run()
          )}
          {btn(t('markdown.toolbar.tableDeleteColumn'), <RiDeleteColumn size={14} />, () =>
            editor.chain().focus().deleteColumn().run()
          )}
          {btn(t('markdown.toolbar.tableDelete'), <RiDeleteBin6Line size={14} />, () =>
            editor.chain().focus().deleteTable().run()
          )}
        </>
      )}
      {btn(t('markdown.toolbar.clearFormat'), <RiFormatClear size={14} />, () =>
        editor.chain().focus().unsetAllMarks().clearNodes().run()
      )}
    </>
  )
}

export default TipTapMarkdownEditor
