import { app } from 'electron'
import logger from 'electron-log'
import {
  applyProfile,
  deriveProfileKey,
  readSessionIdentity,
  type ApplyProfileResult
} from './manager'
import {
  clearAccountScopedContentSelections,
  getActiveProfileKey,
  isAccountProfileReady,
  logApplyResult,
  requestProfileRestart,
  setActiveProfileKey,
  setProfileSwitchInProgress
} from './runtime'
import { createDatabase } from '../database/loading'
import { getDatabaseRef, isDatabaseReady, setDatabaseInstance } from '../database/instance'
import { runMigrations } from '../database/orm'
import { applyWorkspaceSettings } from '../database/workspace-settings'
import { backupSeam } from '@backup'
import { activity } from '../activity/index.ts'
import { activeHarnessStreams, streamAbortControllers } from '../context'
import { reloadAllExternalMains, unloadAllExternalMains } from '../plugins/host'
import { waitForPluginOperations } from '../plugins/operation-lock'
import { closeAllMcp } from '../runtime/harness/mcp'
import { reconcilePermissionsAfterAccountSwitch } from '../runtime/harness/permission-store'
import { scheduleRunner } from '../runtime/harness/schedule-runner'
import { closeAllMnemon } from '../services/harness/mnemon-singleton'
import { startSystemModules, stopSystemModules } from '../system'
import { resetHarnessAccountState } from '../system/harness'
import * as sync from '../lattice/installs'
import { resumeLatticeAfterProfileSwitch } from '../lattice/index'
import { getMainWindow, isInitComplete } from '../windows/window-manager'

/**
 * **In-place switching of the account data space at runtime** (no more `app.relaunch()`).
 *
 * Background: `manager.ts`'s model is "the account data currently in use sits at the userData
 * root, other accounts sleep in `profiles/<key>/`, and switching accounts = swapping the two
 * directory sets". The first version only swapped early during startup, so logging in / out /
 * changing the base URL restarted the whole app (user feedback 2026-11-24: restarting on every
 * logout is too disruptive).
 *
 * The same swap now happens at runtime, deliberately ordered to match "one cold start":
 *
 *   (1) Quiesce - abort chat streams, pause cloud sync, stop system features (AI assistant / docs
 *       library), unload third-party plugin main modules, close PGlite;
 *   (2) Swap - `applyProfile()` (exactly the same logic as at startup, with journal protection);
 *   (3) Reconnect - DB connection for the new space + migrations + workspace settings alignment;
 *   (4) Restore - clear account-level in-memory caches -> reinstall system features -> reinstall
 *       plugins -> resume sync and pull;
 *   (5) Refresh - main window `webContents.reload()` (the renderer remounts, and the startup page
 *       covers this switch).
 *
 * Failure semantics: **any failing step falls back to `app.relaunch()`** (the old behavior). The
 * swap itself has journal + marker protection, so after a restart `initAccountProfile()` resumes or
 * rolls it back, and data is neither lost nor mixed. This fast path is taken only when "all
 * preconditions for in-place switching hold", so call sites early in startup (initialization not
 * finished, database not ready) still restart, keeping the logic from forking into two copies.
 */

let switching = false

/** Whether an in-place switch is running (used by the sync guard / sync layer) */
export function isProfileSwitchRunning(): boolean {
  return switching
}

export interface ProfileSwitchOptions {
  /** Log- and user-readable reason (e.g. `logout -> anonymous`) */
  reason: string
  /**
   * Target data space key. When omitted it is derived from the **on-disk session** (same rule as at
   * startup). Login scenarios pass the new account's key directly, avoiding the window where "the
   * session is already written to disk but the derivation rule is inconsistent".
   */
  targetKey?: string
}

