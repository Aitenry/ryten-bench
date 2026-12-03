/**
 * The payload cipher port: the only thing the cloud transport decorator needs from the vault.
 *
 * `EncryptedCloudTransport` never touches key material. It seals every outgoing payload and opens
 * every incoming one through this tiny synchronous AEAD interface, so production can bind it to
 * the profile's unlocked `VaultService` (`vault/payload-cipher.ts`) while tests inject a fake.
 *
 * Contract:
 * - `seal` returns an opaque, self-describing envelope string that carries no plaintext;
 * - `open` authenticates `envelope` against `aad` and throws when it does not verify (tampered
 *   ciphertext, wrong AAD, wrong key). It must never return unauthenticated data;
 * - an unavailable key (locked/uninitialized vault) is reported as
 *   `CloudTransportError('vault-locked')`; the sync scheduler treats that code as a pause instead
 *   of a retryable failure. All other failures are reported as `CloudTransportError('server')`.
 */
export interface PayloadCipher {
  /** Encrypts `plaintext` and authenticates `aad`; returns the envelope string for the wire. */
  seal(plaintext: string, aad: string): string
  /** Decrypts and authenticates `envelope` for `aad`; throws when it does not verify. */
  open(envelope: string, aad: string): string
  /**
   * Byte length of the envelope string `seal(plaintext, aad)` would produce, **without** sealing.
   *
   * Only used by the transport's payload budget: the engine must know whether a change can fit the
   * server's per-payload cap before it prepares a batch. Optional so a simple test cipher can omit
   * it; without it the transport reports no budget and the engine simply sends the batch.
   */
  sealedBytes?(plaintext: string): number
}
