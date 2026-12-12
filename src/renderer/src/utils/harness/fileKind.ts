/**
 * Which workspace files belong in the in-app editor, and which belong to the OS.
 *
 * The editor is a text/code editor (CodeMirror). Opening a PNG / MP4 / MP3 / PDF / DOCX in it
 * produced a page of mojibake (user report 2026-12-01: "images, videos, audio and documents are
 * not supported; opening them shows mojibake"), so those are handed to the system default app
 * instead. Text formats — including text-based "documents" such as .md / .csv / .svg — stay in the
 * editor, where they can be edited and diff-reviewed.
 *
 * Two gates, because an extension is a hint and not a guarantee:
 * 1. `opensInSystemApp` — the well-known binary/media/document extensions;
 * 2. `looksBinary` — a NUL probe on content that was already read (unknown extension, extensionless
 *    file, or an extension that lies). It is the safety net that keeps mojibake from coming back.
 */

/** Lower-case extensions (no dot) that the text editor must not try to render */
const SYSTEM_APP_EXTENSIONS = new Set([
  // Images
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'ico',
  'tif',
  'tiff',
  'avif',
  'heic',
  'heif',
  'psd',
  'xcf',
  'raw',
  'cr2',
  'nef',
  'dng',
  // Video
  'mp4',
  'm4v',
  'mov',
  'avi',
  'mkv',
  'webm',
  'wmv',
  'flv',
  'mpg',
  'mpeg',
  'm2ts',
  '3gp',
  'ogv',
  // Audio
  'mp3',
  'wav',
  'flac',
  'aac',
  'ogg',
  'oga',
  'opus',
  'm4a',
  'wma',
  'aiff',
  'aif',
  'mid',
  'midi',
  'amr',
  // Documents (binary office / e-book formats)
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'rtf',
  'pages',
  'numbers',
  'key',
  'epub',
  'mobi',
  'azw3',
  // Archives & packages
  'zip',
  'rar',
  '7z',
  'tar',
  'gz',
  'bz2',
  'xz',
  'tgz',
  'iso',
  'dmg',
  'pkg',
  'deb',
  'rpm',
  'msi',
  'exe',
  'dll',
  'app',
  'apk',
  'jar',
  // Fonts
  'ttf',
  'otf',
  'woff',
  'woff2',
  'eot',
  // Other binaries (object files, databases, compiled output)
  'bin',
  'dat',
  'db',
  'sqlite',
  'sqlite3',
  'class',
  'pyc',
  'o',
  'obj',
  'lib',
  'so',
  'dylib',
  'wasm',
  'node',
  'asar'
])

/**
 * Should this file be opened with the system default app instead of the editor?
 *
 * Deliberately `.ts` is **not** in the list: TypeScript wins over the MPEG transport stream, and
 * the editor is the right home for source code. Text-based formats that merely look graphical
 * (`.svg`) or document-like (`.csv`) stay editable too.
 */
export function opensInSystemApp(filePath: string): boolean {
  const name = (filePath.split(/[\\/]/).pop() ?? '').toLowerCase()
  const dot = name.lastIndexOf('.')
  // `dot > 0`: a file literally named ".png" has no extension
  if (dot <= 0 || dot === name.length - 1) return false
  return SYSTEM_APP_EXTENSIONS.has(name.slice(dot + 1))
}

/**
 * Does already-decoded content look like binary data?
 *
 * Decoding a binary file as UTF-8 yields U+0000 for every 0x00 byte, and real text never contains
 * NUL, so the first one in the probe is decisive. Only the head is checked: one NUL is enough, and
 * the probe keeps a huge text file from being scanned twice.
 */
export function looksBinary(text: string): boolean {
  return text.slice(0, 8192).includes('\u0000')
}
