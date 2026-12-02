// AppContent.tsx
import React, { useEffect, useCallback } from 'react'
import AppShell from '@renderer/components/system/shell/AppShell'
import LockScreen from '@renderer/components/system/LockScreen'
import { MessageProvider } from '@renderer/providers/MessageProvider'
import { installLockScreenBridge, requestLock, useLockScreenState } from './lock-screen-state'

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
  // unlock the screen with (better for Esc to do nothing than to lock into an inaccessible screen)
  const handleLockScreen = useCallback((): void => {
    if (!enabled) return
    void requestLock().catch((error) => {
      console.error('[lock-screen] Failed to request lock:', error)
    })
  }, [enabled])

  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        handleLockScreen()
      }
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
