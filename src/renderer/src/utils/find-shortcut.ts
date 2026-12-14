/**
 * Shared keyboard ownership for Ctrl/Cmd+F.
 *
 * Several surfaces own "find":
 * - the conversation search overlay in the sidebar (`HarnessSidebar`);
 * - the TipTap editor find bar and the MarkdownView search bar;
 * - CodeMirror's search panel (file editor and diff view).
 *
 * The conversation search is only a fallback. It must never swallow Ctrl/Cmd+F from a local
 * find surface or from a different route. Local surfaces mark their root with
 * `FIND_OWNER_PROPS`; the conversation listener runs in the bubble phase and yields to:
 * - events already handled (`defaultPrevented`),
 * - events outside the harness route,
 * - events originating inside a marked local find surface,
 * - the lock screen.
 */
import { isHarnessHash } from '../route/paths'

/** Marker attribute on DOM subtrees that own Ctrl/Cmd+F themselves. */
export const FIND_OWNER_ATTRIBUTE = 'data-find-owner'

/** Selector for find-owning subtrees. */
export const FIND_OWNER_SELECTOR = `[${FIND_OWNER_ATTRIBUTE}]`

/** Props to spread on a find-owning root element. */
export const FIND_OWNER_PROPS = { [FIND_OWNER_ATTRIBUTE]: 'true' } as const

/** Minimal keyboard event shape needed to recognize Ctrl/Cmd+F. */
export interface FindShortcutEvent {
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
  key: string
  isComposing?: boolean
  defaultPrevented?: boolean
}

/** True for an unmodified Ctrl/Cmd+F press (no Shift/Alt, not during IME composition). */
export function isFindShortcut(event: FindShortcutEvent): boolean {
  if (event.isComposing) return false
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return false
  return event.key.toLowerCase() === 'f'
}

/** Closest ancestor (or the node itself) that declares itself a local find owner. */
export function closestFindOwner(target: EventTarget | null): Element | null {
  if (!target) return null
  const candidate = target as Element
  if (typeof candidate.closest !== 'function') return null
  return candidate.closest(FIND_OWNER_SELECTOR)
}

export interface ConversationFindContext {
  /** Hash-router location hash (`window.location.hash`) */
  hash: string
  /** Whether the lock screen currently owns input */
  lockScreenActive: boolean
  /** Event target (or focused element) of the keydown */
  target: EventTarget | null
}

/**
 * Whether a keydown should open the global conversation search.
 *
 * Local find surfaces, other routes, already-handled events and the lock screen keep their own
 * Ctrl/Cmd+F semantics.
 */
export function shouldOpenConversationFind(
  event: FindShortcutEvent,
  context: ConversationFindContext
): boolean {
  if (event.defaultPrevented) return false
  if (!isFindShortcut(event)) return false
  if (!isHarnessHash(context.hash)) return false
  if (context.lockScreenActive) return false
  if (closestFindOwner(context.target)) return false
  return true
}
