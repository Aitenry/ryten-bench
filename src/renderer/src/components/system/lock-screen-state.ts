import { useSyncExternalStore } from 'react'
import type { LockScreenSnapshot, LockUnlockResult } from '@renderer/types/settings'
import { DEFAULT_AUTO_LOCK_MINUTES } from '@shared/lock'

/**
 * Renderer-side snapshot of the lock screen (the main process is the single source of truth;
 * this is just a subscribable mirror of it).
 *
 * The lock screen is the vault gate: it holds only the toggle / auto-lock duration / whether the
 * screen is locked — no unlock secrets exist in the lock settings any more. The only unlock path is
 * `unlockScreenWithVault()`, called after the vault was unlocked with a vault factor; `locked`
 * changes are pushed by the main process via `lock-screen-changed`, and `getState()` restores them
 * after a refresh.
 *
 * The initial value is seeded synchronously from preload (`getInitialState()`), so the first paint
 * already knows whether the passphrase page is up; `ready` reports whether that first snapshot is
 * known at all.
 */

const INITIAL: LockScreenSnapshot = {
  enabled: false,
  autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES,
  locked: false
}

/**
 * Renderer-side lock screen state: the main-process snapshot plus whether the first one is known.
 *
 * `ready` exists because the launch flow must choose its first surface from this snapshot: with the
 * lock screen enabled the passphrase page is the first thing the user sees, and the startup loading
 * page mounts only after the unlock (see `Root.tsx`). The synchronous preload seed
 * (`window.api.lock.getInitialState()`) makes that choice correct on the very first frame; `ready`
 * stays false only on an abnormal startup where the seed could not be read, and the async fetch
 * fills the snapshot in on mount.
 */
export interface LockScreenUiState extends LockScreenSnapshot {
  ready: boolean
}

/**
 * Collapse an unknown value coming over IPC into a snapshot; return null on a bad shape
 * (prefer keeping the previous state over injecting undefined into the UI)
 */
function normalize(raw: unknown): LockScreenSnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<LockScreenSnapshot>
  return {
    enabled: value.enabled === true,
    autoLockMinutes:
      typeof value.autoLockMinutes === 'number' && value.autoLockMinutes >= 0
        ? value.autoLockMinutes
        : DEFAULT_AUTO_LOCK_MINUTES,
    locked: value.locked === true
  }
}

/** Synchronous seed captured in preload before any page script; null when it could not be read. */
function readInitialSnapshot(): LockScreenSnapshot | null {
  try {
    return normalize(window.api.lock.getInitialState())
  } catch {
    return null
  }
}

const seeded = readInitialSnapshot()
let state: LockScreenUiState = seeded ? { ...seeded, ready: true } : { ...INITIAL, ready: false }
const listeners = new Set<() => void>()

function same(a: LockScreenUiState, b: LockScreenUiState): boolean {
  return (
    a.enabled === b.enabled &&
    a.autoLockMinutes === b.autoLockMinutes &&
    a.locked === b.locked &&
    a.ready === b.ready
  )
}

function publish(next: LockScreenSnapshot): void {
  const ui: LockScreenUiState = { ...next, ready: true }
  if (same(state, ui)) return
  state = ui
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      console.error('[lock-screen] Error in snapshot subscription callback:', error)
    }
  }
}

export function getLockScreenState(): LockScreenUiState {
  return state
}

export function subscribeLockScreenState(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

/** Read the lock screen snapshot in a component (re-renders only when it changes) */
export function useLockScreenState(): LockScreenUiState {
  return useSyncExternalStore(subscribeLockScreenState, getLockScreenState)
}

function ipc(): NonNullable<Window['api']['lock']> {
  return window.api.lock
}

/**
 * Attach the main-process push channel and do an initial fetch.
 *
 * Reference counting: both AppContent and the settings page subscribe, but **only one IPC
 * listener** is installed; React StrictMode's mount -> unmount -> mount also leaves no duplicate
 * listener and loses no events (on remount getState fills in changes from the gap).
 */
let bridgeConsumers = 0
let detachBridge: (() => void) | null = null

function attachBridge(): () => void {
  let disposed = false
  const offChanged = ipc().onChanged((raw) => {
    if (disposed) return
    const next = normalize(raw)
    if (next) publish(next)
  })
  void ipc()
    .getState()
    .then((raw) => {
      if (disposed) return
      const next = normalize(raw)
      if (next) publish(next)
    })
    .catch((error) => {
      // Main process unavailable (should not happen): keep the initial snapshot, so the lock
      // screen entry point simply stays inactive
      console.error('[lock-screen] Failed to read lock screen state:', error)
    })
  detachBridge = () => {
    disposed = true
    try {
      offChanged()
    } catch (error) {
      console.error('[lock-screen] Failed to detach lock screen listener:', error)
    }
  }
  return detachBridge
}

/**
 * Subscribe to lock screen state (returns an unsubscribe function; the IPC listener is detached
 * only when the last subscriber leaves)
 */
export function installLockScreenBridge(): () => void {
  if (bridgeConsumers === 0 || !detachBridge) detachBridge = attachBridge()
  bridgeConsumers += 1

  let released = false
  return () => {
    if (released) return
    released = true
    bridgeConsumers = Math.max(0, bridgeConsumers - 1)
    if (bridgeConsumers === 0 && detachBridge) {
      detachBridge()
      detachBridge = null
    }
  }
}

/**
 * Lock manually (Esc or a UI entry); the main process decides whether it actually locks (no lock
 * when disabled, or when no vault exists to unlock the screen with)
 */
export async function requestLock(): Promise<void> {
  const next = normalize(await ipc().lock())
  if (next) publish(next)
}

/**
 * Releases the lock screen after a successful vault unlock with a vault factor (merged gate).
 *
 * The main process is the authority: it only clears the screen when the vault is unlocked now.
 * This helper mirrors the resulting snapshot so a dropped broadcast cannot leave the overlay stuck.
 */
export async function unlockScreenWithVault(): Promise<LockUnlockResult> {
  const result = await ipc().unlockWithVault()
  if (result.ok) {
    const next = normalize(
      await ipc()
        .getState()
        .catch(() => null)
    )
    if (next) publish(next)
  }
  return result
}

/** Settings page toggle / auto-lock timeout */
export async function configureLock(patch: {
  enabled?: boolean
  autoLockMinutes?: number
}): Promise<LockScreenSnapshot> {
  const next = await ipc().configure(patch)
  const normalized = normalize(next)
  if (normalized) publish(normalized)
  return normalized ?? getLockScreenState()
}
