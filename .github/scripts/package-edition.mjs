#!/usr/bin/env node
/**
 * Build and package one edition for one platform (release pipeline).
 *
 * The edition is chosen by the configuration file — `rytenbench.config.json` (connected) or
 * `rytenbench.pristine.config.json` (pristine), exactly like `pnpm build:connected` /
 * `pnpm build:pristine`. The edition is a compile-time constant, so the app is rebuilt for each
 * one; the release workflow packages both editions of the same version.
 *
 * Everything that differs between the editions is passed as an electron-builder config override,
 * so `electron-builder.yml` stays the single source of truth for the rest of the pack:
 *
 * - `directories.output` → `dist/<edition>/`: both editions of a release coexist, and neither can
 *   inherit a stale manifest from the other;
 * - `publish.channel` → `latest` (connected) / `pristine` (pristine). electron-builder names the
 *   update metadata after the channel (`latest*.yml` / `pristine*.yml`), which is the file the app
 *   reads — see `UPDATE_CHANNEL_BY_EDITION` in `src/main/update/sources.ts`;
 * - artifact names carry the edition, because both installers are attached to one release tag;
 * - `electronDist` points at a staged Electron copy on Windows only (electron-builder deletes
 *   `default_app.asar` from the output, which intermittently fails while a virus scanner holds the
 *   freshly written file).
 *
 * After packing, the metadata is stamped with the edition and the packaged app.asar's SHA-256, so
 * `src/main/update/service.ts` can refuse a manifest of the other edition.
 *
 * Usage:
 *   node .github/scripts/package-edition.mjs <connected|pristine> --platform <windows|macos|linux>
 *        [--dir] [--output <dir>]
 *   `--dir` stops after the unpacked app (fast smoke check, no installer and no metadata).
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stampManifests } from './stamp-update-content-hash.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Configuration file that selects each edition (relative to the repository root). */
export const EDITION_CONFIG_FILES = {
  connected: 'rytenbench.config.json',
  pristine: 'rytenbench.pristine.config.json'
}

/** Update metadata channel per edition; the app reads the same names at runtime. */
export const EDITION_CHANNELS = {
  connected: 'latest',
  pristine: 'pristine'
}

/** electron-builder arguments per release platform. */
const PLATFORMS = {
  windows: { args: ['--win', 'nsis'], stageElectron: true },
  macos: { args: ['--mac', 'dmg', 'zip'], stageElectron: false },
  linux: { args: ['--linux', 'AppImage', 'deb'], stageElectron: false }
}

const ELECTRON_DIST = join(ROOT, 'node_modules', 'electron', 'dist')
const STAGED_ELECTRON = join(ROOT, 'dist', '.electron-dist')

