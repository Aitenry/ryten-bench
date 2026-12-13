import { app } from 'electron'
import logger from 'electron-log'
import { activeHarnessStreams, streamAbortControllers } from './context'
import { getDatabaseRef } from './database/instance'
import { clearDatabaseEncryptionKey } from './database/encryption-key'
import { backupSeam } from '@backup'
import { sealProfileForQuit } from './data-platform/vault/profile-vault-runtime'
import { listContributions } from './plugins/contributions'
import { APP_BEFORE_QUIT, type AppHook } from './plugins/app-hooks'
import { cancelDeferredSealForQuit } from './lock/service'
import {
  closeHarnessResources,
  flushHarnessStateBeforeQuit,
  stopHarness
} from './system/harness'
import { stopNotes } from './system/notes'
import {
  QUIT_FINAL_SNAPSHOT_TIMEOUT_MS,
  QUIT_HARD_EXIT_TIMEOUT_MS,
  raceWithTimeout,
  runQuitTeardown
} from './lifecycle-quit'

let isQuitting = false
/** Whether resource cleanup has finished (the final quit is allowed once it has) */
let cleanupDone = false
/** Hard-exit watchdog: no matter where the quit is stuck, force the process down after the bound. */
let hardExitTimer: ReturnType<typeof setTimeout> | null = null
/** Upper bound for waiting on aborted streams to be persisted (5 s). */
const STREAM_ABORT_WAIT_MS = 5_000
/** Upper bound for the optional quit animation settle step; it must never delay the quit for long. */
const QUIT_ANIMATION_TIMEOUT_MS = 1_000

/**
 * Optional visual goodbye played while the quit teardown runs (currently the desktop pet).
 *
 * `start` fires as soon as quitting begins, so the animation overlaps the real cleanup; `settle`
 * is awaited only after the bounded teardown and must resolve within a few hundred milliseconds.
 * Neither callback is allowed to reject or keep the process from exiting.
 */
export interface QuitAnimation {
  start: () => void
  settle: () => Promise<void>
}

let quitAnimation: QuitAnimation | null = null
let skipQuitAnimation = false

/** Register the single quit animation shown by the app (called once during startup). */
export function registerQuitAnimation(animation: QuitAnimation | null): void {
  quitAnimation = animation
}

/** Whether the app is quitting (used by the tray's "close window → hide" interceptor: let real quits through) */
export function isQuittingNow(): boolean {
  return isQuitting
}

/**
 * Marks the app as quitting (lets the close interceptor through early, e.g. on system shutdown).
 *
 * `skipQuitAnimation` is for exits that must not wait for any cosmetic work: OS shutdown/logoff
 * and other host-initiated exits.
 */
export function markQuitting(options: { skipQuitAnimation?: boolean } = {}): void {
  isQuitting = true
  if (options.skipQuitAnimation) skipQuitAnimation = true
}

/** Exit immediately (the quit path is already stuck or its bound expired). */
function forceExit(reason: string): void {
  logger.warn(reason)
  try {
    app.exit(0)
  } catch {
    process.exit(0)
  }
}

/**
 * Arms the hard-exit watchdog once per quit.
 *
 * The teardown itself is bounded (`runQuitTeardown`), but a hang can also happen after it — for
 * example a renderer that never acknowledges `close` during `app.quit()` — so a second, slightly
 * later bound guarantees the process actually exits.
 */
function armHardExitWatchdog(): void {
  if (hardExitTimer) return
  hardExitTimer = setTimeout(() => {
    forceExit(
      `[Lifecycle] Quit did not finish within the ${QUIT_HARD_EXIT_TIMEOUT_MS} ms hard-exit watchdog; forcing exit`
    )
  }, QUIT_HARD_EXIT_TIMEOUT_MS)
  // The watchdog is a safety net, not a reason to keep the process alive by itself.
  hardExitTimer.unref?.()
}

/** Aborts running AI turns and waits (bounded) for their stream persistence. */
async function abortAndDrainStreams(): Promise<void> {
  if (activeHarnessStreams.size === 0) return
  try {
    for (const controller of streamAbortControllers.values()) {
      controller.abort()
    }
    await Promise.race([
      Promise.allSettled([...activeHarnessStreams]),
      new Promise((resolve) => setTimeout(resolve, STREAM_ABORT_WAIT_MS))
    ])
  } catch (error) {
    logger.error('Error during stream abort:', error)
  }
}

/**
 * Writes the final snapshot and closes the database with a hard bound.
 *
 * The encrypted store writes atomically (temp file -> fsync -> rename): if the bound expires, the
 * previous complete snapshot stays authoritative and the process may exit. The in-memory snapshot
 * key is wiped either way.
 */
async function flushAndCloseDatabase(): Promise<void> {
  const database = getDatabaseRef()
  try {
    if (!database) return
    const flushed = await database.flushSnapshot({ timeoutMs: QUIT_FINAL_SNAPSHOT_TIMEOUT_MS })
    if (!flushed) {
      logger.warn(
        `[Lifecycle] Final database snapshot did not finish within ${QUIT_FINAL_SNAPSHOT_TIMEOUT_MS} ms; the previous snapshot stays authoritative`
      )
    }
    const closed = await raceWithTimeout(database.close(), QUIT_FINAL_SNAPSHOT_TIMEOUT_MS)
    if (closed.status === 'timeout') {
      logger.warn(
        `[Lifecycle] Database close did not finish within ${QUIT_FINAL_SNAPSHOT_TIMEOUT_MS} ms; exiting with the last complete snapshot`
      )
    }
  } catch (error) {
    logger.warn('[Lifecycle] Failed to close the database during quit:', error)
  } finally {
    // The final snapshot has been attempted (or the process is about to exit): the in-memory
    // snapshot key is no longer needed and is wiped before the process exits.
    clearDatabaseEncryptionKey()
  }
}

