/**
 * Update-source abstraction.
 *
 * The update *engine* (download, checksum verification, installer hand-off) is electron-updater;
 * what changes when the app moves from GitHub Releases to Lattice is **where the update feed lives**.
 * An `UpdateSource` resolves that feed. The rest of the app (service, IPC, renderer) never imports
 * a concrete source.
 *
 * Lattice can expose the same electron-builder `latest.yml` layout at a generic URL initially.
 * Besides the standard installer fields, that manifest should carry `contentSha256` (SHA-256 of
 * the packaged app.asar) so same-version rebuilds can be detected as content updates. If it later
 * needs authentication or a different manifest, add a custom electron-updater provider and return
 * its `UpdateFeed` here — the service and the UI stay unchanged.
 */

import { BUILD_EDITION, type EditionName } from '../../shared/edition'

/**
 * Update manifest channel per edition.
 *
 * electron-builder names a release's update metadata after its publish channel: the default
 * channel writes `latest*.yml`, any other channel writes `<channel>*.yml`. Both manifests are
 * attached to the same GitHub release (same tag, same version) next to their own installer, so:
 *
 * - the connected edition keeps the historical `latest` channel, which also keeps installers
 *   released before the edition split on a working update path;
 * - the pristine edition reads `pristine*.yml`, so a pure build can never be replaced by a
 *   connected one (and vice versa) even though both share the app id and the install directory.
 *
 * The manifest also carries an `edition` field (written by `.github/scripts/package-edition.mjs`)
 * which the service checks on every check, so a mis-published feed fails closed instead of
 * silently swapping the edition.
 */
export const UPDATE_CHANNEL_BY_EDITION: Readonly<Record<EditionName, string>> = {
  connected: 'latest',
  pristine: 'pristine'
}

/** Manifest channel of the running edition. */
export function getUpdateChannel(edition: EditionName = BUILD_EDITION): string {
  return UPDATE_CHANNEL_BY_EDITION[edition]
}

/** Production feed identity: the release repository both editions update from. */
export const DEFAULT_GITHUB_OWNER = 'Aitenry'
export const DEFAULT_GITHUB_REPO = 'ryten-bench'

/** GitHub owner/repo names are path segments; keep them slug-shaped so the feed URL stays valid. */
const GITHUB_SLUG_PATTERN = /^[A-Za-z0-9_.-]+$/

/**
 * Validate the GitHub owner/repo the feed resolves to (override-friendly for forks/staging builds,
 * but the value still has to be a usable repository identity rather than an arbitrary URL path).
 */
