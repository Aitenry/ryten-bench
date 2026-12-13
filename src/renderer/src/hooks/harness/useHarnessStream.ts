import { useCallback, useEffect, useRef } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'

import { coalesceChunks, answerTailIndices } from '../../utils/harness/harnessHelpers'
import { createTurnGuard } from '@renderer/utils/harness/turn-guard'
import { applyChunkToMessages } from '../../utils/harness/applyChunk'
import {
  TURN_RECONCILE_POLL_MS,
  TURN_STATE_QUERY_TIMEOUT_MS,
  nextTurnReconcile,
  pickPersistedTurn
} from '../../utils/harness/turn-reconcile'
import {
  applySettledDialogue,
  attachTurnDialogueIds,
  ensureStreamTarget,
  isEmptyAssistantCard
} from '../../utils/harness/stream-target'
import type { StreamChunk } from '../../../../shared/harness/types'
import { closeInProgressToolBlocks } from '../../../../shared/harness/tool-closeout'
import type { Attachment, Message } from '../../types/harness/types'
import { harnessApi } from '../../api/harness'

// ── Streaming chunk batching parameters (renderer OOM fix) ──────────────
// See startStreamListener below: high-frequency chunks are queued, then coalesced into one
// React commit per adaptive interval. The longer the message text, the more expensive each
// full markdown render, so the interval grows linearly with text length (capped at MAX below).
const CHUNK_FLUSH_BASE_INTERVAL_MS = 33 // regular flush interval (<= ~30 commits/s)
const CHUNK_FLUSH_MAX_INTERVAL_MS = 300 // adaptive cap for very long text
const CHUNK_FLUSH_INTERVAL_PER_CHAR_MS = 1 / 2000 // +1ms interval per 2k characters

/** Session cache state for each topic */
interface SessionState {
  messages: Message[]
  inputValue: string
  attachments: Attachment[]
  sessionId: string | null
  /**
   * true = this cache started from an empty base because a **background** turn mounted into a topic
   * that was not on screen and had no cache. It holds only the live tail of that turn, so restoring
   * it alone would hide the conversation's earlier history; opening the topic must load the
   * database page and merge this tail into it.
   */
  partial?: boolean
}

/**
 * User steering **does not alter the conversation flow**: it is a pure injection — the main
 * process merges it into the running turn without persisting it or splitting the assistant
 * message (there is an explicit requirement not to create new conversation content or DB rows).
 *
 * So on the renderer side steering chunks are only receipts and get filtered out: they carry
 * notice text rather than content / reasoning / tool data, and applying them one by one would
 * only trigger useless updates. (The "steered" transient feedback is handled by the queue bar.)
 */
function isSteerChunk(chunk: StreamChunk): boolean {
  return Boolean(chunk.steered)
}

/**
 * Conversation runtime: per-topic stream listeners, the session cache they write into, and the
 * reconciliation that settles turns whose `done` event never reached this window.
 *
 * Extracted from `useHarnessHandlers` (a ~3k-line hook). The concern is self-contained: it needs
 * only the current-topic / message-snapshot refs and the React state setters, and it hands the
 * registries it owns back so the topic handlers (select / delete / stop / new session) keep
 * manipulating them directly — behavior is unchanged.
 *
 * Responsibilities:
 * - `startStreamListener`: registers the chunk / done / error listeners of one topic, batches
 *   high-frequency chunks into one React commit per adaptive interval (the renderer OOM fix), and
 *   settles the bubbles with the dialogue row ids the main process returns;
 * - `saveSessionToCache` / `restoreSessionFromCache`: the in-memory session cache that keeps a
 *   background turn's live tail while the user is in another conversation;
 * - `settleLostTurn` + the reconciliation watchdog: ask the main process whether a turn the UI still
 *   renders as running has actually ended, then recover its content from the database;
 * - the always-mounted listener that mounts turns started by the main process (goal rounds, queued
 *   messages, scheduled tasks).
 *
 * Nothing here appears in `useHarnessHandlers`' public return shape.
 */

export interface UseHarnessStreamOptions {
  /** Latest composer draft (mirrored into the session cache) */
  inputValue: string
  /** Latest composer attachments (mirrored into the session cache) */
  attachments: Attachment[]
  /** Topic currently displayed; listeners write React state only when their topic is this one */
  currentTopicIdRef: RefObject<number | null>
  /** Latest message list, used as a fallback base when a session cache has to be rebuilt mid-turn */
  messagesSnapshotRef: RefObject<Message[]>
  /** Id of the assistant segment currently streaming for the open topic */
  currentSessionIdRef: RefObject<string | null>
  setMessages: Dispatch<SetStateAction<Message[]>>
  setIsLoading: Dispatch<SetStateAction<boolean>>
  setInputValue: Dispatch<SetStateAction<string>>
  setAttachments: Dispatch<SetStateAction<Attachment[]>>
  /** Sidebar "in progress" marks: kept in sync with the loading registry */
  setLoadingTopicIds: Dispatch<SetStateAction<Set<number>>>
  /** Refresh the sidebar's conversation list once a turn settles */
  refreshTopics: () => Promise<void>
  /** A turn has started: clear the conversation's leftover "waiting / just completed" marks */
  beginTopicTurn: (topicId: number) => void
}

