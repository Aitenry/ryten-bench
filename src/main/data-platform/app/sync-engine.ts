/**
 * Conventional sync engine: pull → push, one bounded batch at a time.
 *
 * Invariants (see the RFC §5.3):
 * - the cursor advances only inside `SyncStore.applyRemote` / `applySnapshot`, where data and
 *   cursor move in one transaction, and it is derived from the applied page — never trusted from
 *   an unrelated server field;
 * - a push batch is persisted before it is sent (`beginBatch`) and replayed verbatim after a crash
 *   or a lost acknowledgement, so the server sees the same `device_seq` and op set;
 * - the ack/requeue/device-sequence update is one `completeBatch` call;
 * - every payload — pull page, snapshot or conflict — is verified against its hash before it is
 *   applied;
 * - a change that reaches the attempt cap is reported as stalled, not retried forever, so it cannot
 *   starve later changes;
 * - remote HLCs are observed by the local clock so subsequent local edits are ordered after them.
 */
import { getDataset, type DatasetId } from '../../../shared/data-platform/datasets.ts'
import { hashPayload } from '../domain/change.ts'
import { compareHlc, decodeHlc, type HlcClock } from '../domain/hlc.ts'
import { pendingEntityKey } from '../ports/sync-store.ts'
import {
  CloudTransportError,
  type CloudTransport,
  type PayloadWireBudget,
  type PullResult,
  type PushChange,
  type RemoteChange,
  type SnapshotResult
} from '../ports/cloud.ts'
import type { OpenBatch, PendingChange, SyncStore } from '../ports/sync-store.ts'

export class SyncEngineError extends Error {
  readonly code: 'integrity' | 'gap' | 'unsupported'

  constructor(code: 'integrity' | 'gap' | 'unsupported', message: string) {
    super(message)
    this.name = 'SyncEngineError'
    this.code = code
  }
}

export interface PushReport {
  /** Device sequence of the batch that was sent; `0` when every pending change was too large. */
  batch: number
  accepted: number
  duplicates: number
  conflicts: number
  /** Conflicts resolved in favour of the account version. */
  resolvedRemote: number
  /** Conflicts deferred to the next push (local version rewritten with a newer base cursor). */
  deferredLocal: number
  /** Conflicts that the dataset's merge policy cannot resolve automatically. */
  unresolved: number
  /** Pending changes that hit the attempt cap and are no longer sent automatically. */
  stalled: number
  /**
   * Subset of {@link stalled}: changes whose payload can never fit the account server's per-change
   * wire cap, even after wire compression. Reported so the UI can explain them instead of showing a
   * generic "stuck" count.
   */
  stalledTooLarge: number
}

export interface PullReport {
  applied: number
  snapshots: number
  cursor: number
  /**
   * Remote changes that were older (by HLC) than a local edit still waiting to be pushed, so the
   * local row was kept and the edit is pushed with a rebased base cursor instead.
   */
  supersededByLocal: number
}

export interface SyncReport {
  pull: PullReport
  push: PushReport | null
}

export interface SyncEngineOptions {
  transport: CloudTransport
  store: SyncStore
  deviceId: string
  /** Datasets the user has enabled for sync. */
  scope: () => readonly DatasetId[] | Promise<readonly DatasetId[]>
  /** Shared with the domain write path so local edits observe remote time. */
  clock?: HlcClock
  pushBatchSize?: number
  pullPageSize?: number
  maxPullPages?: number
  maxConflictAttempts?: number
}

function verifyRemote(change: RemoteChange): void {
  if (hashPayload(change.payload) !== change.payloadHash) {
    throw new SyncEngineError(
      'integrity',
      `Payload hash mismatch for ${change.dataset}/${change.entityId} at seq ${change.seq}`
    )
  }
}

function verifySnapshot(snapshot: SnapshotResult, cursor: number): void {
  if (snapshot.cursor < cursor) {
    throw new SyncEngineError(
      'integrity',
      `Snapshot cursor ${snapshot.cursor} is older than the applied cursor ${cursor}`
    )
  }
  for (const [dataset, entities] of Object.entries(snapshot.entities)) {
    for (const entity of entities) {
      try {
        verifyRemote(entity)
      } catch (error) {
        throw new SyncEngineError(
          'integrity',
          `Snapshot ${dataset} is corrupt: ${(error as Error).message}`
        )
      }
    }
  }
}

