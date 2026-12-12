/**
 * **Platform package asset names** (`asset_name` / `source.asset_name` on `POST /v1/hub/plugins`).
 *
 * Why this is a module: the client used to build the asset name as `<id>-<version>.zip` (and
 * `<id>-<version>-src.zip`). Semver build metadata is legal in a plugin version (the locally shared
 * contract and the platform's version grammar both accept `1.2.3+build.5`), but a `+` in
 * `asset_name` is rejected by the server with `422 FORMAT invalid asset_name` (measured against
 * lattice-dev on 2026-12-12, NEW-5). The failure was therefore a server error that replaced what
 * should have been a successful publish, and the message pointed at a field the caller never sees.
 *
 * The platform rule (measured): the name must be `[A-Za-z0-9._-]+.zip`. A plugin id under the
 * shared contract is already `[a-z0-9._-]+`, so only the version needs sanitizing (`+` and any
 * other non-`[A-Za-z0-9._-]` characters become `-`). The result is validated locally and the
 * caller throws a readable error instead of shipping a request the platform rejects.
 */

/** Platform asset name grammar (measured against lattice-dev 0.10.x on 2026-12-12) */
export const PACKAGE_ASSET_NAME_RE = /^[A-Za-z0-9._-]+\.zip$/

/** Conservative upper bound for a single archive file name */
const PACKAGE_ASSET_NAME_MAX_LENGTH = 255

/** Which archive of a plugin version an asset name describes */
export type PackageAssetKind = 'package' | 'source'

/** Replace characters the platform asset-name rule does not allow */
function sanitizeAssetSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '-')
}

/**
 * Build the platform asset name for one plugin version archive.
 *
 * @param pluginId validated plugin id (shared contract: safe as a path/asset segment)
 * @param version validated plugin version (strict semver; build metadata is allowed and sanitized)
 * @param kind `package` for the install package, `source` for the source package
 * @throws readable error when the sanitized name would still not satisfy the platform rule
 */
export function packageAssetName(
  pluginId: string,
  version: string,
  kind: PackageAssetKind = 'package'
): string {
  const name = `${sanitizeAssetSegment(pluginId)}-${sanitizeAssetSegment(version)}${
    kind === 'source' ? '-src' : ''
  }.zip`
  if (name.length > PACKAGE_ASSET_NAME_MAX_LENGTH) {
    throw new Error(
      `The plugin package asset name is too long (${name.length} > ${PACKAGE_ASSET_NAME_MAX_LENGTH}): shorten the plugin id or version`
    )
  }
  if (!PACKAGE_ASSET_NAME_RE.test(name)) {
    throw new Error(
      `The plugin package asset name '${name}' is not accepted by the platform (letters, digits, '.', '_', '-' and a '.zip' suffix): check the plugin id and version`
    )
  }
  return name
}
