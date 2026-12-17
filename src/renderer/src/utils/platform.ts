/**
 * Cross-platform UI helpers for the renderer.
 *
 * The main process exposes `process.platform` through preload as `window.api.platform`; renderer
 * code must use that value instead of guessing from `navigator.platform` / userAgent, so Windows
 * (`win32`), macOS (`darwin`) and Linux (`linux`) are handled from one source.
 */

export type AppPlatform = NodeJS.Platform

/** Platform reported by the main process (win32 / darwin / linux) */
export function currentPlatform(): AppPlatform {
  return window.api.platform
}

/** Whether the given platform (default: current) is macOS */
export function isMacPlatform(platform: AppPlatform | string = currentPlatform()): boolean {
  return platform === 'darwin'
}

/** Mark `<body>` with the main-process platform so CSS can apply OS-specific window chrome */
export function installPlatformClass(): void {
  if (typeof document === 'undefined') return
  document.body.classList.add(`rb-platform-${currentPlatform()}`)
}

export interface ShortcutOptions {
  /** Include the primary command modifier (⌘ on macOS, Ctrl elsewhere) */
  mod?: boolean
  /** Include the Option/Alt modifier (⌥ on macOS, Alt elsewhere) */
  alt?: boolean
  /** Include Shift (⇧ on macOS, Shift elsewhere) */
  shift?: boolean
}

/**
 * Format a keyboard shortcut for display on the target platform:
 * - macOS: `⌘ + ⇧ + G`
 * - Windows / Linux: `Ctrl + Shift + G`
 *
 * The `platform` parameter is injectable so the pure formatting logic is unit-testable without a
 * browser window.
 */
export function formatShortcut(
  key: string,
  options: ShortcutOptions = {},
  platform: AppPlatform | string = currentPlatform()
): string {
  const mac = platform === 'darwin'
  const parts: string[] = []
  if (options.mod) parts.push(mac ? '⌘' : 'Ctrl')
  if (options.alt) parts.push(mac ? '⌥' : 'Alt')
  if (options.shift) parts.push(mac ? '⇧' : 'Shift')
  parts.push(key.toUpperCase())
  return parts.join(' + ')
}

/** Minimal keyboard event shape needed by the platform-aware shortcut matchers */
export interface ShortcutEventLike {
  key: string
  code?: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing?: boolean
}

/** A modifier combination to match (independent of how it is displayed) */
export interface ShortcutChord {
  key: string
  mod?: boolean
  alt?: boolean
  shift?: boolean
}

/**
 * Whether the event uses the platform's primary command modifier: Command (⌘) on macOS,
 * Control elsewhere. Rejecting the other modifier prevents macOS Emacs bindings (Ctrl+P/T/F in
 * text fields) and Windows/Linux Super combos from triggering app shortcuts.
 */
export function hasPrimaryModifier(
  event: Pick<ShortcutEventLike, 'ctrlKey' | 'metaKey'>,
  platform: AppPlatform | string = currentPlatform()
): boolean {
  return platform === 'darwin'
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey
}

/**
 * Match a letter key by `key` or `code`. macOS Option+letter composes a different character
 * (Option+G → ©), so `event.key` alone breaks Cmd+Option+G/F; `event.code` still names the
 * physical key.
 */
export function matchesLetterKey(
  event: Pick<ShortcutEventLike, 'key' | 'code'>,
  letter: string
): boolean {
  const normalized = letter.toLowerCase()
  return (
    event.key.toLowerCase() === normalized ||
    event.code === `Key${letter.toUpperCase()}`
  )
}

/** Match one keyboard event against an exact platform-aware chord */
export function matchesShortcut(
  event: ShortcutEventLike,
  chord: ShortcutChord,
  platform: AppPlatform | string = currentPlatform()
): boolean {
  if (event.isComposing) return false
  const primary = hasPrimaryModifier(event, platform)
  if (chord.mod ? !primary : event.ctrlKey || event.metaKey) return false
  if (Boolean(event.altKey) !== Boolean(chord.alt)) return false
  if (Boolean(event.shiftKey) !== Boolean(chord.shift)) return false
  if (/^[a-z]$/i.test(chord.key)) return matchesLetterKey(event, chord.key)
  return event.key.toLowerCase() === chord.key.toLowerCase()
}

/** Whether the event target is a text-editing control (shortcuts must not steal typing) */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).tagName !== 'string') return false
  const element = target as HTMLElement
  if (element.isContentEditable) return true
  const tag = element.tagName.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}
