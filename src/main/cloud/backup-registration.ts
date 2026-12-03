/**
 * Connected-only wiring for account-side backup registration.
 *
 * The local backup store and the registration policy live in edition-independent layers:
 * - `data-platform/backup/**` (the encrypted local catalog and its manifest),
 * - `data-platform/ipc/service.ts` (`createBackup` / `deleteBackup` / `listBackups`, the
 *   `BackupAccountTransportProvider` port and the best-effort registration flow),
 * - `data-platform/adapters/cloud/lattice-transport.ts` (the `PUT/DELETE/GET /v1/data/backups`
 *   wire mapping).
 *
 * This module supplies the one thing those layers must not import: the Lattice HTTP transport. It is
 * imported by `src/main/cloud/connected.ts` (the `@cloud` seam), so a pristine build never traverses
 * it, registers no provider, and therefore makes no account call for backups.
 *
 * The registered record is metadata only (device id, timestamps, dataset ids, entity counts and
 * byte sizes): no entity ids, chunk hashes or payload bytes leave the machine, and no encryption
 * layer is involved because there is nothing secret-equivalent in it.
 */
import { createLatticeDataTransport } from '../data-platform/adapters/cloud/lattice-transport.ts'
import type { CloudTransport } from '../data-platform/ports/cloud.ts'
import { setBackupAccountTransportProvider } from '../ipc/data-platform.ts'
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
 * Registers the account transport used by the backup catalog's registration refresh. Idempotent;
 * called once from the connected `installCloud()`, before sign-in, so the provider resolves the
 * transport on demand.
 */
export function installBackupRegistration(): void {
  setBackupAccountTransportProvider({ get: resolveTransport })
}
