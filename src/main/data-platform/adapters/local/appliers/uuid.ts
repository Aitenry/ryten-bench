/**
 * Deterministic UUIDv5 helpers for datasets whose entity id is derived from content instead of
 * generated randomly (set members, content-addressed rows, per-event message ids).
 *
 * The namespaces are wire-contract constants: changing one re-keys every entity of the dataset, so
 * they must never be edited.
 */
import { createHash } from 'node:crypto'

/**
 * UUIDv5 (name-based, SHA-1) per RFC 4122. Mirrors the implementation embedded in
 * `appliers/document-links.ts`; new code shares this helper instead of duplicating it.
 */
export function uuidV5(namespaceUuid: string, name: string): string {
  const namespace = Buffer.from(namespaceUuid.replace(/-/g, ''), 'hex')
  const digest = createHash('sha1').update(namespace).update(name, 'utf8').digest()
  const bytes = Buffer.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x50 // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC 4122 variant
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
