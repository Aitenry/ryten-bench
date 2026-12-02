/**
 * Associated data (AAD) for an encrypted sync payload.
 *
 * The AAD is authenticated but not encrypted: it binds a ciphertext to the routing metadata the
 * account server stores and to the layout version of this binding. Opening an envelope with any
 * other combination fails authentication, so a server (or anyone able to rewrite the change
 * stream) cannot replay a valid payload under a different dataset, entity id or op.
 *
 * Layout (deterministic, versioned):
 *
 * ```
 * rytenbench/data-platform/sync-payload/v1:<canonical JSON of { dataset, entityId, op }>
 * ```
 *
 * The JSON is produced by the shared canonical encoder (sorted keys, defined escaping), so every
 * device derives byte-identical AAD and an entity id cannot inject a separator that collides with
 * another change's AAD. Bump {@link PAYLOAD_AAD_VERSION} when the layout changes: old envelopes
 * then fail closed instead of being reinterpreted.
 *
 * The same helper is used on push (seal) and on pull/snapshot/conflict (open); a change whose
 * metadata was altered after sealing therefore fails with a `server` transport error before it can
 * be applied.
 */
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'
import { canonicalJson } from '../../domain/change.ts'
import type { RemoteChangeOp } from '../../ports/cloud.ts'

/** Version of the AAD layout. Part of the authenticated bytes, so a bump fails old envelopes. */
export const PAYLOAD_AAD_VERSION = 1

/** Domain separator: keeps payload AAD distinct from any other vault AAD (backups, containers). */
const PAYLOAD_AAD_DOMAIN = 'rytenbench/data-platform/sync-payload'

/** The routing metadata a sync payload envelope is bound to. */
export interface PayloadAadFields {
  readonly dataset: DatasetId
  readonly entityId: string
  readonly op: RemoteChangeOp
}

/** Builds the AAD string for one change; see the module comment for the exact layout. */
export function payloadAad(fields: PayloadAadFields): string {
  const metadata = canonicalJson({
    dataset: fields.dataset,
    entityId: fields.entityId,
    op: fields.op
  })
  return `${PAYLOAD_AAD_DOMAIN}/v${PAYLOAD_AAD_VERSION}:${metadata}`
}
