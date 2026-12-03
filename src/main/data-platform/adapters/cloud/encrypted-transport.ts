/**
 * `CloudTransport` decorator that encrypts every sync payload end to end with the profile vault.
 *
 * Wire format (RFC §8.3, canonical doc: `docs/design/2026-12-data-platform-and-editions.md`):
 * - outbound: each `PushChange.payload` (the canonical payload string) is sealed into the vault's
 *   AEAD envelope (`v1.<nonce>.<ciphertext>`, see `vault/envelope.ts`) and `payloadHash` becomes
 *   the SHA-256 of that **envelope**, so both ends can integrity-check opaque bytes while the
 *   server never sees content;
 * - inbound: every pulled change, snapshot entity and conflict remote version is verified against
 *   its wire hash (over the ciphertext) first, then opened. The change is returned with `payload`
 *   = plaintext and `payloadHash` = SHA-256 of the plaintext, so the sync engine's existing
 *   `hashPayload(payload) === payloadHash` check keeps working unchanged;
 * - each envelope's AAD binds `dataset`, `entityId`, `op` and the AAD layout version
 *   (`payload-aad.ts`), so a ciphertext cannot be replayed under different routing metadata.
 *
 * Failure semantics: a tampered ciphertext, an AAD mismatch (altered dataset/entity/op) or a wire
 * hash mismatch is a non-retryable `CloudTransportError('server')` — malformed or unauthenticated
 * data must fail closed, never be applied. A locked vault surfaces as
 * `CloudTransportError('vault-locked')` from the cipher; the scheduler treats it as a pause (see
 * `sync-scheduler.ts`), not as a backoff-worthy failure. `capabilities()` is delegated untouched.
 * `forgetEntity()` carries only routing metadata (dataset + entity id) and no payload, so it is
 * passed straight through: there is nothing to seal and no ciphertext to authenticate.
 * `putKeyRecord()` / `getKeyRecord()` are passed through for the same reason: the vault key escrow
 * record is already authenticated ciphertext (it is wrapped under a key derived from the account
 * password), so a second envelope would add no security and would make the record unreadable to a
 * consumer that does not hold the sync vault key. `putBackup()` / `deleteBackup()` / `listBackups()`
 * are passed through too: they carry only metadata (dataset ids, entity counts, byte sizes) that the
 * platform console is meant to show — there is no payload and no ciphertext to seal or authenticate.
 *
 * The decorator never inspects or logs payload content, and the wrapped transport only ever sees
 * envelopes: no plaintext can appear in an outgoing request.
 */
import { hashPayload } from '../../domain/change.ts'
import {
  CloudTransportError,
  type BackupRegistration,
  type CloudCapabilities,
  type CloudTransport,
  type ForgetEntityRequest,
  type PullRequest,
  type PullResult,
  type PushChange,
  type PushRequest,
  type PushResult,
  type RemoteChange,
  type SnapshotRequest,
  type SnapshotResult
} from '../../ports/cloud.ts'
import type { PayloadCipher } from '../../ports/payload-cipher.ts'
import { payloadAad } from './payload-aad.ts'

export interface EncryptedCloudTransportOptions {
  /** The transport that actually talks to the account (Lattice in production, a fake in tests). */
  readonly inner: CloudTransport
  /** AEAD implementation used for every payload; production binds the profile vault. */
  readonly cipher: PayloadCipher
}

function describeChange(change: {
  readonly dataset: string
  readonly entityId: string
  readonly seq: number
}): string {
  return `${change.dataset}/${change.entityId} at seq ${change.seq}`
}

export class EncryptedCloudTransport implements CloudTransport {
  private readonly inner: CloudTransport
  private readonly cipher: PayloadCipher

  constructor(options: EncryptedCloudTransportOptions) {
    if (!options || typeof options.inner?.push !== 'function') {
      throw new TypeError('EncryptedCloudTransport requires an inner CloudTransport')
    }
    if (
      !options.cipher ||
      typeof options.cipher.seal !== 'function' ||
      typeof options.cipher.open !== 'function'
    ) {
      throw new TypeError('EncryptedCloudTransport requires a PayloadCipher')
    }
    this.inner = options.inner
    this.cipher = options.cipher
  }

  capabilities(): Promise<CloudCapabilities> {
    return this.inner.capabilities()
  }

  async push(request: PushRequest): Promise<PushResult> {
    // Seal every change before the request is built: the wrapped transport, the HTTP client and
    // the server only ever receive envelopes.
    const changes = request.changes.map((change) => this.sealChange(change))
    const result = await this.inner.push({
      deviceId: request.deviceId,
      deviceSeq: request.deviceSeq,
      changes
    })
    return {
      ...result,
      // The account's current version of a conflicted entity crossed the wire as ciphertext too.
      conflicts: result.conflicts.map((conflict) => ({
        ...conflict,
        remote: this.openChange(conflict.remote)
      }))
    }
  }

  async pull(request: PullRequest): Promise<PullResult> {
    const result = await this.inner.pull(request)
    return { ...result, changes: result.changes.map((change) => this.openChange(change)) }
  }

