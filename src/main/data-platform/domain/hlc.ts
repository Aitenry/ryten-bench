/**
 * Hybrid logical clock (HLC) used by the data platform.
 *
 * Every change carries an HLC so that two devices can order concurrent edits without trusting wall
 * clocks: the wall-clock component tracks physical time, the counter keeps causality within the same
 * millisecond, and the device id is the final tie-breaker. `compareHlc` is a total order, which is
 * what lets merge policies pick a deterministic winner on every device.
 *
 * The clock is a small state machine: `tick()` for a local event, `observe()` for a received remote
 * timestamp. Both return the timestamp to stamp on the event. A wall clock that jumps backwards
 * never moves the HLC backwards, and a remote timestamp far in the future is clamped so one broken
 * device cannot push every other device's clock years ahead.
 */
export interface Hlc {
  readonly wallMs: number
  readonly counter: number
  readonly deviceId: string
}

/** Upper bound for how far a received timestamp may lead the local wall clock. */
export const HLC_MAX_DRIFT_MS = 24 * 60 * 60 * 1000

/**
 * Compares two timestamps: negative when `a` is older, positive when `a` is newer, zero only when
 * every component (including the device id) is equal.
 */
export function compareHlc(a: Hlc, b: Hlc): number {
  if (a.wallMs !== b.wallMs) return a.wallMs - b.wallMs
  if (a.counter !== b.counter) return a.counter - b.counter
  return a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0
}

/** Serialised form used in the change log and on the wire: `<wallMs>:<counter>:<deviceId>`. */
export function encodeHlc(hlc: Hlc): string {
  return `${hlc.wallMs}:${hlc.counter}:${hlc.deviceId}`
}

/** Parses the serialised form; returns `null` for anything malformed instead of throwing. */
export function decodeHlc(value: string): Hlc | null {
  const first = value.indexOf(':')
  if (first <= 0) return null
  const second = value.indexOf(':', first + 1)
  if (second <= first + 1) return null
  const wallText = value.slice(0, first)
  const counterText = value.slice(first + 1, second)
  const deviceId = value.slice(second + 1)
  if (!/^\d+$/.test(wallText) || !/^\d+$/.test(counterText) || deviceId === '') return null
  const wallMs = Number(wallText)
  const counter = Number(counterText)
  if (!Number.isSafeInteger(wallMs) || !Number.isSafeInteger(counter)) return null
  return { wallMs, counter, deviceId }
}

/** Converts a foreign timestamp into a safe value for this clock (drops unknown extra fields). */
export function normalizeHlc(value: Hlc): Hlc {
  return { wallMs: value.wallMs, counter: value.counter, deviceId: value.deviceId }
}

export interface HlcClock {
  /** Stamps a local event and advances the clock. */
  tick(): Hlc
  /** Merges a received timestamp and returns the timestamp for the receive event. */
  observe(remote: Hlc): Hlc
  /** Current clock value without advancing it. */
  peek(): Hlc
}

export interface HlcClockOptions {
  deviceId: string
  /** Injectable for tests; defaults to `Date.now`. */
  now?: () => number
  /** Injectable for tests / migration of an existing clock. */
  initial?: Hlc
  /** Maximum accepted lead of a remote timestamp over the local wall clock. */
  maxDriftMs?: number
}

/**
 * Creates a stateful clock. The device id must be stable for the lifetime of the installation: it
 * is part of the total order, so changing it mid-stream could reorder previously written changes.
 */
export function createHlcClock(options: HlcClockOptions): HlcClock {
  const now = options.now ?? Date.now
  const maxDriftMs = options.maxDriftMs ?? HLC_MAX_DRIFT_MS
  if (options.deviceId === '') throw new Error('HLC device id must not be empty')
  let last: Hlc = options.initial
    ? normalizeHlc(options.initial)
    : { wallMs: 0, counter: 0, deviceId: options.deviceId }
  if (last.deviceId !== options.deviceId) {
    // A clock restored from another installation would break the total order; keep the timestamp
    // but bind it to this installation.
    last = { wallMs: last.wallMs, counter: last.counter, deviceId: options.deviceId }
  }

  const advanceCounter = (wallMs: number, counter: number): Hlc => {
    // The counter is a safe integer in practice; guard the pathological "same millisecond forever"
    // case by moving to the next millisecond instead of overflowing.
    if (counter >= Number.MAX_SAFE_INTEGER - 1) {
      return { wallMs: wallMs + 1, counter: 0, deviceId: options.deviceId }
    }
    return { wallMs, counter, deviceId: options.deviceId }
  }

  return {
    tick(): Hlc {
      const wall = Math.max(last.wallMs, Math.floor(now()))
      last = wall === last.wallMs ? advanceCounter(wall, last.counter + 1) : advanceCounter(wall, 0)
      return last
    },
    observe(remote: Hlc): Hlc {
      const localWall = Math.floor(now())
      const remoteWall = Math.min(remote.wallMs, localWall + maxDriftMs)
      const wall = Math.max(last.wallMs, remoteWall, localWall)
      if (wall === last.wallMs && wall === remoteWall) {
        last = advanceCounter(wall, Math.max(last.counter, remote.counter) + 1)
      } else if (wall === last.wallMs) {
        last = advanceCounter(wall, last.counter + 1)
      } else if (wall === remoteWall) {
        last = advanceCounter(wall, remote.counter + 1)
      } else {
        last = advanceCounter(wall, 0)
      }
      return last
    },
    peek(): Hlc {
      return last
    }
  }
}
