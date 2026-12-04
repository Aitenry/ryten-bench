/**
 * Connected-only wiring for account-side vault key escrow.
 *
 * The core escrow logic lives in the edition-independent layers:
 * - `data-platform/vault/key-escrow.ts` (the record format and crypto),
 * - `data-platform/vault/service.ts` (`exportMasterKeyForEscrow`, `adoptMasterKey`),
 * - `data-platform/ipc/service.ts` (`getVaultEscrowStatus`, `ensureAccountKey`,
 *   `restoreVaultFromAccount`).
 *
 * This module only supplies the one thing those layers must not import: the Lattice HTTP
 * transport. It is imported by `src/main/cloud/connected.ts` (the `@cloud` seam), so a pristine
 * build never traverses it and the escrow channels there answer `unsupported`.
 *
 * Two entry points:
 * - `installVaultEscrow()` registers the lazy transport provider the Data Platform service reads
 *   for the status/restore channels. This runs from `installCloud()`, before sign-in, so the
 *   provider resolves the transport on demand.
 * - `ensureAccountKeyAfterLogin(accountPassword)` is called by the account login handler while the
 *   plaintext password is still available (it is never persisted or logged). It creates, adopts or
 *   compares the account key record on every sign-in; see the function comment for the three cases.
 *   Failures are logged and swallowed: a failed key setup must never fail the sign-in.
 */
import logger from 'electron-log'
import { createLatticeDataTransport } from '../data-platform/adapters/cloud/lattice-transport.ts'
import type { CloudTransport } from '../data-platform/ports/cloud.ts'
import { setAccountKeyConflict } from '../data-platform/vault/account-key-state.ts'
import { getDataPlatformService, setVaultEscrowTransportProvider } from '../ipc/data-platform.ts'
import { isLatticeLoggedIn } from '../lattice/client.ts'

/**
 * One transport per process, built on first use. The Lattice client resolves the access token per
 * request, so the same instance keeps working across a token refresh, a logout (the provider reports
 * `null` while signed out) and the next sign-in. A failed construction is not cached.
 */
let transportPromise: Promise<CloudTransport> | null = null

function resolveTransport(): Promise<CloudTransport | null> {
  if (!isLatticeLoggedIn()) return Promise.resolve(null)
  if (transportPromise === null) {
    transportPromise = createLatticeDataTransport().catch((error: unknown) => {
      transportPromise = null
      throw error
    })
  }
  return transportPromise
}

/**
 * Registers the account transport used by the vault escrow channels. Idempotent; called once from
 * the connected `installCloud()`.
 */
export function installVaultEscrow(): void {
  setVaultEscrowTransportProvider({ get: resolveTransport })
}

/**
 * After a successful sign-in: make the account's escrow record and the local data key the same
 * identity (see `DataPlatformService.ensureAccountKey`).
 *
 * Unlike the old create-once flow this runs on every sign-in and covers all three cases: create the
 * record when the account has none (closing the "vault created after the last sign-in" data-loss
 * window), adopt the account key on a device that has none, and report a key conflict instead of
 * letting sync upload payloads under a different identity.
 *
 * Never throws: a failure must not fail the sign-in. The account password is only forwarded to the
 * service call and is never written anywhere.
 */
export async function ensureAccountKeyAfterLogin(accountPassword: string): Promise<void> {
  try {
    const result = await getDataPlatformService().ensureAccountKey(accountPassword)
    if (result.ok) {
      if (result.data.created) {
        logger.info('[VaultEscrow] Account key escrow record created for the signed-in account')
      } else if (result.data.adopted) {
        logger.info('[VaultEscrow] Adopted the account data key on this device')
      }
      setAccountKeyConflict(null)
      return
    }
    if (result.code === 'unsupported') return
    if (result.code === 'key-mismatch') {
      setAccountKeyConflict(result.message)
      logger.warn(`[VaultEscrow] Data key conflict with the account: ${result.message}`)
      return
    }
    logger.warn(
      `[VaultEscrow] Account key setup after sign-in failed (${result.code}): ${result.message}`
    )
  } catch (error) {
    logger.warn('[VaultEscrow] Account key setup after sign-in failed:', error)
  }
}
