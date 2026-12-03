/**
 * Connected-only wiring for account-side vault key escrow.
 *
 * The core escrow logic lives in the edition-independent layers:
 * - `data-platform/vault/key-escrow.ts` (the record format and crypto),
 * - `data-platform/vault/service.ts` (`exportMasterKeyForEscrow`, `adoptMasterKey`),
 * - `data-platform/ipc/service.ts` (`getVaultEscrowStatus`, `publishVaultEscrow`,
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
 * - `escrowVaultKeyAfterLogin(accountPassword)` is called by the account login handler while the
 *   plaintext password is still available (it is never persisted or logged). It creates the
 *   account record once, if the vault is unlocked and no record exists yet. Failures are logged and
 *   swallowed: a failed escrow must never fail the sign-in.
 *
 * Second-machine limitation: the record can only be created when the vault is already unlocked at
 * sign-in. A user who creates the vault **after** signing in gets no record until the next sign-in;
 * creating one then would need the account password, which is deliberately not retained.
 */
import logger from 'electron-log'
import { createLatticeDataTransport } from '../data-platform/adapters/cloud/lattice-transport.ts'
import type { CloudTransport } from '../data-platform/ports/cloud.ts'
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
 * After a successful sign-in: escrow the vault master key under the account password, unless the
 * account already holds a record.
 *
 * A locked or uninitialized vault is the normal "nothing to escrow yet" case and stays quiet; a
 * real failure (network, unsupported server) is logged once at warning level. The password is only
 * forwarded to the service call and is never written anywhere.
 */
export async function escrowVaultKeyAfterLogin(accountPassword: string): Promise<void> {
  try {
    const result = await getDataPlatformService().publishVaultEscrow(accountPassword)
    if (result.ok) {
      if (result.data.created) {
        logger.info('[VaultEscrow] Vault key escrow record uploaded for the signed-in account')
      }
      return
    }
    if (result.code === 'vault-locked' || result.code === 'unsupported') return
    logger.warn(
      `[VaultEscrow] Vault key escrow after sign-in failed (${result.code}): ${result.message}`
    )
  } catch (error) {
    logger.warn('[VaultEscrow] Vault key escrow after sign-in failed:', error)
  }
}