/**
 * Pre-quit teardown: abort streams, stop background loops, seal/flush the profile, close the
 * database and release system/plugin resources.
 *
 * Every step is guarded individually so one failure cannot skip the later steps; the whole sequence
 * is bounded by `runQuitTeardown` in the `before-quit` handler.
 */
async function performQuitTeardown(): Promise<void> {
  // Quit performs its own final seal below; forget any deferred lock seal so the two transitions
  // cannot race each other.
  cancelDeferredSealForQuit()
  await abortAndDrainStreams()
  try {
    // Stop the background backup maintenance loop before the profile is sealed: its cycle
    // reads and writes the backup store through the vault key and must not run during exit.
    await backupSeam.stopMaintenance()
  } catch (error) {
    logger.warn('[Lifecycle] Failed to stop backup maintenance before quit:', error)
  }
  try {
    // Seal the local profile while the vault master key is still in memory (the vault stays
    // unlocked for the lifetime of the process). With encrypted-at-rest storage this is a
    // no-op: the database directory is already ciphertext and the final snapshot is taken by
    // `database.close()` below. For the legacy plaintext layout it quiesces the database and
    // packs it into the container; a failed seal keeps the plaintext on disk and the next
    // startup opens it normally (the sealed marker is only written after a verified seal).
    // Note: `app.exit()` bypasses `before-quit`, so a forced exit cannot seal.
    const sealed = await sealProfileForQuit()
    if (!sealed.ok) {
      logger.warn(
        '[Lifecycle] Profile seal before quit failed; the next startup will use the plaintext profile:',
        sealed.reason
      )
    }
  } catch (error) {
    logger.warn('[Lifecycle] Unexpected error while sealing the profile before quit:', error)
  }
  // Persist debounced harness state (task list) BEFORE the database closes: the old order closed
  // the database first and fired the task-list flush afterwards without awaiting it, so the last
  // write always failed silently.
  await flushHarnessStateBeforeQuit()
  await flushAndCloseDatabase()
  try {
    // Release plugin resources before quit (the `app.before-quit` contribution point, e.g.
    // harness shutting down the Mnemon singleton): await + catch each one — a single plugin
    // failing cleanup must not block process exit. Contributions are removed when a plugin is
    // disabled, so disabled plugins are never called (core knows no plugin modules).
    await runBeforeQuitHooks()
  } catch (err) {
    logger.warn('[Lifecycle] Failed to run before-quit hooks:', err)
  }
}

/** Pre-quit cleanup: system features (AI assistant / notes) + hooks contributed by third-party plugins (`app.before-quit`) */
async function runBeforeQuitHooks(): Promise<void> {
  try {
    await closeHarnessResources()
  } catch (err) {
    logger.warn('[Lifecycle] Failed to release AI assistant resources:', err)
  }
  for (const hook of listContributions<AppHook>(APP_BEFORE_QUIT)) {
    try {
      await hook.run()
    } catch (err) {
      logger.warn(`[Lifecycle] Before-quit hook failed (${hook.label}):`, err)
    }
  }
  // Detach channels and subscriptions only after the database is flushed/closed, so no handler runs mid-quit
  try {
    stopNotes()
    stopHarness()
  } catch (err) {
    logger.warn('[Lifecycle] Failed to tear down system features:', err)
  }
}

/** Registers app lifecycle hooks: save streaming data before quit / close the database and plugin resources / quit when all windows close */
export function registerLifecycleHooks(): void {
  app.on('before-quit', (event) => {
    // Allow the final quit once cleanup is done
    if (cleanupDone) return
    // Cleanup in progress: block re-entrant quit (fix: it used to pass straight through, cutting
    // off streams still being saved and exiting before database/memory cleanup finished)
    if (isQuitting) {
      event.preventDefault()
      return
    }
    isQuitting = true
    // Intercept this quit uniformly and really quit after cleanup (fix: it used to return early when
    // no stream was active, so database.close()/closeAllMnemon() never ran)
    event.preventDefault()
    armHardExitWatchdog()

    // Start the goodbye in parallel with the teardown: it must never sit in front of the real work.
    if (!skipQuitAnimation && quitAnimation) {
      try {
        quitAnimation.start()
      } catch (error) {
        logger.warn('[Lifecycle] Quit animation failed to start:', error)
      }
    }

    void (async () => {
      // The whole teardown is bounded: a slow final snapshot, a plugin hook that never resolves or a
      // stream that ignores its abort must never keep the user's quit hanging forever.
      const outcome = await runQuitTeardown(performQuitTeardown, {
        logger: {
          warn: (message, error) => logger.warn(message, error)
        }
      })
      if (outcome === 'timeout') {
        forceExit('[Lifecycle] Quit teardown exceeded its bound; forcing exit')
        return
      }
      // Only the remaining part of the animation is awaited, and even that has its own bound. On a
      // normal quit the teardown already takes longer than the animation, so this costs nothing.
      if (!skipQuitAnimation && quitAnimation) {
        try {
          const settled = await raceWithTimeout(quitAnimation.settle(), QUIT_ANIMATION_TIMEOUT_MS)
          if (settled.status === 'timeout') {
            logger.warn(
              `[Lifecycle] Quit animation did not settle within ${QUIT_ANIMATION_TIMEOUT_MS} ms; quitting anyway`
            )
          }
        } catch (error) {
          logger.warn('[Lifecycle] Quit animation failed while settling:', error)
        }
      }
      cleanupDone = true
      app.quit()
    })()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
}
