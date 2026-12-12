import React, { useEffect, useState } from 'react'
import harnessApi from '@renderer/api/harness'
import { workspaceImagePath } from './workspace-image-path'

/**
 * An `<img>` for Markdown replies that also understands **workspace paths**.
 *
 * Background (production 2026-12-10): an assistant reply embedded its screenshots as
 * `![current state](/shot.png)`. The files were in the conversation workspace, but the renderer resolved
 * `/shot.png` against its own origin - in a packaged build that is `file:///D:/shot.png`, i.e. the
 * drive root - so every image showed the browser's broken-image icon. Similarly, a plain
 * `shot.png` resolved against the HTML file, not the workspace.
 *
 * Behaviour:
 * - data/blob/http(s)/plugin URLs keep the normal `<img>` path (the resolver never intercepts them);
 * - a workspace-looking path is read by the main process (confined to the workspace, magic-byte
 *   checked, 10 MB cap) and rendered as a `data:` URL, which the CSP already allows;
 * - while loading, a neutral placeholder keeps the layout from jumping;
 * - when the file is missing/outside/not an image, a compact alt-text placeholder replaces the
 *   browser's broken-image icon.
 */

interface ResolvedWorkspaceImage {
  path: string
  dataUrl: string
  mimeType: string
  bytes: number
}

type ImageState =
  { status: 'loading' } | { status: 'ready'; image: ResolvedWorkspaceImage } | { status: 'failed' }

/**
 * Cache the IPC read per **resolved** source.
 *
 * A chat re-renders the same Markdown on every streamed batch, so without this the same screenshot
 * would be base64'd through IPC dozens of times. The cache is bounded; the main process returns the
 * resolved absolute path, so two workspaces cannot collide on `/shot.png`.
 */
const IMAGE_CACHE_LIMIT = 24
const imageCache = new Map<string, Promise<ResolvedWorkspaceImage | null>>()

function loadWorkspaceImage(path: string): Promise<ResolvedWorkspaceImage | null> {
  const cached = imageCache.get(path)
  if (cached) return cached
  const pending = harnessApi.workspace.readImage(path).catch(() => null)
  imageCache.set(path, pending)
  if (imageCache.size > IMAGE_CACHE_LIMIT) {
    const oldest = imageCache.keys().next().value
    if (oldest !== undefined) imageCache.delete(oldest)
  }
  return pending
}

/** Markdown `components.img` replacement. */
export function MarkdownImage(props: React.ComponentPropsWithoutRef<'img'>): React.ReactElement {
  const {
    // react-markdown passes its AST node; destructure it only so it is not spread onto <img>.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- stripped from DOM props
    node: _node,
    src,
    alt,
    width,
    height,
    ...rest
  } = props as React.ComponentPropsWithoutRef<'img'> & {
    node?: unknown
  }
  const candidate = workspaceImagePath(src)
  const [state, setState] = useState<ImageState>({ status: 'loading' })

  useEffect(() => {
    if (!candidate) return
    let active = true
    setState({ status: 'loading' })
    void loadWorkspaceImage(candidate).then((image) => {
      if (!active) return
      setState(image ? { status: 'ready', image } : { status: 'failed' })
    })
    return () => {
      active = false
    }
  }, [candidate])

  // Not a workspace path: keep browser-native handling (remote/data/plugin images).
  if (!candidate) {
    return <img {...rest} src={src} alt={alt} width={width} height={height} loading="lazy" />
  }

  if (state.status === 'ready') {
    return (
      <img
        {...rest}
        src={state.image.dataUrl}
        alt={alt}
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
      />
    )
  }

  if (state.status === 'failed') {
    return (
      <span
        className="markdown-image-fallback"
        title={alt ? `${alt}: ${candidate}` : candidate}
        data-image-state="failed"
      >
        {alt || candidate}
      </span>
    )
  }

  return (
    <span
      className="markdown-image-pending"
      style={{ width: width || undefined, height: height || undefined }}
      aria-label={alt || undefined}
      aria-busy="true"
      data-image-state="loading"
    />
  )
}
