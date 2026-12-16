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
  'Cover image. REQUIRED for create commands: generate a cover image yourself on a 12:5 canvas — use 1200×500 (raw SVG preferred: <svg xmlns="http://www.w3.org/2000/svg" width="1200" height="500" viewBox="0 0 1200 500">…</svg>, with an edge-to-edge background and all shapes/text inside the canvas). Also accepts a 12:5 image data URL (PNG/JPEG/WebP/GIF/SVG, e.g. 1200×500) or a local image file path. Any cover whose width/height ratio is not 12:5 is rejected. On update commands it replaces the existing cover; pass null to clear it.'

/** Tool-description paragraph explaining the required self-generated cover. */
export const COVER_TOOL_NOTE = `Cover requirement: every document and to-do create command requires cover. Generate the cover yourself on a 12:5 canvas — 1200×500, ratio 2.4:1 — and pass it as cover. Prefer a clean SVG with width="1200" height="500" viewBox="0 0 1200 500": fill the background edge-to-edge, keep every shape and text inside the 1200×500 canvas (no overflow, no outer margin/frame; no script/foreignObject/handlers), using simple shapes, an icon or a short title drawn from the content. Alternatively provide a 12:5 image data URL or local image file path. Covers whose width/height ratio is not 12:5 are rejected — regenerate at 1200×500 before retrying. Create calls without a valid cover are rejected. Update commands accept cover to replace it (null clears it).`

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
    case 'invalid-aspect':
      return text.invalidAspect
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
