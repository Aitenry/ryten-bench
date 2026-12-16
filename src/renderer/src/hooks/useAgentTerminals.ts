import { useCallback, useEffect, useRef, useState } from 'react'
import { harnessApi, type TerminalSessionView } from '../api/harness'

/**
 * Model-side persistent terminal sessions of the current conversation, kept live through the
 * `harness:terminal-updated` event (list refresh). Used by the right Terminal panel's AI tab.
 */
export interface AgentTerminalsState {
  sessions: TerminalSessionView[]
  loading: boolean
  refresh: () => Promise<void>
  closeSession: (sessionId: string) => Promise<void>
}

export function useAgentTerminals(topicId: number | null): AgentTerminalsState {
  const topic = topicId ?? 0
  const [sessions, setSessions] = useState<TerminalSessionView[]>([])
  const [loading, setLoading] = useState(true)
  const requestSeq = useRef(0)
  const mountedRef = useRef(true)

  const refresh = useCallback(async (): Promise<void> => {
    const seq = ++requestSeq.current
    try {
      const result = await harnessApi.terminal.list(topic)
      if (!mountedRef.current || seq !== requestSeq.current) return
      setSessions(Array.isArray(result.sessions) ? result.sessions : [])
    } catch (err) {
      if (seq !== requestSeq.current) return
      console.warn('[agent-terminal] Failed to list sessions:', err)
    }
  }, [topic])

  useEffect(() => {
    mountedRef.current = true
    setSessions([])
    setLoading(true)
    let cancelled = false
    void refresh().finally(() => {
      if (!cancelled) setLoading(false)
    })
    const unsubscribe = harnessApi.terminal.onUpdated((event) => {
      if (!event || event.topicId === topic) void refresh()
    })
    return () => {
      cancelled = true
      mountedRef.current = false
      requestSeq.current += 1
      unsubscribe()
    }
  }, [refresh, topic])

  const closeSession = useCallback(
    async (sessionId: string): Promise<void> => {
      try {
        await harnessApi.terminal.close(sessionId)
      } catch (err) {
        console.warn('[agent-terminal] Failed to close session:', err)
      }
      await refresh()
    },
    [refresh]
  )

  return { sessions, loading, refresh, closeSession }
}
