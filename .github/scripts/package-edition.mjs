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
 *   node .github/scripts/package-edition.mjs <connected|pristine> [--platform <windows|macos|linux>]
 *        [--dir] [--output <dir>]
 *   `--dir` stops after the unpacked app (fast smoke check, no installer and no update metadata).
 *   `--platform` defaults to the host platform; `--output` overrides `dist/<edition>`.
 *
 * The packaging sequence is single-sourced as `PACKAGE_STEPS`: the sandbox assets are built first
 * (a packaged app without `resources/sandbox/` silently loses every sandbox-gated tool), then the
 * edition bundles, then electron-builder. The release workflow runs `pnpm build:sandbox` as an
 * early, separately visible step as well; that is idempotent and keeps a sandbox toolchain failure
 * out of the 90-minute packaging job.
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

/** Package phases, in execution order. The sandbox assets must exist before electron-builder copies
 * `resources/sandbox/` into the artifact; building them inside the packager keeps a local
 * `pnpm package:*` run from silently shipping an app without a working sandbox backend. */
export const PACKAGE_STEPS = Object.freeze(['sandbox', 'edition-build', 'electron-builder'])

/** electron-builder platform flags and release targets per platform. */
const PLATFORMS = {
  windows: { platformArgs: ['--win'], targets: ['nsis'], stageElectron: true },
  macos: { platformArgs: ['--mac'], targets: ['dmg', 'zip'], stageElectron: false },
  linux: { platformArgs: ['--linux'], targets: ['AppImage', 'deb'], stageElectron: false }
}

/** Node `process.platform` → electron-builder platform name. */
export const HOST_PLATFORM_BY_NODE = Object.freeze({
  win32: 'windows',
  darwin: 'macos',
  linux: 'linux'
})

/** Host platform for the local wrapper's default `--platform`. Throws on an unsupported host. */
export function platformForHost(nodePlatform = process.platform) {
  const platform = HOST_PLATFORM_BY_NODE[nodePlatform]
  if (!platform) {
    throw new Error(`unsupported host platform '${nodePlatform}' (expected win32, darwin or linux)`)
  }
  return platform
}

const ELECTRON_DIST = join(ROOT, 'node_modules', 'electron', 'dist')
const STAGED_ELECTRON = join(ROOT, 'dist', '.electron-dist')
const SANDBOX_BIN = join(ROOT, 'native', 'build-sandbox.mjs')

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

/**
 * Builds the sandbox assets into `resources/sandbox/` (the packaged artifact copies them via
 * electron-builder's `extraResources`).
 *
 * The release workflow also runs `pnpm build:sandbox` as a separate early step; this call keeps a
 * local `pnpm package:*` run honest on its own (INFRA-B-06), and is idempotent in CI.
 */
function buildSandboxAssets() {
  if (!existsSync(SANDBOX_BIN)) {
    throw new Error(`sandbox asset builder not found: ${SANDBOX_BIN}`)
  }
  console.log('\n[package] building sandbox assets (resources/sandbox)')
  run(process.execPath, [SANDBOX_BIN])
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
 * Resolve and validate everything a packaging run needs except the build itself.
 *
 * Exported so the local/tracked scripts share one interpretation of `--dir` / `--platform` /
 * `--output` and so `tests/tooling-contracts.test.mts` can assert the contract without building.
 */
export function planPackage({ edition, platform, dirOnly = false, outputDir = null }) {
  if (!Object.hasOwn(EDITION_CONFIG_FILES, edition ?? '')) {
    throw new Error(`unknown edition '${edition}' (expected connected or pristine)`)
  }
  const target = PLATFORMS[platform]
  if (!target) {
    throw new Error(
      `unknown platform '${platform}' (expected ${Object.keys(PLATFORMS).join(' / ')})`
    )
  }
  const outDir = resolve(ROOT, outputDir ?? join('dist', edition))
  return {
    edition,
    platform,
    dirOnly: dirOnly === true,
    target,
    outDir,
    relativeOutput: relative(ROOT, outDir).replaceAll('\\', '/'),
    channel: EDITION_CHANNELS[edition],
    names: artifactNames(edition)
  }
}

/**
 * electron-builder argument list.
 *
 * `--dir` must be passed **without** an explicit target list: electron-builder 26 treats an
 * explicit target (`--win nsis`) as authoritative and silently ignores `--dir`, which made the
 * documented "fast directory-only smoke build" spend two minutes producing a full NSIS installer
 * plus an unstamped update manifest (INFRA-B-09).
 */
export function builderArgs({ edition, platform, dirOnly = false, outputDir = null, electronDist = null }) {
  const plan = planPackage({ edition, platform, dirOnly, outputDir })
  const builderBin = join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
  return [
    builderBin,
    ...plan.target.platformArgs,
    ...(plan.dirOnly ? ['--dir'] : plan.target.targets),
    '--publish',
    'never',
    '--config',
    'electron-builder.yml',
    `--config.directories.output=${plan.relativeOutput}`,
    // `publish.channel` is what names the metadata file (`latest*.yml` / `pristine*.yml`); there is
    // no top-level `channel` option in electron-builder 26, the schema rejects it.
    `--config.publish.channel=${plan.channel}`,
    `--config.nsis.artifactName=${plan.names.nsis}`,
    `--config.dmg.artifactName=${plan.names.dmg}`,
    `--config.mac.artifactName=${plan.names.mac}`,
    `--config.appImage.artifactName=${plan.names.appImage}`,
    `--config.deb.artifactName=${plan.names.deb}`,
    ...(electronDist ? [`--config.electronDist=${electronDist}`] : [])
  ]
}

/**
 * Builds and packs one edition, then stamps its metadata.
 *
 * Returns the absolute output directory.
 */
export async function packageEdition({ edition, platform, dirOnly = false, outputDir = null }) {
  const plan = planPackage({ edition, platform, dirOnly, outputDir })
  const builderBin = join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
  if (!existsSync(builderBin)) {
    throw new Error(`electron-builder is not installed (missing ${builderBin}); run pnpm install first`)
  }

  for (const step of PACKAGE_STEPS) {
    if (step === 'sandbox') {
      buildSandboxAssets()
    } else if (step === 'edition-build') {
      buildEdition(edition)
    } else {
      cleanOutput(plan.outDir)
      const electronDist = plan.target.stageElectron ? stageElectron() : null
      console.log(`\n[package] ${edition} / ${platform} → ${plan.relativeOutput} (channel ${plan.channel}${plan.dirOnly ? ', dir only' : ''})`)
      run(
        process.execPath,
        builderArgs({
          edition,
          platform,
          dirOnly,
          outputDir,
          electronDist: electronDist ? relative(ROOT, electronDist).replaceAll('\\', '/') : null
        })
      )
      if (!plan.dirOnly) {
        await stampManifests({ distDir: plan.relativeOutput, channel: plan.channel, edition })
      }
    }
  }

  console.log(`\n[package] '${edition}' ${platform} artifacts in ${plan.relativeOutput}`)
  return plan.outDir
}

/** CLI options for `<edition> [--platform …] [--dir] [--output …]`. */
export function parseArgs(argv) {
  // The host default is computed lazily: an explicit `--platform` must also work on a host that
  // `platformForHost()` does not know (cross-packaging from an unusual OS).
  const options = { edition: argv[0], platform: null, dirOnly: false, outputDir: null }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--platform' && argv[index + 1]) options.platform = argv[(index += 1)]
    else if (arg === '--output' && argv[index + 1]) options.outputDir = argv[(index += 1)]
    else if (arg === '--dir') options.dirOnly = true
  }
  options.platform ??= platformForHost()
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
