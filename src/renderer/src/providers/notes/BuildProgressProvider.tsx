import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNotification } from '@renderer/hooks/useNotification'
import { useTranslation } from '@renderer/i18n'
import type { TFunction } from 'i18next'
import { notesApi } from '../../api/notes'
import BuildProgress from '../../components/notes/graph/BuildProgress'
import { BuildProgressContext } from './BuildProgressContext'
import {
  OPEN_LIBRARY_GRAPH_EVENT,
  graphScopeKey,
  type BuildProgressNotification,
  type BuildProgressState
} from './build-progress'
import type { GraphScope } from '../../../../shared/notes/types'
import type {
  GraphBuildComplete,
  GraphBuildError,
  GraphBuildProgress
} from '../../../../shared/notes/types'

const buildStateToNotification = (
  t: TFunction,
  id: string,
  state: BuildProgressState,
  onClick: () => void
): BuildProgressNotification => ({
  id,
  type: 'build_progress',
  title: state.title,
  description: state.completed
    ? t('shell.build.completedSummary', {
        count: state.entityCount,
        entityCount: state.entityCount,
        relationCount: state.relationCount
      })
    : t('shell.build.progressSummary', {
        phase: state.phaseLabel,
        percent: state.overallProgress,
        message: state.message
      }),
  timestamp: Date.now(),
  read: false,
  onClick,
  scope: state.scope,
  scopeKey: state.scopeKey,
  phaseLabel: state.phaseLabel,
  phaseProgress: state.phaseProgress,
  overallProgress: state.overallProgress,
  entityCount: state.entityCount,
  relationCount: state.relationCount,
  message: state.message,
  completed: state.completed,
  minimized: state.minimized
})