export interface UseHarnessStreamResult {
  /** Per-topic session cache (live tail of background turns + open topic state) */
  sessionsRef: RefObject<Map<number, SessionState>>
  /** Loading state per topicId */
  isLoadingMapRef: RefObject<Map<number, boolean>>
  /** Stream chunk / done / error cleanup functions per topicId */
  chunkCleanupsRef: RefObject<Map<number, () => void>>
  doneCleanupsRef: RefObject<Map<number, () => void>>
  errorCleanupsRef: RefObject<Map<number, () => void>>
  /** topicId → id of the assistant segment currently streaming for that topic */
  assistantIdByTopicRef: RefObject<Map<number, string>>
  /** topicId → causeIds of subagent tasks currently running in that topic */
  activeSubAgentCauseIdsRef: RefObject<Map<number, Set<string>>>
  /** Sync isLoadingMapRef into the loadingTopicIds state */
  syncLoadingTopics: () => void
  /** Save the current chat window state to the cache (stable identity: reads live state from refs) */
  saveSessionToCache: () => void
  /** Restore a session from the cache into the current chat window */
  restoreSessionFromCache: (topicId: number) => boolean
  /**
   * Drop the cached composer draft of a topic after its message was sent.
   *
   * The cache may have been written before the send (topic switch), so clearing only the live
   * `inputValue` would still let the old draft reappear when that topic is opened again.
   */
  clearSessionDraft: (topicId: number) => void
  /**
   * Register this topic's stream listeners.
   *
   * @param expectedTurnId turn id for this listener (sent by the main process). When provided,
   *   only its events are handled; when omitted (locally initiated turns do not know the id at
   *   registration time), the listener locks onto the turn of the **first arriving chunk** and
   *   drops chunks / done / error from other turns — two overlapping turns on one topic would
   *   scramble the output.
   */
  startStreamListener: (topicId: number, aiMessageId: string, expectedTurnId?: number) => void
}

