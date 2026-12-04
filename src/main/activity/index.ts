/**
 * Process-wide activity feed singleton.
 *
 * Producers import `activity` from here (or `withActivity` when the scope maps to one async call);
 * the IPC bridge subscribes once and forwards snapshots to the main window.
 */
import { ActivityCenter, type ActivityStart } from './center.ts'

export const activity = new ActivityCenter()

/**
 * Runs `run` as one activity item: `done` on resolve, `fail` on reject. The error is re-thrown so
 * the caller keeps its own failure handling.
 */
export async function withActivity<T>(spec: ActivityStart, run: () => Promise<T>): Promise<T> {
  const handle = activity.begin(spec)
  try {
    const result = await run()
    handle.done()
    return result
  } catch (error) {
    handle.fail()
    throw error
  }
}

export type { ActivityHandle, ActivityPatch, ActivityStart } from './center.ts'
