import React, { useEffect, useState } from 'react'
import App from './App'
import StartupSplash from './components/system/StartupSplash'
import { AppErrorBoundary } from './components/system/AppErrorBoundary'
import { installLockScreenBridge, useLockScreenState } from './components/system/lock-screen-state'
import { useWindowTitle } from './window-title'

/**
 * Sync the current window title to the main process (the native title bar shows
 * `content - RytenBench`).
 *
 * The title content is declared in various places via `setWindowTitleSource` (plugin name /
 * page name / conversation mode, etc.); this component only subscribes and forwards it over IPC.
 */
const WindowTitleSync: React.FC = () => {
  const title = useWindowTitle()
  useEffect(() => {
    try {
      window.api.window.setTitle(title)
    } catch {
      // Ignore when the platform does not support it
    }
  }, [title])
  return null
}

/**
 * Root component: main UI + startup splash.
 *
 * Launch flow (user direction, 2026-12): when the app lock screen is enabled the order is
 * **passphrase page → loading page → main UI**. The lock screen is the merged vault gate
 * (`LockScreen`), so the loading page is deliberately **not** rendered while the lock screen is up.
 * Previously it stayed mounted underneath: the passphrase card covered it, yet the loading page was
 * already running (a blurred, animation-less surface behind the card), and its logo animation had
 * partly played before the unlock. Mounting it only after the unlock makes the loading page the
 * second step and lets the logo animation (sheen sweeping across the badge, twinkling sparks) start
 * from its first frame.
 *
 * `ready` is the synchronous preload seed (`lock-screen-state.ts`): without it the still-undecided
 * first frame would flash the loading page before the lock screen covers it.
 *
 * Without the lock screen (or after a normal unlock) the splash covers the main UI until
 * initialization and the first main-UI frame are ready, then fades into the app.
 */
const Root: React.FC = () => {
  const [startupDone, setStartupDone] = useState(false)
  const lockScreen = useLockScreenState()
  /**
   * The lock push/fetch bridge is also installed by AppContent (reference-counted, one IPC
   * listener no matter how many components subscribe); Root needs the state to choose its first
   * surface, so it subscribes here as well.
   */
  useEffect(() => installLockScreenBridge(), [])
  /** The loading page is the second step of a locked launch: it waits for the passphrase page. */
  const splashVisible = lockScreen.ready && !lockScreen.locked

  return (
    // The error boundary also covers the splash and title sync: previously `AppErrorBoundary`
    // only wrapped the inside of App, so an error during startup (StartupSplash timers or
    // subscriptions) would unmount the whole tree and blank the screen.
    <AppErrorBoundary>
      <WindowTitleSync />
      <App />
      {!startupDone && splashVisible && <StartupSplash onDone={() => setStartupDone(true)} />}
    </AppErrorBoundary>
  )
}

export default Root
