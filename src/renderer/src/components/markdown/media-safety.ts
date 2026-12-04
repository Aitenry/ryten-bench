import { visit } from 'unist-util-visit'

/**
 * Rehype guard for embedded media.
 *
 * The sanitizer allows the `data:` scheme on `src` so pasted screenshots (stored as data URLs) and
 * inline audio/video render in the preview. That allowance must not extend to `<iframe>`: a
 * `data:text/html` iframe would execute arbitrary markup. This plugin keeps iframes on http(s)
 * only; image/video/audio data URLs are still allowed by the sanitizer.
 */
export function rehypeMediaSrcGuard() {
  return (tree: unknown): void => {
    visit(
      tree as never,
      'element',
      (node: { tagName?: string; properties?: Record<string, unknown> }) => {
        if (node.tagName !== 'iframe') return
        const src = node.properties?.src
        if (typeof src === 'string' && !/^https?:\/\//i.test(src)) {
          delete node.properties?.src
        }
        // Always sandbox embedded pages: they are user/AI-provided content, not app code. The
        // allowlist keeps normal video/embed players working while preventing top-level navigation.
        node.properties = {
          ...node.properties,
          sandbox: 'allow-scripts allow-same-origin allow-presentation allow-popups'
        }
      }
    )
  }
}