  async snapshot(request: SnapshotRequest): Promise<SnapshotResult> {
    const result = await this.inner.snapshot(request)
    const entities: Record<string, RemoteChange[]> = {}
    for (const [dataset, changes] of Object.entries(result.entities)) {
      entities[dataset] = changes.map((change) => this.openChange(change))
    }
    return { entities, cursor: result.cursor }
  }

  /**
   * Passes a forget request through unchanged: it carries only routing metadata (dataset + entity id)
   * and no payload, so there is nothing to seal and no server ciphertext to authenticate. The wrapped
   * transport is still the only one that talks to the account.
   */
  async forgetEntity(request: ForgetEntityRequest): Promise<void> {
    const forget = this.inner.forgetEntity
    if (typeof forget !== 'function') {
      throw new CloudTransportError(
        'unsupported',
        'The wrapped transport does not support per-entity forget'
      )
    }
    await forget.call(this.inner, request)
  }

  /**
   * Passes the vault key escrow record through unchanged: it is already encrypted under a key
   * derived from the account password (`vault/key-escrow.ts`), so there is no plaintext to seal.
   * The wrapped transport is still the only one that talks to the account.
   */
  async putKeyRecord(record: string): Promise<void> {
    const put = this.inner.putKeyRecord
    if (typeof put !== 'function') {
      throw new CloudTransportError(
        'unsupported',
        'The wrapped transport does not support the account key-record endpoint'
      )
    }
    await put.call(this.inner, record)
  }

  /** Passes the opaque key-record read through; a missing record stays `null`. */
  async getKeyRecord(): Promise<string | null> {
    const get = this.inner.getKeyRecord
    if (typeof get !== 'function') {
      throw new CloudTransportError(
        'unsupported',
        'The wrapped transport does not support the account key-record endpoint'
      )
    }
    return await get.call(this.inner)
  }

  /**
   * Passes a backup registration through unchanged: it is metadata only (counts, sizes, dataset
   * ids), so there is no payload to seal and nothing the server authenticates. The wrapped
   * transport is still the only one that talks to the account.
   */
  async putBackup(record: BackupRegistration): Promise<void> {
    const put = this.inner.putBackup
    if (typeof put !== 'function') {
      throw new CloudTransportError(
        'unsupported',
        'The wrapped transport does not support account backup registration'
      )
    }
    await put.call(this.inner, record)
  }

  /** Passes the registration removal through; a missing registration is already a success. */
  async deleteBackup(backupId: string): Promise<void> {
    const remove = this.inner.deleteBackup
    if (typeof remove !== 'function') {
      throw new CloudTransportError(
        'unsupported',
        'The wrapped transport does not support account backup registration'
      )
    }
    await remove.call(this.inner, backupId)
  }

  /** Passes the account's registered backup ids through unchanged (metadata, not payload). */
  async listBackups(): Promise<readonly string[]> {
    const list = this.inner.listBackups
    if (typeof list !== 'function') {
      throw new CloudTransportError(
        'unsupported',
        'The wrapped transport does not support account backup registration'
      )
    }
    return await list.call(this.inner)
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────────────

  /** Seals the plaintext payload and replaces the hash with one over the ciphertext envelope. */
  private sealChange(change: PushChange): PushChange {
    let envelope: string
    try {
      envelope = this.cipher.seal(change.payload, payloadAad(change))
    } catch (error) {
      // A locked vault is a precondition the scheduler pauses on; any other cipher failure is a
      // local bug/corruption and must not become a retry loop either.
      if (error instanceof CloudTransportError) throw error
      throw new CloudTransportError(
        'server',
        `Failed to encrypt the outgoing payload for ${change.dataset}/${change.entityId}`
      )
    }
    return { ...change, payload: envelope, payloadHash: hashPayload(envelope) }
  }

  /**
   * Verifies the wire hash over the ciphertext, authenticates and opens the envelope, and returns
   * the plaintext payload with a plaintext hash for the engine.
   */
  private openChange(change: RemoteChange): RemoteChange {
    // A server-side tombstone has no ciphertext: the account cannot encrypt anything (it holds no
    // key), so the "forget this entity" purge stores a delete with an empty payload. There is
    // nothing to authenticate and the applier only needs the op, so the empty payload is passed on
    // with the hash the engine expects for it.
    if (change.op === 'delete' && change.payload === '') {
      return { ...change, payload: '', payloadHash: hashPayload('') }
    }
    if (hashPayload(change.payload) !== change.payloadHash) {
      throw new CloudTransportError(
        'server',
        `Ciphertext hash mismatch for ${describeChange(change)}`
      )
    }
    let plaintext: string
    try {
      plaintext = this.cipher.open(change.payload, payloadAad(change))
    } catch (error) {
      // A locked vault keeps its dedicated code (scheduler pause); everything else — tampered
      // ciphertext, wrong AAD, malformed envelope — is non-retryable server-data corruption.
      if (error instanceof CloudTransportError) throw error
      throw new CloudTransportError(
        'server',
        `Payload authentication failed for ${describeChange(change)}`
      )
    }
    return { ...change, payload: plaintext, payloadHash: hashPayload(plaintext) }
  }
}
