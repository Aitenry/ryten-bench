/**
 * Cover guidance and localized validation messages for the library AI tools.
 *
 * Every document/todo create command (doc.create / todo.add) requires a cover: the model
 * generates the image itself and passes it through the `cover` field. Covers are stored through
 * the same image transaction paths as UI-uploaded covers. Folders have no cover image.
 */
import { mainFormat } from '../../i18n'
import { getCoverToolTexts } from '../../i18n/tool-results-cover'
import {
  MAX_COVER_MB,
  normalizeCoverInput,
  type CoverErrorCode
} from './cover-image'

/** Schema field description shared by the docs / todos write tools. */
export const COVER_FIELD_DESCRIPTION =
  'Cover image. REQUIRED for create commands: generate a cover image yourself — preferably raw SVG markup (12:5, e.g. <svg xmlns="http://www.w3.org/2000/svg" width="1200" height="500" viewBox="0 0 1200 500">…</svg>); also accepts an image data URL (PNG/JPEG/WebP/GIF/SVG) or a local image file path. On update commands it replaces the existing cover; pass null to clear it.'

/** Tool-description paragraph explaining the required self-generated cover. */
export const COVER_TOOL_NOTE = `Cover requirement: every document and to-do create command requires cover. Generate the cover image yourself and pass it as cover — author a clean 12:5 SVG (background/gradient, simple shapes, an icon or a short title drawn from the content; no script/foreignObject/handlers) or provide an image data URL or a local image file path. Create calls without a valid cover are rejected. Update commands accept cover to replace it (null clears it).`

export type ResolvedCover =
  | { ok: true; provided: false }
  | { ok: true; provided: true; dataUrl: string | null }
  | { ok: false; message: string }

function formatCoverError(code: CoverErrorCode, filePath: string | undefined): string {
  const text = getCoverToolTexts().cover
  switch (code) {
    case 'required':
      return text.required
    case 'empty':
      return text.empty
    case 'invalid-format':
      return text.invalidFormat
    case 'invalid-svg':
      return text.invalidSvg
    case 'file-not-found':
      return mainFormat(text.fileNotFound, { path: filePath ?? '' })
    case 'unsupported-url':
      return text.unsupportedUrl
    case 'too-large':
      return mainFormat(text.tooLarge, { maxMb: MAX_COVER_MB })
  }
}

/** Normalize a cover argument and return a localized tool-result message on failure. */
export async function resolveCoverInput(
  raw: string | null | undefined,
  options: { required?: boolean } = {}
): Promise<ResolvedCover> {
  const result = await normalizeCoverInput(raw, options)
  if (result.ok) return result
  return { ok: false, message: formatCoverError(result.code, result.path) }
}
