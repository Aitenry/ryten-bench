/**
 * Renderer side of the activity feed: one initial snapshot + the pushed updates.
 *
 * `revision` only grows, so a late `getSnapshot` response can never overwrite a newer push.
 */
import { useCallback, useEffect, useState } from 'react'
import type { ActivitySnapshot } from '@shared/activity'

const EMPTY_SNAPSHOT: ActivitySnapshot = Object.freeze({ revision: 0, items: [] })

export interface ActivityFeed {
  readonly snapshot: ActivitySnapshot
  readonly acknowledgeFailures: () => void
}

export function useActivityFeed(): ActivityFeed {
  const [snapshot, setSnapshot] = useState<ActivitySnapshot>(EMPTY_SNAPSHOT)

  useEffect(() => {
    let cancelled = false
    const apply = (next: ActivitySnapshot): void => {
      if (cancelled) return
      setSnapshot((current) => (next.revision >= current.revision ? next : current))
    }
    // Subscribe first: a change pushed while the initial snapshot is in flight must win.
    const unsubscribe = window.api.activity.onChanged(apply)
    void window.api.activity
      .getSnapshot()
      .then(apply)
      .catch(() => {
        // The bridge is unavailable during early startup; the first push arrives later.
      })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const acknowledgeFailures = useCallback((): void => {
    void window.api.activity.acknowledgeFailures().catch(() => undefined)
  }, [])

  return { snapshot, acknowledgeFailures }
}