export function validateGitHubSlug(value: unknown, field: 'owner' | 'repo'): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Update feed GitHub ${field} must be a non-empty string`)
  }
  const trimmed = value.trim()
  // "." / ".." are not repository names and would turn into path segments in the feed URL.
  if (trimmed === '.' || trimmed === '..' || trimmed.length > 100 || !GITHUB_SLUG_PATTERN.test(trimmed)) {
    throw new Error(
      `Update feed GitHub ${field} is not a valid repository ${field}: "${trimmed}" (letters, digits, ".", "_" and "-" only)`
    )
  }
  return trimmed
}

/**
 * Validate the Lattice update feed base URL (staging switch, env-only).
 *
 * The feed serves electron-updater manifests plus installers, so it has the same trust level as an
 * installer download: it must be HTTPS (no MITM substitution), must be an absolute base URL
 * without embedded credentials/query/fragment, and must not point at a specific manifest — the
 * generic provider appends the channel file, and that channel is derived from the running edition
 * (`latest*.yml` for connected, `pristine*.yml` for pristine), so a feed for the other edition
 * would be a misconfiguration that this check rejects.
 */
export function validateLatticeUpdateUrl(raw: unknown, edition: EditionName = BUILD_EDITION): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('RYTENBENCH_LATTICE_UPDATE_URL must be a non-empty URL')
  }
  const trimmed = raw.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`RYTENBENCH_LATTICE_UPDATE_URL is not a valid URL: "${trimmed}"`)
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(
      `RYTENBENCH_LATTICE_UPDATE_URL must use https (got "${parsed.protocol}"): an update feed over plaintext can be replaced in transit`
    )
  }
  if (parsed.username || parsed.password) {
    throw new Error('RYTENBENCH_LATTICE_UPDATE_URL must not embed credentials')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('RYTENBENCH_LATTICE_UPDATE_URL must be a base URL without query string or fragment')
  }
  const lastSegment = parsed.pathname.split('/').filter(Boolean).pop() ?? ''
  if (/^[a-z0-9-]+(-mac|-linux)?\.ya?ml$/i.test(lastSegment)) {
    throw new Error(
      `RYTENBENCH_LATTICE_UPDATE_URL must point at the feed directory, not at a manifest file ` +
        `(the running ${edition} edition reads "${getUpdateChannel(edition)}*.yml" from it)`
    )
  }
  return trimmed.replace(/\/+$/, '')
}

export type UpdateFeed =
  | {
      provider: 'github'
      owner: string
      repo: string
      private?: boolean
      token?: string
    }
  | {
      provider: 'generic'
      url: string
      channel?: string
      useMultipleRangeRequest?: boolean
      requestHeaders?: Record<string, string>
    }

export interface UpdateSource {
  /** Diagnostic id exposed in AppUpdateState.source. */
  readonly id: string
  /** Human-readable name (logs only; renderer copy is translated independently). */
  readonly label: string
  /** Update channel this edition reads its manifest from (see {@link UPDATE_CHANNEL_BY_EDITION}). */
  readonly channel: string
  readonly allowPrerelease?: boolean
  resolveFeed(): Promise<UpdateFeed>
}

/**
 * Current production source: GitHub Releases of this repository.
 *
 * electron-updater reads the release's `latest.yml` (generated by electron-builder), verifies the
 * installer's sha512, then downloads only the changed blocks when possible. The owner/repo can be
 * overridden for forks or staging builds without touching code.
 */
export class GitHubUpdateSource implements UpdateSource {
  readonly id = 'github'
  readonly label = 'GitHub Releases'
  readonly channel = getUpdateChannel()
  readonly allowPrerelease = false

  constructor(
    owner = process.env.RYTENBENCH_GITHUB_OWNER?.trim() || DEFAULT_GITHUB_OWNER,
    repo = process.env.RYTENBENCH_GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO
  ) {
    this.owner = validateGitHubSlug(owner, 'owner')
    this.repo = validateGitHubSlug(repo, 'repo')
  }

  private readonly owner: string
  private readonly repo: string

  async resolveFeed(): Promise<UpdateFeed> {
    return {
      provider: 'github',
      owner: this.owner,
      repo: this.repo
    }
  }
}

/**
 * Future Lattice source. It speaks the same channel layout as electron-updater's generic provider:
 * the base URL must serve `latest.yml` / `latest-mac.yml` / `latest-linux.yml` plus the installers.
 *
 * This class is already selectable for staging (`RYTENBENCH_UPDATE_SOURCE=lattice` +
 * `RYTENBENCH_LATTICE_UPDATE_URL=...`) so the switch can be tested before Lattice is live.
 */
export class LatticeUpdateSource implements UpdateSource {
  readonly id = 'lattice'
  readonly label = 'Lattice'
  readonly channel = getUpdateChannel()
  readonly allowPrerelease = false

  private readonly baseUrl: string
  private readonly requestHeaders?: Record<string, string>

  constructor(
    baseUrl: string,
    requestHeaders?: Record<string, string>,
    edition: EditionName = BUILD_EDITION
  ) {
    this.baseUrl = validateLatticeUpdateUrl(baseUrl, edition)
    this.requestHeaders = requestHeaders
  }

  async resolveFeed(): Promise<UpdateFeed> {
    return {
      provider: 'generic',
      url: this.baseUrl,
      useMultipleRangeRequest: false,
      requestHeaders: this.requestHeaders
    }
  }
}

/**
 * Pick the active update source once at service startup.
 *
 * The default stays GitHub. Lattice can be enabled by environment for staging; later this can read
 * a persisted setting / account-aware selection with no change to the rest of the feature.
 */
export function createUpdateSource(): UpdateSource {
  const requested = process.env.RYTENBENCH_UPDATE_SOURCE?.trim().toLowerCase()
  if (requested === 'lattice') {
    const baseUrl = process.env.RYTENBENCH_LATTICE_UPDATE_URL?.trim()
    if (!baseUrl) {
      throw new Error('RYTENBENCH_UPDATE_SOURCE=lattice requires RYTENBENCH_LATTICE_UPDATE_URL')
    }
    return new LatticeUpdateSource(baseUrl)
  }
  return new GitHubUpdateSource()
}