export function useHarnessStream(options: UseHarnessStreamOptions): UseHarnessStreamResult {
  const {
    inputValue,
    attachments,
    currentTopicIdRef,
    messagesSnapshotRef,
    currentSessionIdRef,
    setMessages,
    setIsLoading,
    setInputValue,
    setAttachments,
    setLoadingTopicIds,
    refreshTopics,
    beginTopicTurn
  } = options

  /**
   * Latest composer draft / attachments, readable from callbacks that must keep a **stable
   * identity**.
   *
   * Why refs: `saveSessionToCache` used to depend on `[messages, inputValue, attachments]`, so it
   * was recreated on every keystroke; `handleNewHarness` (which calls it) was recreated too, and
   * any effect listing `onNewHarness` in its dependencies re-ran while the user typed. One of
   * those effects resets a broken plugin workspace by calling `onNewHarness()` — with the draft in
   * the dependency graph that reset ran on every keystroke and **deleted whatever was typed**.
   * Keeping the cache writer stable (reading the latest state from refs) removes that churn at the
   * source.
   */
  const inputValueRef = useRef('')
  inputValueRef.current = inputValue
  const attachmentsRef = useRef<Attachment[]>([])
  attachmentsRef.current = attachments

  /** Active agent causeId sets: routes agent events to the correct block */
  const activeSubAgentCauseIdsRef = useRef<Map<number, Set<string>>>(new Map())
  /** Get (or create) a topic's set of running subagent causeIds (used when merging task subagent blocks from chunks) */
  const activeCauseIdsFor = useCallback((topicId: number): Set<string> => {
    let activeCauseIds = activeSubAgentCauseIdsRef.current.get(topicId)
    if (!activeCauseIds) {
      activeCauseIds = new Set()
      activeSubAgentCauseIdsRef.current.set(topicId, activeCauseIds)
    }
    return activeCauseIds
  }, [])

  /** topicId → id of the assistant segment currently streaming for that topic (steering splits
   *  segments, and this locates the one to finalize). Bucketed by topic: several topics may
   *  stream at once, and a shared ref would finalize the wrong bubble. */
  const assistantIdByTopicRef = useRef<Map<number, string>>(new Map())

  // ── Multi-session support ──
  const sessionsRef = useRef<Map<number, SessionState>>(new Map())
  /** Loading state per topicId */
  const isLoadingMapRef = useRef<Map<number, boolean>>(new Map())
  /** Stream chunk cleanup function per topicId */
  const chunkCleanupsRef = useRef<Map<number, () => void>>(new Map())
  /** Stream done cleanup function per topicId */
  const doneCleanupsRef = useRef<Map<number, () => void>>(new Map())
  /** Stream error cleanup function per topicId */
  const errorCleanupsRef = useRef<Map<number, () => void>>(new Map())

  /** Sync isLoadingMapRef into the loadingTopicIds state */
  const syncLoadingTopics = useCallback((): void => {
    setLoadingTopicIds(new Set(isLoadingMapRef.current.keys()))
  }, [setLoadingTopicIds])

  // Clean up all stream listeners on unmount
  useEffect(() => {
    const chunkCleanups = chunkCleanupsRef.current
    const doneCleanups = doneCleanupsRef.current
    const errorCleanups = errorCleanupsRef.current
    return () => {
      for (const cleanup of chunkCleanups.values()) cleanup()
      for (const cleanup of doneCleanups.values()) cleanup()
      for (const cleanup of errorCleanups.values()) cleanup()
    }
  }, [])

  // ── Session cache management ──

  /** Save the current chat window state to the cache (stable identity: reads live state from refs) */
  const saveSessionToCache = useCallback((): void => {
    const topicId = currentTopicIdRef.current
    if (topicId == null) return
    sessionsRef.current.set(topicId, {
      messages: [...messagesSnapshotRef.current],
      inputValue: inputValueRef.current,
      attachments: [...attachmentsRef.current],
      sessionId: currentSessionIdRef.current,
      partial: false
    })
  }, [currentSessionIdRef, currentTopicIdRef, messagesSnapshotRef])

  /** Restore a session from the cache into the current chat window */
  const restoreSessionFromCache = useCallback(
    (topicId: number): boolean => {
      const cached = sessionsRef.current.get(topicId)
      if (!cached) return false
      // A partial cache only holds a live background turn's tail: fall through to the database load,
      // which merges this tail with the earlier history (see the merge in handleSelectTopic).
      if (cached.partial) return false
      setMessages(cached.messages)
      setInputValue(cached.inputValue)
      setAttachments(cached.attachments)
      currentSessionIdRef.current = cached.sessionId
      return true
    },
    [setMessages, setInputValue, setAttachments, currentSessionIdRef]
  )

  /** Clear a topic's cached draft after its message was sent (see the interface note above) */
  const clearSessionDraft = useCallback((topicId: number): void => {
    const cached = sessionsRef.current.get(topicId)
    if (!cached) return
    sessionsRef.current.set(topicId, { ...cached, inputValue: '', attachments: [] })
  }, [])

  // ── Start stream listeners (independent per topic) ──

  /**
   * @param expectedTurnId turn id for this listener (sent by the main process). When provided,
   *   only its events are handled; when omitted (locally initiated turns do not know the id at
   *   registration time), the listener locks onto the turn of the **first arriving chunk** and
   *   drops chunks / done / error from other turns — two overlapping turns on one topic would
   *   scramble the output.
   */
  const startStreamListener = useCallback(
    (topicId: number, aiMessageId: string, expectedTurnId?: number): void => {
      // Clean up old listeners
      chunkCleanupsRef.current.get(topicId)?.()
      doneCleanupsRef.current.get(topicId)?.()
      errorCleanupsRef.current.get(topicId)?.()

      /** Turn guard: drop chunks / done / error that do not belong to this turn (see utils/harness/turn-guard) */
      const matchesTurn = createTurnGuard(expectedTurnId)

      // Frontend temporary id for this turn's assistant message: the whole stream goes into this one bubble
      assistantIdByTopicRef.current.set(topicId, aiMessageId)

      // ── Streaming chunk batching (renderer OOM fix) ──────────────────
      // Previously every arriving chunk IPC triggered an immediate full re-render of the whole
      // message: ReactMarkdown parsing + syntax highlighting + KaTeX over the entire text, which
      // is O(L²) for a very long reply, saturating the main thread, starving GC and backing up
      // IPC events until the renderer was OOM-killed. Batching queues high-frequency chunks and
      // coalesces them into "one session update + one React commit" per interval — commits drop
      // from one per chunk to ~30/s or less, while content is still appended chunk by chunk in
      // arrival order (consistent with the existing incremental/dedup contract: nothing lost,
      // semantics unchanged).
      let pendingChunks: StreamChunk[] = []
      let flushTimer: ReturnType<typeof setTimeout> | null = null
      let flushScheduledAt = 0
      let flushIntervalMs = CHUNK_FLUSH_BASE_INTERVAL_MS

      /** Drain the backlog: apply chunks one by one in order, with a single session-cache write + one React commit */
      const applyPendingChunks = (): void => {
        // Always cancel the scheduled tick first: a visibility flush / done drain can run before
        // the timer fires, and leaving the old handle alive would lose track of it (the next
        // scheduleFlush then creates a second timer).
        if (flushTimer != null) {
          clearTimeout(flushTimer)
          flushTimer = null
        }
        if (pendingChunks.length === 0) return
        /**
         * The cache can disappear **mid-turn** (topic switch, a queued-send rollback, another
         * turn's completion). This used to `return` and silently discard the entire remaining
         * stream: the bubble stayed at "generating…" forever while the main process kept
         * producing content (production 2026-11-28, topic 6 / dialogue 98: 155 blocks persisted,
         * nothing rendered). Rebuild the cache from the live list instead of dropping the batch.
         */
        let session = sessionsRef.current.get(topicId)
        if (!session) {
          const topicOnScreen = currentTopicIdRef.current === topicId
          const base = topicOnScreen ? messagesSnapshotRef.current : []
          console.warn(
            `[Stream] Session cache missing for topic ${topicId}; rebuilding from ${base.length} visible message(s)`
          )
          session = {
            messages: [...base],
            inputValue: '',
            attachments: [],
            sessionId: aiMessageId,
            // Background topic: this is only the live tail, not the conversation history.
            partial: !topicOnScreen
          }
          sessionsRef.current.set(topicId, session)
        }
        // First coalesce same-kind "cumulative" deltas: applying per chunk copies the whole text
        // at every step (O(L²)); after coalescing each batch copies it once (O(F×L)). Deltas
        // already in incremental form are kept as-is, so semantics do not change.
        const coalesced = coalesceChunks(pendingChunks)
        pendingChunks = []
        const startedAt = performance.now()
        // Steering receipts (steered) are filtered out: they do not change the conversation flow
        // (see isSteerChunk), and the assistant message keeps accumulating in the same bubble —
        // a question/answer turn always has exactly one assistant message
        const dataChunks = coalesced.filter((chunk) => !isSteerChunk(chunk))
        const targetId = assistantIdByTopicRef.current.get(topicId) ?? aiMessageId
        // `applyChunkToMessages` only maps over existing messages: a missing target id is a silent
        // no-op, which is indistinguishable from "the model produced nothing". Guarantee the bubble
        // exists before applying, so a batch always lands somewhere visible.
        let updatedMessages = ensureStreamTarget(session.messages, targetId)
        if (updatedMessages !== session.messages) {
          console.warn(
            `[Stream] Streaming target ${targetId} missing from topic ${topicId}'s list; mounting it`
          )
        }
        for (const chunk of dataChunks) {
          updatedMessages = applyChunkToMessages(
            updatedMessages,
            targetId,
            chunk,
            activeCauseIdsFor(topicId)
          )
        }
        sessionsRef.current.set(topicId, { ...session, messages: updatedMessages })
        // Update React state directly from the session cache result
        // (avoids duplicate blocks when StrictMode double-invokes the setMessages(prev => ...)
        // updater)
        if (currentTopicIdRef.current === topicId) {
          setMessages(updatedMessages)
        }
        // Adaptive interval: the longer the text, the more expensive each full render, so the
        // interval grows linearly with length; the time taken by this batch (tool/agent-heavy
        // batches) also widens it, giving the main thread and GC room to breathe
        const aiMsg = updatedMessages.find((m) => m.id === targetId)
        const textLen = Math.max(aiMsg?.content?.length ?? 0, aiMsg?.reasoning_content?.length ?? 0)
        const took = performance.now() - startedAt
        flushIntervalMs = Math.min(
          CHUNK_FLUSH_MAX_INTERVAL_MS,
          Math.max(
            CHUNK_FLUSH_BASE_INTERVAL_MS,
            CHUNK_FLUSH_BASE_INTERVAL_MS + textLen * CHUNK_FLUSH_INTERVAL_PER_CHAR_MS,
            took * 2
          )
        )
        // Chunks that arrived while draining are already re-queued, so reschedule immediately
        scheduleFlush()
      }

      /** Schedule a drain timer if none is pending */
      const scheduleFlush = (): void => {
        if (flushTimer != null || pendingChunks.length === 0) return
        flushScheduledAt = performance.now()
        flushTimer = setTimeout(applyPendingChunks, flushIntervalMs)
      }

      const chunkCleanup = harnessApi.harness.onStreamChunk((chunk: StreamChunk) => {
        // topicId guard: only handle chunks for this topic (the Set-based dispatch delivers every chunk to every handler)
        if (chunk.__topicId !== topicId) return
        // Turn guard: drop chunks outside this turn (late events from the previous turn / concurrent other turns)
        if (!matchesTurn(chunk.__turnId)) return
        // No "session cache present?" check here: the cache is rebuilt from the live list inside
        // applyPendingChunks, so a cache that was dropped mid-turn cannot swallow the stream.
        pendingChunks.push(chunk)
        /**
         * Timer-independent progress.
         *
         * Batching normally rides on a `setTimeout`, but a backgrounded page throttles timers (1/s,
         * and 1/min after five minutes of intensive throttling) — and a locked/suspended session can
         * stall them entirely. If the pending tick is far overdue, the platform is not going to run
         * it on time: commit synchronously instead. While visible this never triggers (the timer
         * fires well before the 4× threshold), so the batching/OOM behaviour is unchanged; when
         * backgrounded it bounds the DOM's lag to a few hundred ms instead of the whole turn.
         */
        if (flushTimer != null && performance.now() - flushScheduledAt > flushIntervalMs * 4) {
          applyPendingChunks()
          return
        }
        scheduleFlush()
      })
      /**
       * Safety net for a backgrounded window: even with `backgroundThrottling: false` (main window)
       * a platform can suspend timer callbacks (system suspend, session lock). The moment the page
       * becomes visible again, drain whatever arrived in the meantime BEFORE the next paint, so the
       * user never returns to a stale "generating…" card that only catches up seconds later.
       */
      const onVisibility = (): void => {
        if (!document.hidden) applyPendingChunks()
      }
      document.addEventListener('visibilitychange', onVisibility)

      // Drain the backlog before unregistering (done/error/topic deletion paths) so the last piece of content is not lost
      chunkCleanupsRef.current.set(topicId, () => {
        applyPendingChunks()
        document.removeEventListener('visibilitychange', onVisibility)
        chunkCleanup()
      })

      /**
       * Fill an empty settled card with the content the main process already persisted.
       *
       * The renderer has no stream replay: once a turn's events are missed there is no way to get
       * them back except the database. Reading the row back is what makes "the page says generating
       * forever, but the answer exists" self-correcting instead of requiring a topic switch.
       */
      const reloadSettledTurn = async (
        turnTopicId: number,
        targetId: string,
        dialogueId: number
      ): Promise<void> => {
        try {
          const page = await harnessApi.harness.getDialoguesByTopicPaginated(turnTopicId, 0, 40)
          const row = page.items.find((item) => item.id === dialogueId)
          if (!row) return
          console.warn(
            `[Stream] Recovered settled dialogue ${row.id} for topic ${turnTopicId} from the database (live stream was lost)`
          )
          // A background topic must not write into the visible conversation: fill its cache, which
          // is what the user sees when switching back.
          if (currentTopicIdRef.current !== turnTopicId) {
            const session = sessionsRef.current.get(turnTopicId)
            if (session) {
              sessionsRef.current.set(turnTopicId, {
                ...session,
                messages: applySettledDialogue(
                  session.messages,
                  targetId,
                  row,
                  closeInProgressToolBlocks
                )
              })
            }
            return
          }
          setMessages((prev) =>
            applySettledDialogue(prev, targetId, row, closeInProgressToolBlocks)
          )
        } catch (error) {
          console.warn('[Stream] Failed to recover the settled turn from the database:', error)
        }
      }

      const doneCleanup = harnessApi.harness.onStreamDone(
        ({
          topicId: doneTopicId,
          turnId: doneTurnId,
          assistantDialogueId,
          userDialogueId,
          segments,
          turnFinal
        }) => {
          // Guard: only handle completion events for this topic (Set dispatch may deliver other topics' events to old handlers)
          if (doneTopicId !== topicId) return
          // Turn guard: another turn's finish event must not close this turn (otherwise a running turn would be cut short)
          if (!matchesTurn(doneTurnId)) return

          // Drain the backlog first: the done event may arrive in the same tick as the last
          // chunk batch, and without draining, the trailing text would be lost (the session
          // cache is cleared right after)
          applyPendingChunks()

          /**
           * Self-heal: when this turn's bubble is still empty, the renderer lost the stream (see
           * the 2026-11-28 production incident: 155 blocks and 1107 characters were persisted as
           * dialogue 98 while the screen kept showing "generating…" and never even received the
           * done event). The content is never lost — it is already in the database — so the card is
           * filled from the persisted row instead of leaving an empty answer on screen.
           *
           * Captured **before** the cache is cleared below, and applied after the settle commit.
           */
          const liveTargetId = assistantIdByTopicRef.current.get(doneTopicId) ?? aiMessageId
          const liveTarget = sessionsRef.current
            .get(doneTopicId)
            ?.messages.find((msg) => msg.id === liveTargetId)
          // Only recover when the main process named **this turn's** row: using "the newest
          // assistant row" instead could fill the card with a previous turn's answer.
          const needsRecovery = assistantDialogueId != null && isEmptyAssistantCard(liveTarget)

          // Clear the loading state for this topic
          isLoadingMapRef.current.delete(doneTopicId)
          syncLoadingTopics()

          const isCurrentTopic = currentTopicIdRef.current === doneTopicId

          // Clean up agent tracking
          activeSubAgentCauseIdsRef.current.delete(doneTopicId)
          // This turn's segment pointer is done: clear it so the next turn cannot reuse the stale temporary id
          assistantIdByTopicRef.current.delete(doneTopicId)

          // Clean up the stream listeners (doneCleanup itself is cleared by startStreamListener L575-576 when the same topic starts again)
          chunkCleanupsRef.current.get(doneTopicId)?.()
          chunkCleanupsRef.current.delete(doneTopicId)
          doneCleanupsRef.current.delete(doneTopicId)
          errorCleanupsRef.current.get(doneTopicId)?.()
          errorCleanupsRef.current.delete(doneTopicId)

          // Refresh the topic list
          refreshTopics().then()

          /**
           * Settle this turn's bubbles.
           *
           * The pair is located by the **streaming target id**, never by the `loading` flag:
           * pressing stop and a stream error both clear `loading` before `done` arrives. The old
           * "last loading message" lookup then found nothing, so the question and the answer kept
           * their temporary ids; deleting the exchange had no row id to delete and silently
           * changed only the screen (the rows came back on the next load, and only an app restart —
           * which reloads them with real ids — made delete work again).
           */
          const settleMessages = (prev: Message[]): Message[] => {
            const settled = prev.map((msg) => {
              if (!msg.loading && msg.id !== liveTargetId) return msg
              // As a fallback on finish, remove the "retrying" transitional block (the success
              // path already removed it on the first data chunk; this covers aborts / exhausted
              // retries where no data arrived) — **filter before computing answer bounds**,
              // otherwise renderer-only transitional blocks offset the "last N blocks" count.
              // Then close cards whose `completed` event was lost: the turn is over, so no
              // tool can still be running (2026-11-30: plugin_publish stayed on the in-progress label).
              const settledBlocks = closeInProgressToolBlocks(
                msg.blocks.filter((b) => b.type !== 'retrying')
              )
              // The error block is renderer-only state (the main process appends it while
              // persisting): exclude it from the answer-boundary count so a failure notice does
              // not get treated as part of the final answer.
              const answerBlocks = settledBlocks.filter((b) => b.type !== 'error')
              return {
                ...msg,
                loading: false,
                /**
                 * Final state of this turn: the main process gives the authoritative verdict in
                 * the done event (TurnFinal).
                 *
                 * `answerBlocks` is the number of blocks in the final answer (0 = no answer this
                 * turn). It is a **count** rather than an index because the two sides can have
                 * different block counts (the renderer merges adjacent reasoning and has
                 * transitional blocks); when the count does not match the local array,
                 * answerTailIndices returns undefined and we fall back to the old behaviour —
                 * never truncating incorrectly. Missing turnFinal (older main process) also
                 * changes nothing.
                 */
                answer:
                  turnFinal?.answerBlocks === undefined
                    ? msg.answer
                    : (answerTailIndices(answerBlocks, turnFinal.answerBlocks) ?? undefined),
                blocks: settledBlocks
              }
            })
            // Attach the database row ids of both bubbles (answer + its question) — the pair
            // "delete this exchange" removes, and what usage / branch lookups key on.
            return attachTurnDialogueIds(settled, liveTargetId, {
              userDialogueId,
              assistantDialogueId,
              segments
            })
          }

          const cachedBeforeDone = sessionsRef.current.get(doneTopicId)
          if (isCurrentTopic) {
            setIsLoading(false)
            setMessages(settleMessages)
            // The screen now owns the settled list; switching back later re-reads the database.
            sessionsRef.current.delete(doneTopicId)
          } else if (cachedBeforeDone) {
            if (cachedBeforeDone.partial) {
              // This cache only ever held the live tail of a background turn; the settled rows are
              // now in the database, so drop it and let opening the topic load the full history.
              sessionsRef.current.delete(doneTopicId)
            } else {
              /**
               * Keep a background conversation's cache **settled**. The next automatic goal round
               * mounts onto this cache; deleting it here made that round rebuild from an empty base
               * (the topic was not on screen), so switching back showed only the newest round and
               * the earlier history looked lost after several rounds.
               */
              sessionsRef.current.set(doneTopicId, {
                ...cachedBeforeDone,
                messages: settleMessages(cachedBeforeDone.messages),
                sessionId: null
              })
            }
          }

          if (needsRecovery && assistantDialogueId != null) {
            void reloadSettledTurn(doneTopicId, liveTargetId, assistantDialogueId)
          }
        }
      )
      doneCleanupsRef.current.set(topicId, doneCleanup)

      // Register the stream error listener: startup errors such as a missing or disabled model
      const errorCleanup = harnessApi.harness.onStreamError(
        ({ error: errMsg, topicId: errorTopicId, turnId: errorTurnId }) => {
          // Guard: only handle errors for this topic
          if (errorTopicId !== topicId) return
          // Turn guard: another turn's error must not overwrite this turn's content
          if (!matchesTurn(errorTurnId)) return

          // Drain the backlog first, then replace it with the error message, avoiding a race with the last batch of text
          applyPendingChunks()

          console.error(`[Stream] Error for topic ${topicId}: ${errMsg}`)

          // Append an error block instead of replacing the content: everything already streamed
          // (text, reasoning, completed tool cards) is real work and stays visible. Replacing the
          // bubble with the provider's error text was what made a long turn look like it had been
          // wiped.
          const activeId = assistantIdByTopicRef.current.get(topicId) ?? aiMessageId
          const appendErrorBlock = (msg: Message): Message =>
            msg.id === activeId
              ? {
                  ...msg,
                  loading: false,
                  blocks: msg.blocks.some(
                    (block) => block.type === 'error' && block.error === errMsg
                  )
                    ? msg.blocks
                    : [...msg.blocks, { type: 'error', error: errMsg }]
                }
              : msg
          const session = sessionsRef.current.get(topicId)
          if (session) {
            sessionsRef.current.set(topicId, {
              ...session,
              messages: session.messages.map(appendErrorBlock)
            })
          }

          // If this topic is currently displayed, update React state in sync
          if (currentTopicIdRef.current === topicId) {
            setMessages((prev) => prev.map(appendErrorBlock))
          }
        }
      )
      errorCleanupsRef.current.set(topicId, errorCleanup)
    },
    [
      activeCauseIdsFor,
      syncLoadingTopics,
      refreshTopics,
      setMessages,
      setIsLoading,
      currentTopicIdRef,
      messagesSnapshotRef
    ]
  )

  /**
   * Settle a turn the renderer believes is still running but the main process has already finished.
   *
   * This is the second half of the 2026-11-28 incident: the stream can lose **every** event,
   * including `done`, and `isLoading` is only ever cleared by a stream event — so the screen kept
   * showing "generating…" with the stop button lit long after the turn had ended (and its answer
   * had been persisted). Nothing else in the renderer can prove the turn is over; the main
   * process's turn state is the only witness that survives a lost stream, so it is the trigger here.
   *
   * What it does: clear the loading flags, drop the stale listeners/cache of that turn, then fill
   * the empty card from the persisted row — or remove the empty card when the turn persisted
   * nothing (a blank answer is not a state the user can act on).
   */
  const settleLostTurn = useCallback(
    (topicId: number): void => {
      const targetId = assistantIdByTopicRef.current.get(topicId) ?? null
      const session = sessionsRef.current.get(topicId)
      const target =
        targetId != null && session
          ? session.messages.find((msg) => msg.id === targetId)
          : undefined
      // When the turn started: used to decide whether a persisted row can be this turn's answer
      const startedAt = target?.timestamp ?? Date.now()

      console.warn(
        `[Stream] Turn for topic ${topicId} is no longer running but the UI still shows "generating"; settling it`
      )

      // Drop the lost turn's listeners first: their cleanup drains queued chunks (the tail of the
      // answer may still be worth showing) and unregisters them so a later turn is not fed by them.
      chunkCleanupsRef.current.get(topicId)?.()
      chunkCleanupsRef.current.delete(topicId)
      doneCleanupsRef.current.get(topicId)?.()
      doneCleanupsRef.current.delete(topicId)
      errorCleanupsRef.current.get(topicId)?.()
      errorCleanupsRef.current.delete(topicId)

      isLoadingMapRef.current.delete(topicId)
      syncLoadingTopics()
      if (currentTopicIdRef.current === topicId) setIsLoading(false)

      assistantIdByTopicRef.current.delete(topicId)
      activeSubAgentCauseIdsRef.current.delete(topicId)
      sessionsRef.current.delete(topicId)

      if (currentTopicIdRef.current === topicId) {
        // No tool can still be running once the turn is gone: a lost completion event left the
        // card spinning (on the in-progress label) otherwise (see closeInProgressToolBlocks).
        setMessages((prev) =>
          prev.map((msg) =>
            msg.loading
              ? { ...msg, loading: false, blocks: closeInProgressToolBlocks(msg.blocks) }
              : msg
          )
        )
      }
      refreshTopics().then()

      if (targetId == null) return
      void (async () => {
        try {
          const page = await harnessApi.harness.getDialoguesByTopicPaginated(topicId, 0, 40)
          if (currentTopicIdRef.current !== topicId) return
          const row = pickPersistedTurn(page.items, startedAt)
          if (row) {
            console.warn(
              `[Stream] Recovered settled dialogue ${row.id} for topic ${topicId} from the database (turn ended without a done event)`
            )
            setMessages((prev) =>
              applySettledDialogue(prev, targetId, row, closeInProgressToolBlocks)
            )
            return
          }
          // Nothing was persisted for this turn: an empty answer card would just spin forever
          setMessages((prev) =>
            prev.filter((msg) => !(msg.id === targetId && isEmptyAssistantCard(msg)))
          )
        } catch (error) {
          console.warn('[Stream] Failed to settle the lost turn from the database:', error)
        }
      })()
    },
    [refreshTopics, syncLoadingTopics, setMessages, setIsLoading, currentTopicIdRef]
  )

  /**
   * Reconciliation watchdog: while any topic claims to be generating, ask the main process (the
   * only surviving witness) whether a turn is really running there. A turn that ended without a
   * `done` reaching this window is settled — see {@link settleLostTurn}.
   *
   * A single interval covers every topic; it costs nothing while nothing is loading, and it is
   * deliberately conservative (several consecutive "not running" answers plus a minimum loading
   * age) so the few-millisecond gap between a goal round and its continuation cannot cut a turn.
   *
   * The callback goes through a ref and the effect has no dependencies: recreating the interval on
   * every render would reset the "how long has this been loading" bookkeeping and the watchdog
   * could then never accumulate enough age to act.
   */
  const settleLostTurnRef = useRef(settleLostTurn)
  settleLostTurnRef.current = settleLostTurn

  useEffect(() => {
    const strikes = new Map<number, number>()
    const loadingSince = new Map<number, number>()
    let busy = false

    const timer = setInterval(() => {
      // Forget bookkeeping for topics that stopped loading (done / error / user stop arrived)
      for (const id of [...loadingSince.keys()]) {
        if (!isLoadingMapRef.current.has(id)) {
          loadingSince.delete(id)
          strikes.delete(id)
        }
      }
      if (isLoadingMapRef.current.size === 0 || busy) return

      busy = true
      const topicIds = [...isLoadingMapRef.current.keys()]
      void (async () => {
        try {
          for (const topicId of topicIds) {
            if (!loadingSince.has(topicId)) loadingSince.set(topicId, Date.now())
            // Bound the probe: an unanswered IPC call must not keep `busy` set forever (that would
            // silently disable the watchdog for every topic).
            const state = await Promise.race([
              harnessApi.harness.getTurnState(topicId).catch(() => null),
              new Promise<null>((resolve) => {
                setTimeout(() => resolve(null), TURN_STATE_QUERY_TIMEOUT_MS)
              })
            ])
            // No answer is not evidence of a dead turn: keep waiting
            if (!state) continue
            // Last proof of life for this turn: a live stream keeps bumping `lastChunkAt`, so data
            // still arriving always wins over a stale "not running" reading. The bubble is looked
            // up in the cache first and in the live list second — a lost stream may have dropped
            // the cache, and then only the on-screen list can still answer "when did we last hear
            // from this turn".
            const targetId = assistantIdByTopicRef.current.get(topicId)
            const list =
              sessionsRef.current.get(topicId)?.messages ??
              (currentTopicIdRef.current === topicId ? messagesSnapshotRef.current : [])
            const target = targetId != null ? list.find((msg) => msg.id === targetId) : undefined
            const lastActivity = target ? (target.lastChunkAt ?? target.timestamp) : null
            const decision = nextTurnReconcile({
              active: state.active,
              loadingForMs: Date.now() - (loadingSince.get(topicId) ?? Date.now()),
              inactiveStrikes: strikes.get(topicId) ?? 0,
              msSinceLastChunk: lastActivity == null ? undefined : Date.now() - lastActivity
            })
            strikes.set(topicId, decision.strikes)
            if (!decision.settle) continue
            strikes.delete(topicId)
            loadingSince.delete(topicId)
            settleLostTurnRef.current(topicId)
          }
        } finally {
          busy = false
        }
      })()
    }, TURN_RECONCILE_POLL_MS)

    return () => clearInterval(timer)
  }, [currentTopicIdRef, messagesSnapshotRef])

  // ── Listeners for turns initiated by the main process (always mounted; not cleared by a normal turn's done) ──
  //
  // Neither kind of turn involves the user clicking "send", so the renderer has no local placeholder:
  // - goalRound: automatic continuation round for a goal;
  // - queueTurn: a queued message automatically sent when the previous turn ends.
  // The main process sends a marker chunk at the start of the stream; on that basis we mount the
  // user message + assistant placeholder and register this turn's stream listener — without this
  // step the messages run while the UI shows nothing (the direct cause of the old "queued message
  // not sent" bug).
  useEffect(() => {
    /**
     * Mount a main-process-initiated turn: user message + assistant placeholder + loading state +
     * stream listener. Shared by both markers (they differ only in the user message's display
     * blocks and the temporary id prefix).
     */
    const mountExternalTurn = (
      topicId: number,
      userMessage: Message,
      assistantId: string,
      turnId?: number
    ): void => {
      const initialAiMessage: Message = {
        id: assistantId,
        role: 'assistant',
        content: '',
        blocks: [],
        timestamp: Date.now(),
        toolCalls: [],
        loading: true
      }

      // Mark the loading state (stop button enabled, sidebar spinner)
      // This turn has really started: clear any green / yellow dot left over from the previous turn
      beginTopicTurn(topicId)
      isLoadingMapRef.current.set(topicId, true)
      syncLoadingTopics()
      if (currentTopicIdRef.current === topicId) {
        setIsLoading(true)
        setMessages((prev) => [...prev, userMessage, initialAiMessage])
      }

      // Update the session cache and start this turn's listener (later chunks are handled by it)
      // The cache may have been cleared when the previous turn finished: when this topic is
      // currently displayed, fall back to the React list; otherwise the first chunk of this turn
      // would replace the whole visible message history
      const session = sessionsRef.current.get(topicId)
      const topicOnScreen = currentTopicIdRef.current === topicId
      const base = session?.messages ?? (topicOnScreen ? messagesSnapshotRef.current : [])
      sessionsRef.current.set(topicId, {
        messages: [...base, userMessage, initialAiMessage],
        inputValue: session?.inputValue ?? '',
        attachments: session?.attachments ?? [],
        sessionId: assistantId,
        // A background turn with no cache starts from an empty base: mark the result so opening
        // the topic loads the database history instead of restoring only this round.
        partial: session?.partial ?? !topicOnScreen
      })
      currentSessionIdRef.current = assistantId
      assistantIdByTopicRef.current.set(topicId, assistantId)
      startStreamListener(topicId, assistantId, turnId)
    }

    const cleanup = harnessApi.harness.onStreamChunk((chunk: StreamChunk) => {
      const topicId = chunk.__topicId ?? 0
      if (!topicId) return

      if (chunk.goalRound) {
        const { round, objective } = chunk.goalRound
        mountExternalTurn(
          topicId,
          {
            id: `goal-user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: 'user',
            content: objective,
            blocks: [{ type: 'goalRound', round, objective }],
            timestamp: Date.now()
          },
          `goal-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          chunk.__turnId
        )
        return
      }

      if (chunk.queueTurn) {
        const { text, attachments } = chunk.queueTurn
        // Queued turns have no dataURL (attachment contents live only in the main process queue):
        // listing file names here is enough — the bubble only explains what the message is, and
        // the real attachments are sent with the request
        mountExternalTurn(
          topicId,
          {
            id: `queue-user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: 'user',
            content: text,
            blocks: attachments.map((name) => ({ type: 'document' as const, fileName: name })),
            timestamp: Date.now()
          },
          `queue-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          chunk.__turnId
        )
        return
      }

      // Scheduled-task turn: the text is the message delivered by the main process (same as what
      // is persisted), so the live bubble matches the history after refresh
      if (chunk.scheduleTurn) {
        const { text } = chunk.scheduleTurn
        mountExternalTurn(
          topicId,
          {
            id: `schedule-user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: 'user',
            content: text,
            blocks: [],
            timestamp: Date.now()
          },
          `schedule-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          chunk.__turnId
        )
      }
    })
    return cleanup
  }, [
    startStreamListener,
    syncLoadingTopics,
    beginTopicTurn,
    setMessages,
    setIsLoading,
    currentSessionIdRef,
    currentTopicIdRef,
    messagesSnapshotRef
  ])

  return {
    sessionsRef,
    isLoadingMapRef,
    chunkCleanupsRef,
    doneCleanupsRef,
    errorCleanupsRef,
    assistantIdByTopicRef,
    activeSubAgentCauseIdsRef,
    syncLoadingTopics,
    saveSessionToCache,
    restoreSessionFromCache,
    clearSessionDraft,
    startStreamListener
  }
}