function toPushChange(change: PendingChange): PushChange {
  return {
    opId: change.opId,
    dataset: change.dataset,
    entityId: change.entityId,
    op: change.op,
    baseCursor: change.baseCursor,
    hlc: change.hlc,
    payload: change.payload,
    payloadHash: change.payloadHash
  }
}

export class SyncEngine {
  private readonly transport: CloudTransport
  private readonly store: SyncStore
  private readonly deviceId: string
  private readonly scope: SyncEngineOptions['scope']
  private readonly clock: HlcClock | undefined
  private readonly pushBatchSize: number
  private readonly pullPageSize: number
  private readonly maxPullPages: number
  private readonly maxConflictAttempts: number
  /** Serialises every public operation: overlapping runs would duplicate device sequences. */
  private tail: Promise<unknown> = Promise.resolve()

  constructor(options: SyncEngineOptions) {
    this.transport = options.transport
    this.store = options.store
    this.deviceId = options.deviceId
    this.scope = options.scope
    this.clock = options.clock
    this.pushBatchSize = options.pushBatchSize ?? 200
    this.pullPageSize = options.pullPageSize ?? 200
    this.maxPullPages = options.maxPullPages ?? 500
    this.maxConflictAttempts = options.maxConflictAttempts ?? 5
  }

  private withLock<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.tail.then(operation, operation)
    this.tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async pullOnce(): Promise<PullReport> {
    return this.withLock(() => this.pullInternal())
  }

  async pushOnce(): Promise<PushReport | null> {
    return this.withLock(() => this.pushInternal())
  }

  /** One full cycle: pull first so pushed changes are based on the freshest account state. */
  async syncOnce(): Promise<SyncReport> {
    return this.withLock(async () => {
      const pull = await this.pullInternal()
      const push = await this.pushInternal()
      return { pull, push }
    })
  }

  /** Clears sync progress; the next pull rebuilds the enabled datasets from a snapshot. */
  async resetSync(): Promise<void> {
    await this.withLock(() => this.store.resetSync())
  }

  private observe(change: RemoteChange): void {
    if (!this.clock) return
    const hlc = decodeHlc(change.hlc)
    if (hlc) this.clock.observe(hlc)
  }

  /**
   * Drops pulled changes that a newer *local pending* edit supersedes.
   *
   * The account stream is account-global, so a device also receives the changes it pushed itself
   * (and, on a conflict retry, the older account version of an entity). Applying those blindly would
   * let an older payload overwrite a local edit that is newer by HLC but not pushed yet. Last-writer
   * -wins is decided by HLC, so the local pending edit wins and is pushed with a rebased base
   * cursor; the remote change is simply skipped (the cursor still advances).
   */
  private async filterSupersededByLocal(
    changes: readonly RemoteChange[]
  ): Promise<readonly RemoteChange[]> {
    if (changes.length === 0) return changes
    const pending = await this.store.pendingHlcs(
      changes.map((change) => ({ dataset: change.dataset, entityId: change.entityId }))
    )
    if (pending.size === 0) return changes
    return changes.filter((change) => {
      const local = pending.get(pendingEntityKey(change))
      if (local === undefined) return true
      const localHlc = decodeHlc(local)
      const remoteHlc = decodeHlc(change.hlc)
      if (!localHlc || !remoteHlc) return true
      return compareHlc(localHlc, remoteHlc) <= 0
    })
  }

