/**
 * Process-wide vault runtime.
 *
 * `VaultService` holds exactly one piece of secret state: the master key while the profile vault
 * is unlocked. Two independently constructed services over the same directory would each hold
 * their own key buffer, so unlocking one would leave the other reporting `locked` — and the
 * process would have two different encryption identities.
 *
 * Both composition points therefore share this singleton:
 * - the Data Platform IPC service (`src/main/ipc/data-platform.ts`) exposes it to the renderer for
 *   vault unlock/status and the backup surface;
 * - the connected sync wiring (`src/main/cloud/data-platform-sync.ts`) binds it to the payload
 *   cipher used by `EncryptedCloudTransport`.
 *
 * The instance is keyed by the resolved vault directory, so a profile/userData switch (a different
 * directory) gets a fresh service instead of silently reusing the previous profile's key. The
 * on-disk format is unchanged: each instance is a plain `VaultService` over `<userData>/vault`.
 */
import { join, resolve } from 'node:path'
import { VaultService } from './service.ts'

/** Directory below the Electron `userData` root that stores `vault.json`. */
export const VAULT_DIR_NAME = 'vault'

let current: { readonly dir: string; readonly service: VaultService } | null = null

/**
 * Returns the one `VaultService` for `userDataDir`'s vault directory.
 *
 * Call this from composition roots only; feature code receives the instance through injection.
 */
export function getVaultService(userDataDir: string): VaultService {
  if (typeof userDataDir !== 'string' || userDataDir.length === 0) {
    throw new TypeError('getVaultService requires the userData directory')
  }
  const dir = resolve(join(userDataDir, VAULT_DIR_NAME))
  if (current !== null && current.dir === dir) return current.service
  const service = new VaultService({ vaultDir: dir })
  current = { dir, service }
  return service
}