/** Runs a child process and throws with its exit code, so CI logs show which step failed. */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with ${result.status}`)
  }
}

/** Rebuilds `out/` for one edition; `RYTENBENCH_EDITION_CONFIG` is what electron-vite reads. */
function buildEdition(edition) {
  const configFile = EDITION_CONFIG_FILES[edition]
  const configPath = join(ROOT, configFile)
  if (!existsSync(configPath)) {
    throw new Error(`edition configuration not found: ${configPath}`)
  }
  const bin = join(ROOT, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
  if (!existsSync(bin)) {
    throw new Error(`electron-vite is not installed (missing ${bin}); run pnpm install first`)
  }
  console.log(`\n[package] building '${edition}' from ${configFile}`)
  run(process.execPath, [bin, 'build'], {
    env: { ...process.env, RYTENBENCH_EDITION_CONFIG: configFile }
  })
}

/** Copies Electron once and drops the placeholder app (see the file header). */
function stageElectron() {
  if (existsSync(join(STAGED_ELECTRON, 'electron.exe'))) return STAGED_ELECTRON
  console.log('[package] staging the Electron distribution for offline packaging')
  rmSync(STAGED_ELECTRON, { recursive: true, force: true })
  cpSync(ELECTRON_DIST, STAGED_ELECTRON, { recursive: true })
  rmSync(join(STAGED_ELECTRON, 'resources', 'default_app.asar'), { force: true })
  return STAGED_ELECTRON
}

/** Artifact name templates: edition-suffixed so both installers fit one release tag. */
function artifactNames(edition) {
  const productName = `RytenBench-\${version}-${edition}`
  return {
    nsis: `${productName}-setup.\${ext}`,
    dmg: `${productName}-\${arch}.\${ext}`,
    mac: `${productName}-\${arch}.\${ext}`,
    appImage: `${productName}-\${arch}.\${ext}`,
    deb: `ryten-bench_\${version}_\${arch}-${edition}.\${ext}`
  }
}

/** Removes a previous run's output; a locked directory is reported but not fatal. */
function cleanOutput(outDir) {
  try {
    rmSync(outDir, { recursive: true, force: true })
  } catch (error) {
    console.warn(`[package] cannot clean ${outDir} (${error.code ?? error.message}); packing into it anyway`)
  }
  mkdirSync(outDir, { recursive: true })
}

/**
 * Builds and packs one edition, then stamps its metadata.
 *
 * Returns the absolute output directory.
 */
export async function packageEdition({ edition, platform, dirOnly = false, outputDir = null }) {
  if (!Object.hasOwn(EDITION_CONFIG_FILES, edition ?? '')) {
    throw new Error(`unknown edition '${edition}' (expected connected or pristine)`)
  }
  const target = PLATFORMS[platform]
  if (!target) {
    throw new Error(
      `unknown platform '${platform}' (expected ${Object.keys(PLATFORMS).join(' / ')})`
    )
  }

  buildEdition(edition)

  const outDir = resolve(ROOT, outputDir ?? join('dist', edition))
  cleanOutput(outDir)
  const relativeOutput = relative(ROOT, outDir).replaceAll('\\', '/')

  const channel = EDITION_CHANNELS[edition]
  const names = artifactNames(edition)
  const electronDist = target.stageElectron ? stageElectron() : null
  const builderBin = join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
  if (!existsSync(builderBin)) {
    throw new Error(`electron-builder is not installed (missing ${builderBin})`)
  }

  const args = [
    builderBin,
    ...target.args,
    '--publish',
    'never',
    '--config',
    'electron-builder.yml',
    `--config.directories.output=${relativeOutput}`,
    // `publish.channel` is what names the metadata file (`latest*.yml` / `pristine*.yml`); there is
    // no top-level `channel` option in electron-builder 26, the schema rejects it.
    `--config.publish.channel=${channel}`,
    `--config.nsis.artifactName=${names.nsis}`,
    `--config.dmg.artifactName=${names.dmg}`,
    `--config.mac.artifactName=${names.mac}`,
    `--config.appImage.artifactName=${names.appImage}`,
    `--config.deb.artifactName=${names.deb}`,
    ...(electronDist ? [`--config.electronDist=${relative(ROOT, electronDist).replaceAll('\\', '/')}`] : []),
    ...(dirOnly ? ['--dir'] : [])
  ]

  console.log(`\n[package] ${edition} / ${platform} → ${relativeOutput} (channel ${channel})`)
  run(process.execPath, args)

  if (!dirOnly) {
    await stampManifests({ distDir: relativeOutput, channel, edition })
  }
  console.log(`\n[package] '${edition}' ${platform} artifacts in ${relativeOutput}`)
  return outDir
}

function parseArgs(argv) {
  const options = { edition: argv[0], platform: 'windows', dirOnly: false, outputDir: null }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--platform' && argv[index + 1]) options.platform = argv[(index += 1)]
    else if (arg === '--output' && argv[index + 1]) options.outputDir = argv[(index += 1)]
    else if (arg === '--dir') options.dirOnly = true
  }
  return options
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (invokedDirectly) {
  const { edition, platform, dirOnly, outputDir } = parseArgs(process.argv.slice(2))
  packageEdition({ edition, platform, dirOnly, outputDir }).catch((error) => {
    console.error('[package] failed:', error)
    process.exitCode = 1
  })
}