  private async pullInternal(): Promise<PullReport> {
    const datasets = [...(await this.scope())]
    if (datasets.length === 0) {
      return {
        applied: 0,
        snapshots: 0,
        cursor: (await this.store.readState()).cursor,
        supersededByLocal: 0
      }
    }
    const enabled = new Set<string>(datasets)

    let { cursor } = await this.store.readState()
    let applied = 0
    let supersededByLocal = 0

    for (let page = 0; page < this.maxPullPages; page += 1) {
      const result: PullResult = await this.transport.pull({
        cursor,
        limit: this.pullPageSize
      })

      if (result.minCursor > cursor + 1) {
        const snapshot = await this.transport.snapshot({ datasets })
        verifySnapshot(snapshot, cursor)
        for (const entities of Object.values(snapshot.entities)) {
          for (const entity of entities) this.observe(entity)
        }
        await this.store.applySnapshot(snapshot, datasets)
        return {
          applied:
            applied + Object.values(snapshot.entities).reduce((sum, list) => sum + list.length, 0),
          snapshots: 1,
          cursor: snapshot.cursor,
          supersededByLocal
        }
      }

      if (result.changes.length === 0) {
        if (result.cursor !== cursor) {
          throw new SyncEngineError(
            'integrity',
            `Empty pull page advanced the cursor from ${cursor} to ${result.cursor}`
          )
        }
        return { applied, snapshots: 0, cursor, supersededByLocal }
      }

      const first = result.changes[0].seq
      if (first !== cursor + 1) {
        throw new SyncEngineError('gap', `Pull started at seq ${first}, expected ${cursor + 1}`)
      }
      let previous = first - 1
      for (const change of result.changes) {
        if (change.seq !== previous + 1) {
          throw new SyncEngineError('gap', `Pull page is not contiguous at seq ${change.seq}`)
        }
        verifyRemote(change)
        previous = change.seq
      }
      if (result.cursor !== previous) {
        throw new SyncEngineError(
          'integrity',
          `Pull cursor ${result.cursor} does not match the last applied seq ${previous}`
        )
      }

      for (const change of result.changes) this.observe(change)
      // Out-of-scope changes still advance the cursor (the stream is global and dense); their
      // datasets are rebuilt from a snapshot if the user enables them later, which is why changing
      // the scope must call `resetSync()` first.
      const applicable = result.changes.filter((change) => enabled.has(change.dataset))
      // A device can be handed back its own unpushed edit's older version (or another device's
      // stale write) in the same page. LWW is decided by HLC, not arrival order, so a remote change
      // older than a local pending edit must not overwrite the local row: that edit is the newer
      // writer and is pushed below with a rebased base cursor.
      const kept = await this.filterSupersededByLocal(applicable)
      applied += kept.length
      supersededByLocal += applicable.length - kept.length
      await this.store.applyRemote(kept, result.cursor)
      cursor = result.cursor
      if (!result.hasMore) return { applied, snapshots: 0, cursor, supersededByLocal }
      if (page === this.maxPullPages - 1) {
        throw new SyncEngineError('integrity', 'Pull did not finish within the page limit')
      }
    }
    return { applied, snapshots: 0, cursor, supersededByLocal }
  }