export interface ProfileSwitchResult {
  ok: boolean
  key: string
  from: string | null
  reason: string
  /** Could not switch in place; the app was restarted instead (the caller does not need to refresh the UI) */
  restarted?: boolean
  error?: string
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Budget for draining an in-flight scheduled run before the data-space swap. Same order of
 * magnitude as the sync / plugin budgets below: a turn that cannot finish in this window cancels
 * the switch (a restart is safer than letting the turn write across the swap).
 */
const SWITCH_SCHEDULE_DRAIN_MS = 15_000

/** Bounded wait: steps like database close / sync shutdown that "may be held up by running tasks" must not block an account switch indefinitely */
async function withTimeout(task: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | null = null
  try {
    await Promise.race([
      task,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms)
      })
    ])
    return true
  } catch (err) {
    logger.warn('[Profiles] A switch step failed while waiting for it to finish:', err)
    return true
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Whether an in-place switch is possible: initialization is complete (the startup page has moved
 * to the main UI) and the database is actually connected.
 *
 * Do not force it when not satisfied - early in startup (`initLattice()` runs inside
 * `initPluginHost()`) the database may not be built yet, and swapping directories then would
 * interrupt the startup flow mid-way; restarting is the safest.
 */
function canSwitchInPlace(): boolean {
  if (!isAccountProfileReady()) return false
  if (!isInitComplete()) return false
  // `isDatabaseReady()` means "installed **and open**": an instance whose store is already closing
  // (the final encrypted snapshot flush) or detached is not "actually connected" even though the
  // reference is still installed, so the switch falls back to the restart path (HARNESS-R-04).
  return isDatabaseReady()
}

/** (1) Quiesce: make everything that may read/write account data stop (order = dependency unload order) */
async function quiesceForSwitch(): Promise<void> {
  // Stop the backup maintenance loop first: its cycle reads the vault-encrypted backup store and
  // must not keep running while the account data space is swapped. It is re-armed after a
  // successful switch (see restoreRuntimeAfterSwitch).
  await backupSeam.stopMaintenance()
  // Activity belongs to the outgoing account data space: drop it before the swap so the dock cannot
  // keep showing work from a profile that is being closed.
  activity.clear()
  // Running chat streams write to the database: abort them first and wait for the writes to land
  // (5s max, same rule as the exit flow)
  if (activeHarnessStreams.size > 0) {
    logger.info(
      `[Profiles] Aborting ${activeHarnessStreams.size} active assistant stream(s) before switch`
    )
    for (const controller of streamAbortControllers.values()) {
      controller.abort()
    }
    await withTimeout(Promise.allSettled([...activeHarnessStreams]), 5000)
  }

  // Sync layer: pause the debounced push and wait for the running sync to finish (it writes
  // plugin-state / lattice-sync.json before the swap is complete). If it still has not finished
  // after the timeout, **abandon this swap**: a running sync holds the old account's cache while
  // the paths already point at the new space, and continuing would write the previous account's
  // data into the new account (account cross-talk).
  const syncSettled = await sync.pauseLatticeSync(15_000)
  if (!syncSettled) {
    throw new Error(
      'Cloud sync is still running (slow network); this account switch was canceled — retry after the sync finishes'
    )
  }

  /**
   * An in-progress plugin install/uninstall writes `userData/plugins`, `plugin-state` and
   * `lattice-sync.json`, and also reloads plugin main modules at the end (by then the database may
   * already be closed). Wait for them to finish; on timeout give up this switch (better to have the
   * user retry than to leave the directory swap half-done). New operations are rejected by
   * `isProfileSwitchInProgress()` after the switch starts and cannot keep appearing.
   */
  const pluginsSettled = await waitForPluginOperations(15_000)
  if (!pluginsSettled) {
    throw new Error(
      'Plugin install/uninstall is still running; this account switch was canceled — retry shortly'
    )
  }

  // System features (AI assistant / docs library): unregister IPC, stop workspace listeners and the workshop, close MCP clients
  try {
    stopSystemModules()
  } catch (err) {
    logger.warn('[Profiles] Failed to stop system modules before switch:', err)
  }

  /**
   * Drain the scheduler. Stopping the system modules disposes the periodic timer and revokes the
   * scheduled-turn drive, but a tick that is already inside its scheduled turn keeps running: unlike
   * a chat stream it is not registered in `activeHarnessStreams`, so the abort/wait above does not
   * cover it (COMBO-03). Let it finish before the database is closed; on timeout cancel the switch
   * (the caller restarts instead), because a turn still writing across the swap would park in
   * `getDatabaseInstanceWhenAvailable()` and resume against the **new** account's database.
   */
  const scheduleIdle = await scheduleRunner.waitIdle(SWITCH_SCHEDULE_DRAIN_MS)
  if (!scheduleIdle) {
    throw new Error(
      'A scheduled task is still running; this account switch was canceled — retry shortly'
    )
  }

  // Third-party plugin main modules: they may have opened plugin-state / database handles at load time
  try {
    unloadAllExternalMains()
  } catch (err) {
    logger.warn('[Profiles] Failed to unload plugin main modules before switch:', err)
  }

  // Memory components are separate PGlite instances (their storage roots are in machine-level
  // directories, not in the swap list), but their caches are organized per account: after switching
  // they must be reloaded from the new database
  await Promise.allSettled([closeAllMnemon(), closeAllMcp()])

  // Close the database last: only after all holders have stopped can the directory be renamed (Windows handles)
  const database = getDatabaseRef()
  if (database) {
    const closed = await withTimeout(database.close(), 5000)
    if (!closed) logger.warn('[Profiles] Database close timed out; trying to swap anyway')
    setDatabaseInstance(null)
  }
}

/** (3) Reconnect: open the root directory (now the target account's data) as the database again */
async function reconnectDatabase(): Promise<void> {
  const database = await createDatabase()
  try {
    await runMigrations(database.getDatabase())
    // The active workspace lives in machine-level settings while workspace rows live in the
    // account database: after switching accounts it must be realigned, otherwise it points to a
    // nonexistent row
    await applyWorkspaceSettings(database.getDatabase())
    // Encrypted storage only becomes durable via a snapshot; the previous account's close() wrote
    // one, and the new account's migrated schema must be durable before work resumes.
    await database.flushSnapshot()
  } catch (err) {
    await database.close().catch((closeErr) => {
      logger.warn('[Profiles] Failed to close half-opened database after switch:', closeErr)
    })
    throw err
  }
  setDatabaseInstance(database)
}

/** (4) Restore: reinstall system features and plugins so the sync layer restarts from "new space + new session" */
function restoreRuntimeAfterSwitch(): void {
  // First clear the in-memory caches indexed by account data (topicId is an auto-increment id in
  // each account's database; not clearing it causes cross-talk)
  resetHarnessAccountState()
  // "The last viewed conversation" recorded in machine-level settings is also an account database
  // id: it does not participate in restoring the new space
  clearAccountScopedContentSelections()
  /**
   * The install-sync cache must be swapped to the new space **before the plugin reload**: a plugin's
   * `install()` may immediately call `ctx.requestSync()`, which records its data into the freshly
   * reconnected database; the install-record cache (last result / orphaned markers / source
   * locations) is read after every plugin lifecycle broadcast, so leaving the previous account's
   * in-memory copy would write it into the new space's `lattice-sync.json`.
   */
  sync.reloadLatticeSyncCache()
  // Same order as startup: system features (AI assistant's tool table) -> third-party plugins.
  // The renderer state broadcast must come after this line: while the modules are stopped their
  // `harness:*` IPC handlers are unregistered, and a renderer that sees "session active" too early
  // mounts pages that invoke exactly those channels (see `lattice/account-transition.ts`).
  startSystemModules()
  reloadAllExternalMains()

  sync.resumeLatticeSync()
  // Broadcast the new login state and pull once in the background (returns immediately when logged out)
  void resumeLatticeAfterProfileSwitch()
  // Re-arm the backup maintenance loop that was stopped while the switch quiesced the profile. The
  // backup store is machine-level, so the same store stays valid for the new data space.
  void backupSeam.restartMaintenance()
}

/** (5) Refresh the renderer: leave a frame for the IPC response, then reload the whole page (the startup page covers this) */
function scheduleRendererReload(reason: string): void {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  setTimeout(() => {
    if (win.isDestroyed()) return
    logger.info(
      `[Profiles] Account data space switched, refreshing the renderer (no app restart): ${reason}`
    )
    win.webContents.reload()
  }, 60)
}

/**
 * Switch the account data space in place (login / logout / base URL change all go here).
 *
 * The caller can simply `await` it: on success it returns `{ok:true}` (the main window then
 * refreshes automatically); when a restart is needed (initialization incomplete / switch failed) it
 * returns `{restarted:true}` and the app restarts within a few hundred milliseconds.
 */
export async function switchAccountProfile(
  options: ProfileSwitchOptions
): Promise<ProfileSwitchResult> {
  const { reason } = options
  const userDataDir = app.getPath('userData')
  const identity = readSessionIdentity(userDataDir)
  const desired = options.targetKey ?? deriveProfileKey(identity)
  const current = getActiveProfileKey()

  if (switching) {
    return {
      ok: false,
      key: desired,
      from: current,
      reason,
      error: 'The account data space is switching; please wait'
    }
  }
  if (current === desired) {
    return { ok: true, key: desired, from: current, reason }
  }
  if (!canSwitchInPlace()) {
    logger.info(
      `[Profiles] Initialization not finished, restarting to switch the account data space: ${reason}`
    )
    requestProfileRestart(reason)
    return { ok: false, key: desired, from: current, reason, restarted: true }
  }

  switching = true
  setProfileSwitchInProgress(true)
  logger.info(
    `[Profiles] Switching the account data space in place: ${current ?? 'null'} -> ${desired} (${reason}), no app restart`
  )
  try {
    await quiesceForSwitch()

    // (2) Swap: the same logic as at startup (marker / journal protection both live in manager)
    const result: ApplyProfileResult = applyProfile(userDataDir, desired, identity)
    logApplyResult(result, desired)
    setActiveProfileKey(desired)

    /**
     * Per-topic permission modes live in machine-level settings but are keyed by the **previous**
     * account's numeric topic ids (a per-account database serial). Reconcile them immediately after
     * the swap — before anything reads or writes the new space — so the new account's conversation
     * cannot silently inherit the old mode (including `danger-full-access` without the mode-switch
     * risk confirmation, COMBO-04). Doing it here (not in the restore step) also covers a failed
     * reconnect/relaunch, where restore never runs.
     */
    const clearedPermissionModes = reconcilePermissionsAfterAccountSwitch()
    if (clearedPermissionModes > 0) {
      logger.info(
        `[Profiles] Cleared ${clearedPermissionModes} per-topic permission mode override(s) from the previous account`
      )
    }

    await reconnectDatabase()
    restoreRuntimeAfterSwitch()
    scheduleRendererReload(reason)

    logger.info(
      `[Profiles] In-place account data space switch completed: ${current ?? 'null'} -> ${desired} (${reason})`
    )
    return { ok: true, key: desired, from: result.from ?? current, reason }
  } catch (err) {
    logger.error(
      '[Profiles] In-place switch failed, falling back to an app restart (no data was deleted; on startup the journal resumes/rolls back the switch):',
      err
    )
    requestProfileRestart(`switch failed: ${reason}`)
    return {
      ok: false,
      key: desired,
      from: current,
      reason,
      restarted: true,
      error: errorText(err)
    }
  } finally {
    switching = false
    setProfileSwitchInProgress(false)
  }
}
