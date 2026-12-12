/**
 * Goal state channels for the harness IPC domain (P2 seam).
 *
 * Extracted from `registerHarnessIpc`: the goal bar and the goal modal only need to read the goal
 * store, ask for the few manual writes the UI offers (create / update / clear) and listen for live
 * state broadcasts. These registrations depend on nothing but the store singleton and the
 * registrar's `handle` helper, so they form a cohesive block that can be reviewed on its own.
 *
 * The goal lifecycle handlers that actually drive turns (`harness-goal-start` /
 * `harness-goal-pause`) deliberately stay in the registrar: they need the turn pipeline (sender
 * resolution, queue draining, goal driver), which this module must not know about.
 *
 * The event channel is passed in by the caller instead of importing `HARNESS_EVENTS` from
 * `harness.ts`; that keeps the dependency one-way (registrar → this module) and avoids a cycle.
 * Channel names and payloads are unchanged by the extraction.
 */
import { BrowserWindow } from 'electron'
import logger from 'electron-log'
import { safeSend } from '../../safe-send'
import { goalStore } from '../../runtime/harness/goal'
import type { EffectScope } from '../register'

/**
 * Register one flat channel name through the registrar's `handle` helper.
 *
 * The registrar owns the mapping from a flat name to its `harness:`-prefixed `IpcHandlerMap` slot;
 * taking `handle` as a parameter keeps that prefix rule in a single place instead of duplicating
 * the `harness:` string in the extracted module.
 */
export type HarnessHandlerRegistrar = (
  channel: string,
  handler: (...args: never[]) => unknown
) => void

export interface GoalWiringOptions {
  /** Registrar helper that namespaces a flat channel name with the `harness:` prefix. */
  handle: HarnessHandlerRegistrar
  /** Main → renderer channel for goal state changes (the goal bar refreshes live). */
  goalUpdated: string
}

/**
 * Register the goal read/write IPC handlers and subscribe the live goal broadcast inside the
 * caller's effect scope (the subscription is rolled back on scope teardown).
 *
 * Failures do not throw: they return `{ ok: false, error }` for the renderer to display in its own
 * language, matching the workshop-action convention. That behavior is unchanged by the extraction.
 */
export function wireHarnessGoalChannels(scope: EffectScope, options: GoalWiringOptions): void {
  const { handle, goalUpdated } = options

  // Goal queries (the renderer loads goal state)
  handle('harness-goal-get', async (topicId: number) => {
    return await goalStore.load(topicId)
  })

  /**
   * Goal writes (manual entry points: input box / goal modal).
   *
   * Create, edit, resume, complete and clear all go through the same GoalStore (shared state
   * machine, single-goal semantics and CAS with the goal tools); only the authority differs — UI
   * actions are themselves direct human requests and do not go through the tool layer.
   */
  handle(
    'harness-goal-create',
    async (payload: { topicId: number; objective: string; maxGoalRounds?: number }) => {
      try {
        const objective = payload.objective?.trim() ?? ''
        if (!objective) return { ok: false, error: 'goal-objective-required' }
        const goal = await goalStore.create(payload.topicId, objective, payload.maxGoalRounds)
        return { ok: true, goal }
      } catch (err) {
        logger.warn('[Goal] Failed to create goal from the UI:', err)
        return { ok: false, error: (err as Error).message }
      }
    }
  )

  handle(
    'harness-goal-update',
    async (payload: {
      topicId: number
      action: 'edit' | 'pause' | 'resume' | 'complete'
      objective?: string
      maxGoalRounds?: number
    }) => {
      try {
        const current = await goalStore.load(payload.topicId)
        if (!current) return { ok: false, error: 'goal-missing' }
        const goal = await goalStore.update(
          payload.topicId,
          current.id,
          current.revision,
          payload.action,
          { objective: payload.objective, maxGoalRounds: payload.maxGoalRounds }
        )
        return { ok: true, goal }
      } catch (err) {
        logger.warn('[Goal] Failed to update goal from the UI:', err)
        return { ok: false, error: (err as Error).message }
      }
    }
  )

  handle('harness-goal-clear', async (topicId: number) => {
    try {
      await goalStore.delete(topicId)
      // GoalStore.delete only clears the cache and DB row (topic deletion uses it too): the UI goal
      // bar is normally retracted by the broadcast below, so add a null goal here to keep the
      // banner from lingering above the input box after cleanup.
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) safeSend(win.webContents, goalUpdated, { topicId, goal: null })
      }
      return { ok: true }
    } catch (err) {
      logger.warn('[Goal] Failed to clear goal from the UI:', err)
      return { ok: false, error: (err as Error).message }
    }
  })

  // Goal changed → broadcast to all windows (GoalBar refreshes live)
  scope.effect(() => {
    goalStore.onChange = (topicId, goal) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) safeSend(win.webContents, goalUpdated, { topicId, goal })
      }
    }
    return () => {
      goalStore.onChange = undefined
    }
  })
}
