import type { HarnessTopicRow } from '../../../../shared/harness/types'

/**
 * Cross-page request to "open this conversation", handled by the assistant sidebar.
 *
 * The sidebar is the only place that knows **which side** a conversation belongs to (work / chat /
 * plugin), and opening a conversation of another workspace first has to switch that workspace —
 * the file tools and the explorer follow it. A page outside the harness route can do neither, so
 * it hands the already-resolved row over through this window event and the always-mounted sidebar
 * runs the same chain as a click on its own row (see `handleOpenTopic`).
 *
 * Why this exists (user report 2026-12-01): the schedules run panel's "open conversation" selected
 * the topic in the harness provider directly. That painted the session, but the mode tab and the
 * active workspace stayed on the previous side — a plugin conversation opened while the tab still
 * said "work", so the panel looked like it was showing a work session.
 *
 * One-shot by design, like `pending-file`: the request is never persisted and never replayed.
 */
export const OPEN_TOPIC_EVENT = 'harness-open-topic'

export interface OpenTopicDetail {
  /** Row already resolved by the caller (it re-reads the row to report a deleted conversation) */
  topic: HarnessTopicRow
}

/**
 * Ask the assistant sidebar to open this conversation, taking the mode tab and the active
 * workspace with it.
 *
 * @returns whether a sidebar took the request. `false` means no assistant sidebar is mounted
 *   (the standalone `/login` layout) — such a caller should fall back to plain navigation instead
 *   of silently doing nothing.
 */
export function requestOpenTopic(topic: HarnessTopicRow): boolean {
  const event = new CustomEvent<OpenTopicDetail>(OPEN_TOPIC_EVENT, {
    detail: { topic },
    // Cancelable so the sidebar can mark the request as taken: preventDefault() = "handled".
    cancelable: true
  })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
