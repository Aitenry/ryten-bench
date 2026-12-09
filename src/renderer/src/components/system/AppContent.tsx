// AppContent.tsx
import React, { useEffect, useCallback } from 'react'
import AppShell from '@renderer/components/system/shell/AppShell'
import LockScreen from '@renderer/components/system/LockScreen'
import { MessageProvider } from '@renderer/providers/MessageProvider'
import { installLockScreenBridge, requestLock, useLockScreenState } from './lock-screen-state'

/**
 * Whether a transient surface (dialog, dropdown, popover) is open and therefore owns Escape.
 *
 * The app-wide Escape shortcut locks the screen. Without this guard, pressing Escape to dismiss
 * Settings (or a dropdown/quick switcher) also locked the app: the dialog closed and the vault gate
 * appeared in the same keystroke. Antd keeps closed portals in the DOM, so presence alone is not
 * enough — the element must be visible.
 */
function escapeOwnedByOverlay(): boolean {
  const candidates = document.querySelectorAll<HTMLElement>(
    '.ant-modal-wrap, .ant-dropdown:not(.ant-dropdown-hidden), .ant-select-dropdown:not(.ant-select-dropdown-hidden), [role="dialog"], [data-harness-slash-menu], [data-harness-file-menu]'
  )
  for (const element of candidates) {
    if (element.getAttribute('aria-hidden') === 'true') continue
    const style = window.getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    const rect = element.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return true
  }
  return false
}

/**
 * Application content layer: shell + lock screen.
 *
 * Lock screen state is not held by a `useState` here (the old implementation unlocked on page
 * refresh): `locked` comes from the main-process snapshot (`lock-screen-state.ts`), and locking
 * (Esc, idle, minimize, system lock) also lives in the main process (`src/main/lock/service.ts`).
 * The screen itself is the merged vault gate: it presents the shared `UnlockPanel` and unlocks by
 * verifying a vault factor, so this component only requests the lock on Esc.
 */
const AppContent: React.FC = () => {
  const { enabled, locked } = useLockScreenState()

  /**
   * Attach the main-process lock-screen push + initial fetch. Under StrictMode this mounts
   * twice; the bridge keeps a single IPC listener by reference counting, so events are not
   * handled twice.
   */
  useEffect(() => installLockScreenBridge(), [])

  // Manual lock on Esc: the main process refuses to lock when disabled or when no vault exists to
  // unlock the screen with (better for Esc to do nothing than to lock into an inaccessible screen).
  // Escape that belongs to an open dialog/dropdown (or an IME composition) must not also lock: the
  // owning surface consumes it and a second Escape is needed to trigger the shortcut.
  const handleLockScreen = useCallback((): void => {
    if (!enabled) return
    void requestLock().catch((error) => {
      console.error('[lock-screen] Failed to request lock:', error)
    })
  }, [enabled])

  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      if (escapeOwnedByOverlay()) return
      e.preventDefault()
      handleLockScreen()
    }

    document.addEventListener('keydown', handleKeyPress)

    return () => {
      document.removeEventListener('keydown', handleKeyPress)
    }
  }, [handleLockScreen])

  return (
    <MessageProvider>
      <AppShell />
      {locked && <LockScreen />}
    </MessageProvider>
  )
}

export default React.memo(AppContent)
