import { ANONYMOUS_PROFILE, deriveProfileKey, type SessionIdentity } from '../profiles/manager.ts'

/**
 * Ordering of the account data-space transition relative to the renderer-visible session state.
 *
 * Publishing the new login state too early is a real race: `switchAccountProfile()` stops the
 * system modules (AI assistant / library), which unregisters the `harness:*` IPC handlers, while
 * the still-mounted renderer reacts to the "logged in" push, mounts `/harness` and invokes those
 * channels -> `No handler registered for 'harness:...'`.
 *
 * Rule encoded here: the account data-space switch (`switchAccountProfile`: stop system modules ->
 * swap the profile -> start system modules) must finish **before** the state broadcast. If the
 * switch fails without the app-restart fallback, the freshly written session is discarded and the
 * failure is published instead, so the UI can never look half logged in.
 *
 * This module is electron-free on purpose: the ordering is unit-tested with a fake module registry
 * and a fake session broadcaster (`tests/lattice-account-transition.test.mts`).
 */

/** Subset of `profiles/live.ts`'s `ProfileSwitchResult` the ordering depends on */
export interface AccountSwitchOutcome {
  ok: boolean
  /** In-place switching was not possible / failed; the app is about to restart instead */
  restarted?: boolean
  error?: string
}

export interface AccountTransitionDeps {
  /** Data space currently in use (`null` = account profile initialization failed) */
  activeProfileKey(): string | null
  /** In-place switching is possible right now (initialization finished, database connected) */
  profileReady(): boolean
  /**
   * Switch the account data space in place. Must resolve only after the system modules
   * (harness / notes) have been restarted, i.e. after `startSystemModules()`.
   */
  switchProfile(reason: string, targetKey: string): Promise<AccountSwitchOutcome>
  /**
   * Broadcast the current login state to the renderer. Must only be called while the system
   * modules are running: a mounted page may invoke IPC as soon as it sees this event.
   */
  publishState(): void
  /** Drop the just-written local session after a failed switch (no half logged-in UI) */
  discardSession(): void
  /** Set (or clear) the last error carried by the next state broadcast */
  setLastError(message: string | null): void
}

export type AccountTransitionResult =
  /** Transition done (or no switch needed); the new state was published after the modules were up */
  | { status: 'ready'; switched: boolean }
  /** In-place switching unavailable/failed; the app restarts instead and nothing was published */
  | { status: 'restarting'; switched: false }
  /** The switch failed and no restart is coming: the error was published, the UI stays where it was */
  | { status: 'failed'; error: string }

/**
 * Login: the session file has already been written by `client.loginLattice()` when this runs.
 *
 * Order: publish nothing -> switch the data space (if the session identity points at another
 * space) -> publish the logged-in state. On a switch failure with no restart fallback the session
 * is discarded first, so the published state is "logged out + error" rather than a UI that enters
 * an account whose data space was never mounted.
 */
export async function completeLoginTransition(
  deps: AccountTransitionDeps,
  identity: SessionIdentity
): Promise<AccountTransitionResult> {
  deps.setLastError(null)
  const targetKey = deriveProfileKey(identity)
  // Same space, or initialization not finished (the in-place switch is not available then: keep the
  // existing behavior of not switching and not restarting): nothing to wait for.
  if (!deps.profileReady() || deps.activeProfileKey() === targetKey) {
    deps.publishState()
    return { status: 'ready', switched: false }
  }

  const username = identity.username ?? identity.userId ?? 'unknown'
  const switched = await deps.switchProfile(`login ${username}`, targetKey)
  if (switched.restarted) return { status: 'restarting', switched: false }
  if (!switched.ok) {
    const error = switched.error ?? 'Failed to switch the account data space'
    // The session is on disk but the data space still belongs to the previous account: dropping
    // the session keeps the UI truthful (login failed) instead of half-logged-in.
    deps.discardSession()
    deps.setLastError(error)
    deps.publishState()
    return { status: 'failed', error }
  }
  // Only now may the renderer learn that the session is active: the switch resolved after
  // `startSystemModules()`, so every `harness:*` channel is registered again.
  deps.publishState()
  return { status: 'ready', switched: true }
}

/**
 * Logout: the local session is already cleared when this runs.
 *
 * Same ordering rule: switch back to the anonymous data space first (stop modules -> swap ->
 * start modules), and only then publish the logged-out state. On a failed switch the error is
 * published together with the logged-out state so the user is told the logout did not finish.
 */
export async function completeLogoutTransition(
  deps: AccountTransitionDeps
): Promise<AccountTransitionResult> {
  deps.setLastError(null)
  const active = deps.activeProfileKey()
  if (!deps.profileReady() || active === null || active === ANONYMOUS_PROFILE) {
    deps.publishState()
    return { status: 'ready', switched: false }
  }

  const switched = await deps.switchProfile('logout -> anonymous', ANONYMOUS_PROFILE)
  if (switched.restarted) return { status: 'restarting', switched: false }
  if (!switched.ok) {
    const error =
      switched.error ??
      'Logout failed: the account data space switch did not complete; please retry'
    deps.setLastError(error)
    deps.publishState()
    return { status: 'failed', error }
  }
  deps.publishState()
  return { status: 'ready', switched: true }
}
