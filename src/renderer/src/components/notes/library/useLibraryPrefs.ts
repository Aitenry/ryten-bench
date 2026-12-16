import { useCallback, useState } from 'react'
import {
  DEFAULT_LIBRARY_PREFS,
  LIBRARY_PREFS_STORAGE_KEY,
  type LibraryPrefs
} from './library-types'

function loadPrefs(): LibraryPrefs {
  try {
    const raw = window.localStorage.getItem(LIBRARY_PREFS_STORAGE_KEY)
    if (!raw) return DEFAULT_LIBRARY_PREFS
    const parsed = JSON.parse(raw) as Partial<LibraryPrefs>
    return {
      viewMode: parsed.viewMode === 'list' ? 'list' : 'grid',
      sortBy:
        parsed.sortBy === 'modified' ||
        parsed.sortBy === 'created' ||
        parsed.sortBy === 'title' ||
        parsed.sortBy === 'manual'
          ? parsed.sortBy
          : DEFAULT_LIBRARY_PREFS.sortBy,
      foldersFirst:
        typeof parsed.foldersFirst === 'boolean'
          ? parsed.foldersFirst
          : DEFAULT_LIBRARY_PREFS.foldersFirst
    }
  } catch {
    return DEFAULT_LIBRARY_PREFS
  }
}

/** Persisted grid/list + sort preferences for the library browser. */
export function useLibraryPrefs(): [LibraryPrefs, (patch: Partial<LibraryPrefs>) => void] {
  const [prefs, setPrefs] = useState<LibraryPrefs>(loadPrefs)
  const update = useCallback((patch: Partial<LibraryPrefs>): void => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch }
      try {
        window.localStorage.setItem(LIBRARY_PREFS_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // Storage may be unavailable (private mode / quota); the in-memory preference still works.
      }
      return next
    })
  }, [])
  return [prefs, update]
}
