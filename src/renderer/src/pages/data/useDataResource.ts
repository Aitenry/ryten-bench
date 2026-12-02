/**
 * Generic read-side hook for one `window.api.dataPlatform` channel.
 *
 * Every data-platform call resolves to the `DataPlatformResult` union, so pages need the same
 * fetch / retry / loading plumbing four times. The loader must be stable (`useCallback` in the
 * caller) because it is an effect dependency; a changed loader (for example when the vault state
 * flips to `unlocked`) re-runs the fetch automatically.
 */
import { useCallback, useEffect, useState } from 'react'
import type {
  DataPlatformFailure,
  DataPlatformResult
} from '@shared/data-platform/api'

export interface DataResourceState<T> {
  /** Last successful payload; kept while a retry is in flight so the page does not flicker. */
  readonly data: T | null
  /** Typed failure of the latest attempt, or `null` when the latest attempt succeeded. */
  readonly failure: DataPlatformFailure | null
  readonly loading: boolean
  reload: () => void
}

/**
 * Map a thrown error (a missing IPC channel, a renderer bug) to the same failure shape the main
 * process uses, so every caller renders it through one alert component.
 */
function toFailure(error: unknown): DataPlatformFailure {
  return {
    ok: false,
    code: 'internal',
    message: error instanceof Error ? error.message : String(error)
  }
}

export function useDataResource<T>(
  load: () => Promise<DataPlatformResult<T>>
): DataResourceState<T> {
  const [data, setData] = useState<T | null>(null)
  const [failure, setFailure] = useState<DataPlatformFailure | null>(null)
  const [loading, setLoading] = useState(true)
  const [reloadToken, setReloadToken] = useState(0)

  const reload = useCallback((): void => {
    setReloadToken((token) => token + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void load()
      .then((result) => {
        if (cancelled) return
        if (result.ok) {
          setData(result.data)
          setFailure(null)
        } else {
          setFailure(result)
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) setFailure(toFailure(error))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return (): void => {
      cancelled = true
    }
  }, [load, reloadToken])

  return { data, failure, loading, reload }
}
