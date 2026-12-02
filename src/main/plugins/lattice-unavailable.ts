import type { PluginLatticeApi } from './lattice-capability'

/**
 * Fallback `ctx.lattice` for a **pristine** build (and for the short startup window before the
 * connected seam binds the real capability).
 *
 * The capability object is supplied by the edition seam; when there is none, plugin code that
 * calls it must still get a readable error instead of a `TypeError` on `undefined`. The messages
 * contain no Lattice implementation detail — this module is tiny and edition-neutral.
 */
export function unavailableLatticeApi(pluginId: string): PluginLatticeApi {
  const fail = (): never => {
    throw new Error(
      `Plugin '${pluginId}' called ctx.lattice, but this build has no account / plugin-hub capability ` +
        '(pristine edition); use a connected build for that feature'
    )
  }
  return {
    session: fail,
    getAccessToken: async () => fail(),
    onSessionChanged: () => fail(),
    request: async <T>() => fail() as T
  }
}