  private async pushInternal(): Promise<PushReport | null> {
    const datasets = [...(await this.scope())]
    if (datasets.length === 0) return null
    const maxAttempts = this.maxConflictAttempts
    let stalledThisCycle = false

    let open = await this.store.readOpenBatch()
    if (open) {
      // A batch persisted by an older build (or before a payload became unsendable) is replayed
      // verbatim, so it must be preflighted too: a change that can never fit the server cap would
      // otherwise wedge the outbox forever with a non-retryable `413`.
      const oversized = this.oversizedChanges(open.changes)
      if (oversized.length > 0) {
        await this.store.discardOpenBatch(
          oversized.map((change) => change.opId),
          'payload-too-large',
          maxAttempts
        )
        stalledThisCycle = true
        open = null
      }
    }

    if (!open) {
      let pending: PendingChange[] = await this.store.listPending(
        this.pushBatchSize,
        datasets,
        maxAttempts
      )
      if (pending.length === 0) {
        return stalledThisCycle ? this.stalledReport(datasets) : null
      }
      const budget = this.transport.payloadBudget?.()
      if (budget) {
        const oversized = pending.filter(
          (change) => budget.wirePayloadBytes(change.payload) > budget.maxPayloadBytes
        )
        if (oversized.length > 0) {
          // The payload can never be sent: pin it as stalled (reusing the attempts cap) with the
          // reason recorded, so it is reported instead of failing the whole batch forever.
          await this.store.stallChanges(
            oversized.map((change) => change.opId),
            'payload-too-large',
            maxAttempts
          )
          stalledThisCycle = true
          const stalled = new Set(oversized.map((change) => change.opId))
          pending = pending.filter((change) => !stalled.has(change.opId))
        }
        // Keep one request below the transport's batch budget; the remainder goes out next cycle.
        pending = this.fitBatch(pending, budget)
      }
      if (pending.length === 0) return this.stalledReport(datasets)
      const state = await this.store.readState()
      open = {
        deviceSeq: state.deviceSeq + 1,
        changes: pending.map(toPushChange)
      }
      await this.store.beginBatch(open)
    }

    const batch: OpenBatch = open
    const result = await this.transport.push({
      deviceId: this.deviceId,
      deviceSeq: batch.deviceSeq,
      changes: batch.changes
    })

    const byOp = new Map(batch.changes.map((change) => [change.opId, change]))
    const acked = [...result.acked, ...result.duplicates]
    for (const opId of acked) {
      if (result.conflicts.some((conflict) => conflict.opId === opId)) {
        throw new SyncEngineError('integrity', `Change ${opId} was both accepted and conflicted`)
      }
    }

    const requeued: string[] = []
    let resolvedRemote = 0
    let deferredLocal = 0
    let unresolved = 0

    for (const conflict of result.conflicts) {
      const local = byOp.get(conflict.opId)
      if (!local) {
        throw new SyncEngineError('integrity', `Conflict for unknown change ${conflict.opId}`)
      }
      if (conflict.dataset !== local.dataset || conflict.entityId !== local.entityId) {
        throw new SyncEngineError('integrity', `Conflict ${conflict.opId} names a different entity`)
      }
      verifyRemote(conflict.remote)
      this.observe(conflict.remote)
      const policy = getDataset(conflict.dataset)?.merge
      if (policy !== 'lww-hlc') {
        unresolved += 1
        requeued.push(conflict.opId)
        continue
      }
      const localHlc = decodeHlc(local.hlc)
      const remoteHlc = decodeHlc(conflict.remote.hlc)
      if (!localHlc || !remoteHlc) {
        throw new SyncEngineError('integrity', `Unparsable HLC in conflict ${conflict.opId}`)
      }
      if (compareHlc(remoteHlc, localHlc) >= 0) {
        await this.store.applyRemote([conflict.remote], (await this.store.readState()).cursor)
        acked.push(conflict.opId)
        resolvedRemote += 1
      } else {
        await this.store.setBaseCursor([conflict.opId], conflict.remote.seq)
        requeued.push(conflict.opId)
        deferredLocal += 1
      }
    }

    await this.store.completeBatch({ deviceSeq: batch.deviceSeq, acked, requeued })

    return {
      batch: batch.deviceSeq,
      accepted: result.acked.length,
      duplicates: result.duplicates.length,
      conflicts: result.conflicts.length,
      resolvedRemote,
      deferredLocal,
      unresolved,
      stalled: await this.store.countStalled(datasets, maxAttempts),
      stalledTooLarge: await this.store.countStalledTooLarge(datasets, maxAttempts)
    }
  }

  /**
   * Changes of one batch whose sealed wire payload exceeds the transport's per-change cap.
   *
   * Empty when the transport reports no budget (a plain in-memory account cannot tell), which keeps
   * the engine's behaviour unchanged for transports that do not implement the contract.
   */
  private oversizedChanges(changes: readonly PushChange[]): PushChange[] {
    const budget = this.transport.payloadBudget?.()
    if (!budget) return []
    return changes.filter(
      (change) => budget.wirePayloadBytes(change.payload) > budget.maxPayloadBytes
    )
  }

  /**
   * Oldest pending changes that fit one request.
   *
   * The first change is always kept (its per-payload fitness was already checked), so a single
   * oversized batch budget cannot starve the outbox; later changes wait for the next cycle.
   */
  private fitBatch(changes: readonly PendingChange[], budget: PayloadWireBudget): PendingChange[] {
    const kept: PendingChange[] = []
    let bytes = 0
    for (const change of changes) {
      const size = budget.wirePayloadBytes(change.payload)
      if (kept.length > 0 && bytes + size > budget.maxBatchBytes) break
      kept.push(change)
      bytes += size
    }
    return kept
  }

  /** Report for a push that only pinned stalled changes: nothing could be sent (`batch: 0`). */
  private async stalledReport(datasets: readonly DatasetId[]): Promise<PushReport> {
    return {
      batch: 0,
      accepted: 0,
      duplicates: 0,
      conflicts: 0,
      resolvedRemote: 0,
      deferredLocal: 0,
      unresolved: 0,
      stalled: await this.store.countStalled(datasets, this.maxConflictAttempts),
      stalledTooLarge: await this.store.countStalledTooLarge(datasets, this.maxConflictAttempts)
    }
  }
}

/** True when another pull/push cycle could make progress immediately (not a network backoff). */
export function isRetryableSyncError(error: unknown): boolean {
  // A gap or an integrity failure is a protocol bug, not a transient condition: retrying it in a
  // tight loop would spin forever. Only transport errors carry a retry decision.
  if (error instanceof CloudTransportError) return error.retryable
  return false
}
