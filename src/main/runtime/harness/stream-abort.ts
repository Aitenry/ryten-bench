/**
 * Abort-aware iteration over a long-lived stream.
 *
 * Why this exists (2026-12-13 production incident): the turn consumer used a plain
 * `for await (const chunk of stream)`. That loop only checks `signal.aborted` **after** a chunk
 * arrives, so when the underlying model request / tool wait stalls forever (gateway rate-limited
 * the connection open, `job_output` waiting on a build, …) pressing Stop changed nothing: the
 * consumer stayed parked on the pending `iterator.next()`, the turn never reached its close-out,
 * `harnessQueue.isTurnActive()` stayed true and every new message was enqueued forever (the queue
 * is drained only when a turn ends). The app had to be restarted, which dropped the streamed answer
 * (it had never been persisted) and the in-memory queue.
 *
 * This helper races each `next()` against the abort signal: as soon as the signal fires the caller
 * observes the end of the stream and can run its normal close-out (persist the partial output, send
 * `streamDone`, end the turn, drain the post-stop queue) instead of hanging.
 *
 * The abandoned iterator is released best-effort via `return()`; a generator that is suspended on
 * I/O cannot run its `finally` immediately, so the call is fire-and-forget by design — the turn's
 * settlement must never depend on the stuck producer cooperating.
 */

/** Marker returned by {@link nextWithAbort} when the signal fired before a value arrived */
export const STREAM_ABORTED = 'aborted'

export type AbortedMarker = typeof STREAM_ABORTED

/**
 * Await the next value, or return {@link STREAM_ABORTED} as soon as `signal` aborts.
 *
 * The abort listener is always removed, and the pending `next()` promise keeps a rejection handler
 * attached so an abort that cancels the underlying request later cannot surface as an unhandled
 * rejection.
 */
export async function nextWithAbort<T>(
  iterator: AsyncIterator<T>,
  signal: AbortSignal | undefined
): Promise<IteratorResult<T> | AbortedMarker> {
  if (!signal) return await iterator.next()
  if (signal.aborted) return STREAM_ABORTED

  return await new Promise<IteratorResult<T> | AbortedMarker>((resolve, reject) => {
    let settled = false
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(STREAM_ABORTED)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    const pending = iterator.next()
    // If the abort wins the race the request may still reject afterwards; keep it handled.
    pending.catch(() => {})
    pending.then(
      (result) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
    )
  })
}

/**
 * Wrap an async iterable so iteration ends when `signal` aborts.
 *
 * Usage inside the turn consumer:
 * `for await (const chunk of abortableStream(stream, abortController.signal)) { … }`
 */
export async function* abortableStream<T>(
  stream: AsyncIterable<T>,
  signal: AbortSignal | undefined
): AsyncGenerator<T> {
  const iterator = stream[Symbol.asyncIterator]()
  let finished = false
  try {
    for (;;) {
      const step = await nextWithAbort(iterator, signal)
      if (step === STREAM_ABORTED) {
        // Best-effort release: never await a producer that is itself stuck on the aborted request.
        finished = true
        void Promise.resolve(iterator.return?.()).catch(() => {})
        return
      }
      if (step.done) {
        finished = true
        return
      }
      yield step.value
    }
  } finally {
    // The consumer may break out early (renderer gone / send failure / stop); detach the producer
    // instead of leaving it writing into a queue nobody reads.
    if (!finished) void Promise.resolve(iterator.return?.()).catch(() => {})
  }
}
