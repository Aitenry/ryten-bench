#!/usr/bin/env node
/**
 * Stamp electron-builder's update metadata with the packaged app's content hash and its edition.
 *
 * `contentSha256`: some fixes ship without a version bump. electron-updater compares semver and
 * would reject an equal version, so the app uses SHA-256 of the installed `app.asar` as a second
 * availability signal. The runtime computes the same hash from `app.getAppPath()`.
 *
 * `edition`: both editions share the app id, the install directory and the GitHub release, so the
 * manifest has to declare which build it carries. `src/main/update/service.ts` refuses a manifest
 * of the other edition, which is what stops a pristine install from being replaced by a connected
 * one (and vice versa). `package-edition.mjs` calls this with the edition it just packed, so the
 * field cannot drift from the installer next to it.
 *
 * This must run after electron-builder produced the platform package and its `<channel>*.yml`,
 * and before the artifacts are uploaded.
 *
 * Usage: `node .github/scripts/stamp-update-content-hash.mjs [--dist <dir>] [--channel <name>] [--edition <name>]`
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** electron-builder names the metadata after the publish channel: `latest.yml`, `pristine-mac.yml`, … */
function manifestMatcher(channel) {
  return new RegExp(`^${channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:-mac|-linux)?\\.yml$`)
}

async function findAppAsar(dir, depth = 0) {
  if (depth > 8) return []
  const found = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    // Skip huge package trees: only the packaged app's resources/app.asar is relevant.
    if (entry.name === 'node_modules' || entry.name === 'app.asar.unpacked') continue
    const full = join(dir, entry.name)
    if (entry.isFile() && entry.name === 'app.asar') {
      found.push(full)
    } else if (entry.isDirectory()) {
      found.push(...(await findAppAsar(full, depth + 1)))
    }
  }
  return found
}

function sha256File(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolveHash(hash.digest('hex')))
  })
}

/** Version of the app that was just packaged, from the stamped `package.json`. */
async function readPackageVersion() {
  const raw = await readFile(join(ROOT, 'package.json'), 'utf8')
  return JSON.parse(raw.replace(/^\uFEFF/, '')).version
}

/**
 * Stamps every manifest of `channel` under `distDir`.
 *
 * Throws when the directory holds no single app.asar, when no manifest of that channel exists, or
 * when a manifest's version does not match `package.json` (a stale output directory would
 * otherwise publish an installer and a manifest that disagree).
 */
export async function stampManifests({ distDir = 'dist', channel = 'latest', edition = null } = {}) {
  const absoluteDist = resolve(ROOT, distDir)
  const appAsars = await findAppAsar(absoluteDist)
  if (appAsars.length === 0) {
    throw new Error(`No packaged app.asar found under ${distDir}`)
  }

  const hashes = new Map()
  for (const file of appAsars) {
    hashes.set(file, await sha256File(file))
  }
  const unique = new Set(hashes.values())
  if (unique.size !== 1) {
    throw new Error(
      `Multiple app.asar content hashes were built; cannot stamp one manifest:\n${[...hashes]
        .map(([file, hash]) => `  ${hash}  ${file}`)
        .join('\n')}`
    )
  }
  const contentSha256 = [...unique][0]

  const matcher = manifestMatcher(channel)
  const manifests = (await readdir(absoluteDist)).filter((name) => matcher.test(name))
  if (manifests.length === 0) {
    throw new Error(`No ${channel}*.yml manifest found under ${distDir}`)
  }

  const version = await readPackageVersion()
  for (const name of manifests) {
    const file = join(absoluteDist, name)
    let text = await readFile(file, 'utf8')
    const versionMatch = /^version:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(text)
    if (versionMatch && versionMatch[1].trim() !== version) {
      throw new Error(
        `${name} declares version ${versionMatch[1].trim()} but package.json says ${version}; refusing to publish mismatched metadata`
      )
    }
    // Idempotent: overwrite existing stamps instead of appending duplicates.
    text = text.replace(/^contentSha256:.*\r?\n?/gm, '')
    text = text.replace(/^edition:.*\r?\n?/gm, '')
    if (!text.endsWith('\n')) text += '\n'
    if (edition) text += `edition: ${edition}\n`
    // Quote it: a purely numeric hexadecimal hash would otherwise be parsed as a YAML number and
    // lose precision / become a number instead of a string.
    text += `contentSha256: '${contentSha256}'\n`
    await writeFile(file, text, 'utf8')
    console.log(`[update] ${name}: edition=${edition ?? 'unset'} contentSha256=${contentSha256}`)
  }
}

function parseArgs(argv) {
  const options = { dist: 'dist', channel: 'latest', edition: null }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--dist' && argv[index + 1]) options.dist = argv[(index += 1)]
    else if (arg === '--channel' && argv[index + 1]) options.channel = argv[(index += 1)]
    else if (arg === '--edition' && argv[index + 1]) options.edition = argv[(index += 1)]
  }
  return options
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (invokedDirectly) {
  const { dist, channel, edition } = parseArgs(process.argv.slice(2))
  if (!edition) {
    // A manifest without an edition is rejected by every client, so refuse to write one.
    console.error(
      'usage: node .github/scripts/stamp-update-content-hash.mjs --edition <connected|pristine> [--dist <dir>] [--channel <name>]'
    )
    process.exitCode = 1
  } else {
    stampManifests({ distDir: dist, channel, edition }).catch((error) => {
      console.error('[update] Failed to stamp content hash:', error)
      process.exitCode = 1
    })
  }
}