export const BuildProgressProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [buildMap, setBuildMap] = useState<Map<string, BuildProgressState>>(new Map())
  const refreshCallbacks = useRef<Map<string, Set<() => void>>>(new Map())
  const { addNotification, updateNotification, removeNotification } = useNotification()
  const { t } = useTranslation()

  const subscribeToRefresh = useCallback(
    (scope: GraphScope, callback: () => void): (() => void) => {
      const key = graphScopeKey(scope)
      const callbacks = refreshCallbacks.current.get(key) || new Set()
      callbacks.add(callback)
      refreshCallbacks.current.set(key, callbacks)
      return () => {
        const currentCallbacks = refreshCallbacks.current.get(key)
        if (currentCallbacks) currentCallbacks.delete(callback)
      }
    },
    []
  )

  const restoreBuild = useCallback((scopeKey: string): void => {
    setBuildMap((prev) => {
      const next = new Map(prev)
      const state = next.get(scopeKey)
      if (state) next.set(scopeKey, { ...state, minimized: false })
      return next
    })
  }, [])

  const navigateToGraph = useCallback(
    (scope: GraphScope): void => {
      const key = graphScopeKey(scope)
      window.dispatchEvent(
        new CustomEvent<{ scope: GraphScope }>(OPEN_LIBRARY_GRAPH_EVENT, { detail: { scope } })
      )
      removeNotification(`build-${key}`)
      setBuildMap((prev) => {
        const next = new Map(prev)
        next.delete(key)
        return next
      })
    },
    [removeNotification]
  )

  const startBuild = useCallback(
    (scope: GraphScope, title: string): void => {
      const key = graphScopeKey(scope)
      const state: BuildProgressState = {
        scope,
        scopeKey: key,
        title,
        phase: '',
        phaseLabel: t('shell.build.initializing'),
        phaseProgress: 0,
        overallProgress: 0,
        processedDocs: 0,
        totalDocs: 0,
        processedChunks: 0,
        totalChunks: 0,
        entityCount: 0,
        relationCount: 0,
        message: t('shell.build.initializingMessage'),
        minimized: false,
        completed: false
      }
      setBuildMap((prev) => {
        const next = new Map(prev)
        next.set(key, state)
        return next
      })
      const notifId = `build-${key}`
      addNotification(buildStateToNotification(t, notifId, state, () => restoreBuild(key)))
    },
    [addNotification, restoreBuild, t]
  )

  const handleMinimize = useCallback((scopeKey: string): void => {
    setBuildMap((prev) => {
      const next = new Map(prev)
      const state = next.get(scopeKey)
      if (state) next.set(scopeKey, { ...state, minimized: true })
      return next
    })
  }, [])

  const handleProgress = useCallback(
    (progress: GraphBuildProgress): void => {
      const key = graphScopeKey(progress.scope)
      setBuildMap((prev) => {
        const next = new Map(prev)
        const existing = next.get(key)
        const updated: BuildProgressState = {
          scope: progress.scope,
          scopeKey: key,
          title: existing?.title || t('shell.build.unknownScope'),
          phase: progress.phase,
          phaseLabel: progress.phaseLabel,
          phaseProgress: progress.phaseProgress,
          overallProgress: progress.overallProgress,
          processedDocs: progress.processedDocs,
          totalDocs: progress.totalDocs,
          processedChunks: progress.processedChunks,
          totalChunks: progress.totalChunks,
          entityCount: progress.entityCount,
          relationCount: progress.relationCount,
          message: progress.message,
          minimized: existing?.minimized ?? false,
          completed: existing?.completed ?? false
        }
        next.set(key, updated)
        return next
      })
      if (progress.needsRefresh) {
        refreshCallbacks.current.get(key)?.forEach((callback) => callback())
      }
    },
    [t]
  )

  const handleComplete = useCallback((result: GraphBuildComplete): void => {
    const key = graphScopeKey(result.scope)
    setBuildMap((prev) => {
      const next = new Map(prev)
      const state = next.get(key)
      if (state) {
        next.set(key, {
          ...state,
          completed: true,
          entityCount: result.entityCount,
          relationCount: result.relationCount,
          overallProgress: 100
        })
      }
      return next
    })
  }, [])

  const handleError = useCallback(
    (error: GraphBuildError): void => {
      if (!error.scope) return
      const key = graphScopeKey(error.scope)
      removeNotification(`build-${key}`)
      setBuildMap((prev) => {
        const next = new Map(prev)
        next.delete(key)
        return next
      })
    },
    [removeNotification]
  )

  const handlersRef = useRef({ handleProgress, handleComplete, handleError })
  handlersRef.current = { handleProgress, handleComplete, handleError }

  useEffect(() => {
    let cleanups: Array<() => void> = []
    try {
      cleanups = [
        notesApi.graph.onBuildProgress((progress) => handlersRef.current.handleProgress(progress)),
        notesApi.graph.onBuildComplete((result) => handlersRef.current.handleComplete(result)),
        notesApi.graph.onBuildError((error) => handlersRef.current.handleError(error))
      ]
    } catch (error) {
      console.warn('[BuildProgress] Failed to subscribe to graph-build events, degraded to idle:', error)
    }
    return () => {
      for (const cleanup of cleanups) {
        try {
          cleanup()
        } catch {
          // ignore unsubscribe errors during unmount
        }
      }
    }
  }, [])

  const buildStates = [...buildMap.values()]

  useEffect(() => {
    for (const state of buildStates) {
      const notifId = `build-${state.scopeKey}`
      updateNotification(notifId, {
        description: state.completed
          ? t('shell.build.completedSummary', {
              count: state.entityCount,
              entityCount: state.entityCount,
              relationCount: state.relationCount
            })
          : t('shell.build.progressSummary', {
              phase: state.phaseLabel,
              percent: state.overallProgress,
              message: state.message
            }),
        onClick: () => {
          if (state.completed) navigateToGraph(state.scope)
          else restoreBuild(state.scopeKey)
        }
      } as never)
    }
  }, [buildStates, navigateToGraph, restoreBuild, t, updateNotification])

  const visibleStates = buildStates.filter((state) => !state.minimized)
  let modalIndex = 0

  return (
    <BuildProgressContext.Provider
      value={{
        builds: buildStates,
        startBuild,
        restoreBuild,
        minimizeBuild: handleMinimize,
        navigateToGraph,
        subscribeToRefresh
      }}
    >
      {children}
      {visibleStates.map((state) => {
        const open = modalIndex === 0
        modalIndex += 1
        return (
          <BuildProgress
            key={state.scopeKey}
            open={open}
            title={state.title}
            phaseLabel={state.phaseLabel}
            phaseProgress={state.phaseProgress}
            overallProgress={state.overallProgress}
            processedDocs={state.processedDocs}
            totalDocs={state.totalDocs}
            processedChunks={state.processedChunks}
            totalChunks={state.totalChunks}
            entityCount={state.entityCount}
            relationCount={state.relationCount}
            message={state.message}
            onMinimize={() => handleMinimize(state.scopeKey)}
          />
        )
      })}
    </BuildProgressContext.Provider>
  )
}

export default BuildProgressProvider
