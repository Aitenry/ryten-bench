#!/usr/bin/env node
/**
 * Edition bundle scan — the tracked, CI-runnable half of `pnpm verify:editions`.
 *
 * The local `scripts/verify-edition-bundle.mjs` builds both editions through the local build
 * wrapper and then uses this module for the actual assertions, so the marker list, the
 * workshop-template masking and the pass/fail rules have exactly one definition. This file is
 * tracked, so CI can run the same verification on a fresh clone (the local scripts/ directory is
 * not tracked).
 *
 * Why a string scan: the edition seam promises that the unused edition's *code is not bundled*.
 * A marker that only exists behind a runtime dynamic import is still a seam failure, and a
 * string search catches it (comments/doc assets are masked explicitly below).
 *
 * Markers:
 * - `lattice:`        IPC channel prefix / plugin-center bridge
 * - `/v1/hub`         plugin hub REST path
 * - `LatticeProvider` renderer provider
 * - `lattice-session` plugin permission + session file name
 * - `lattice-sync`    sync cache file name
 * - `[BackupMaintenance]` / `[DataPlatformBackupMaintenance]`  connected-only backup subsystem
 *
 * Usage (CI / local):
 *   node .github/scripts/edition-bundle-scan.mjs --build
 *     Builds both editions (electron-vite, `RYTENBENCH_EDITION_CONFIG`), scans each `out/` and
 *     fails on a missing connected marker or a pristine leak.
 *   node .github/scripts/edition-bundle-scan.mjs --out <dir> --edition <connected|pristine>
 *     Scans an existing bundle (used by CI between two build steps and by the local script).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Lattice markers: the connected build must contain every one; a pristine build none. */
export const MARKERS = ['lattice:', '/v1/hub', 'LatticeProvider', 'lattice-session', 'lattice-sync']

/** Backup-subsystem markers: log tags (string literals) survive minification, unlike identifiers. */
export const BACKUP_MARKERS = ['[BackupMaintenance]', '[DataPlatformBackupMaintenance]']

/**
 * Bundle groups checked independently (a marker in another process must not mask a failure).
 * `maskWorkshopTemplates` relaxes the main bundle for the inlined plugin-author documentation.
 */
export const BUNDLE_GROUPS = [
  { name: 'main', path: 'main', maskWorkshopTemplates: true },
  { name: 'preload', path: 'preload' },
  { name: 'renderer', path: 'renderer' }
]

/** Config file that selects each edition (relative to the repository root). */
export const EDITION_CONFIG_FILES = {
  connected: 'rytenbench.config.json',
  pristine: 'rytenbench.pristine.config.json'
}

/** Recursively list the files of a directory ([] when it does not exist). */
function listFiles(dir) {
  if (!existsSync(dir)) return []
  const files = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) files.push(...listFiles(full))
    else files.push(full)
  }
  return files
}

/**
 * The plugin-workshop authoring templates are `?raw` assets: the full text of `template-files/**`
 * (including its plugin-author contract sheet) is inlined into the main bundle as documentation and
 * copied into generated plugin drafts. They describe every host capability — including the
 * connected edition's Lattice permissions — so their prose necessarily contains the marker words.
 *
 * They are documentation, not an executable module graph: a pristine build can run the workshop
 * without any Lattice code. The scan therefore masks only those generated regions (recognised by
 * the bundler's `//#region …template-files/…?raw` markers) and reports how many mentions were
 * ignored, instead of silently skipping the main bundle.
 */
export function maskWorkshopTemplateAssets(text) {
  const regionRe =
    /\/\/#region [^\n]*src\/main\/workshop\/template-files\/[^\n]*\?raw[^\n]*\n[\s\S]*?\/\/#endregion/g
  let masked = 0
  const maskedText = text.replace(regionRe, (region) => {
    for (const marker of MARKERS) {
      let index = region.indexOf(marker)
      while (index !== -1) {
        masked += 1
        index = region.indexOf(marker, index + marker.length)
      }
    }
    return ' '.repeat(region.length)
  })
  return { text: maskedText, masked }
}

/** Count marker occurrences in every text asset of one bundle group. */
function scanGroup(outDir, group) {
  const files = listFiles(join(outDir, group.path)).filter((file) =>
    /\.(?:js|mjs|cjs|css|html)$/i.test(file)
  )
  const counts = Object.fromEntries(MARKERS.map((marker) => [marker, 0]))
  const backupCounts = Object.fromEntries(BACKUP_MARKERS.map((marker) => [marker, 0]))
  let documentationMentions = 0
  for (const file of files) {
    let text
    try {
      text = readFileSync(file, 'utf-8')
    } catch {
      continue
    }
    if (group.maskWorkshopTemplates) {
      const masked = maskWorkshopTemplateAssets(text)
      text = masked.text
      documentationMentions += masked.masked
    }
    for (const marker of MARKERS) {
      let index = text.indexOf(marker)
      while (index !== -1) {
        counts[marker] += 1
        index = text.indexOf(marker, index + marker.length)
      }
    }
    for (const marker of BACKUP_MARKERS) {
      let index = text.indexOf(marker)
      while (index !== -1) {
        backupCounts[marker] += 1
        index = text.indexOf(marker, index + marker.length)
      }
    }
  }
  return { files: files.length, counts, backupCounts, documentationMentions }
}

/** Scan every bundle group of one `out/` directory. */
export function scanOutDir(outDir) {
  if (!existsSync(outDir)) {
    throw new Error(`bundle output directory does not exist: ${outDir}`)
  }
  const scans = {}
  for (const group of BUNDLE_GROUPS) scans[group.name] = scanGroup(outDir, group)
  return scans
}

/** Print the scan table for one edition (returns the scan results). */
export function reportEdition(edition, scans) {
  console.log(`\n── ${edition} bundle scan ──`)
  for (const group of BUNDLE_GROUPS) {
    const scan = scans[group.name]
    const found = MARKERS.filter((marker) => scan.counts[marker] > 0)
    const backupFound = BACKUP_MARKERS.filter((marker) => scan.backupCounts[marker] > 0)
    console.log(
      `  ${group.name.padEnd(9)} ${String(scan.files).padStart(3)} files · ` +
        (found.length > 0 ? `found: ${found.join(', ')}` : 'no cloud markers') +
        (backupFound.length > 0 ? ` · backup: ${backupFound.join(', ')}` : '') +
        (scan.documentationMentions > 0
          ? ` · ${scan.documentationMentions} workshop-template doc mention(s) ignored`
          : '')
    )
  }
  return scans
}

/**
 * Apply the edition rules to one or two scans.
 *
 * @param {{ connected?: ReturnType<typeof scanOutDir>, pristine?: ReturnType<typeof scanOutDir> }} results
 * @returns {string[]} error messages ([] = pass)
 */
export function evaluateEditions(results) {
  const errors = []
  if (results.connected) {
    const missing = MARKERS.filter(
      (marker) => !BUNDLE_GROUPS.some((group) => (results.connected[group.name]?.counts[marker] ?? 0) > 0)
    )
    if (missing.length > 0) {
      errors.push(`connected bundle is missing Lattice markers: ${missing.join(', ')}`)
    } else {
      console.log('\n✓ connected bundle contains every Lattice marker')
    }
    const missingBackup = BACKUP_MARKERS.filter(
      (marker) => (results.connected.main?.backupCounts[marker] ?? 0) === 0
    )
    if (missingBackup.length > 0) {
      errors.push(`connected main bundle is missing backup markers: ${missingBackup.join(', ')}`)
    } else {
      console.log('✓ connected main bundle contains the backup subsystem')
    }
  }
  if (results.pristine) {
    const leaks = []
    for (const group of BUNDLE_GROUPS) {
      for (const marker of MARKERS) {
        const count = results.pristine[group.name]?.counts[marker] ?? 0
        if (count > 0) leaks.push(`${group.name}: '${marker}' ×${count}`)
      }
      for (const marker of BACKUP_MARKERS) {
        const count = results.pristine[group.name]?.backupCounts[marker] ?? 0
        if (count > 0) leaks.push(`${group.name}: '${marker}' ×${count}`)
      }
    }
    if (leaks.length > 0) {
      errors.push(`pristine bundle still contains connected-only code:\n  ${leaks.join('\n  ')}`)
    } else {
      console.log('\n✓ pristine bundle contains none of the Lattice or backup markers')
    }
  }
  return errors
}

/** Build one edition with electron-vite into `out/` (same command the build scripts use). */
function buildEdition(edition, outDir) {
  const configFile = EDITION_CONFIG_FILES[edition]
  const configPath = join(ROOT, configFile)
  if (!existsSync(configPath)) {
    throw new Error(`edition configuration not found: ${configPath}`)
  }
  const bin = join(ROOT, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
  if (!existsSync(bin)) {
    throw new Error(`electron-vite is not installed (missing ${bin}); run pnpm install first`)
  }
  console.log(`\n── building '${edition}' from ${configFile} into ${outDir}`)
  const result = spawnSync(process.execPath, [bin, 'build'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, RYTENBENCH_EDITION_CONFIG: configFile }
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`the ${edition} build exited with ${result.status}`)
  }
}

/** CLI: `--build` (both editions) or `--out <dir> --edition <connected|pristine>`. */
function parseCli(argv) {
  const options = { build: false, outDir: join(ROOT, 'out'), editions: null }
  const editions = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--build') options.build = true
    else if (arg === '--out' && argv[index + 1]) options.outDir = resolve(argv[(index += 1)])
    else if (arg === '--edition' && argv[index + 1]) editions.push(argv[(index += 1)])
    else if (arg === '--connected') editions.push('connected')
    else if (arg === '--pristine') editions.push('pristine')
  }
  if (editions.length > 0) options.editions = editions
  return options
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (invokedDirectly) {
  const options = parseCli(process.argv.slice(2))
  const editions = options.editions ?? (options.build ? ['connected', 'pristine'] : null)
  if (!editions) {
    console.error(
      'usage: node .github/scripts/edition-bundle-scan.mjs --build | --out <dir> --edition <connected|pristine>'
    )
    process.exit(1)
  }
  const results = {}
  try {
    for (const edition of editions) {
      if (edition !== 'connected' && edition !== 'pristine') {
        throw new Error(`unknown edition '${edition}' (expected connected or pristine)`)
      }
      if (options.build) buildEdition(edition, options.outDir)
      results[edition] = reportEdition(edition, scanOutDir(options.outDir))
    }
  } catch (error) {
    console.error(`\nEdition bundle verification aborted: ${error.message}`)
    process.exit(1)
  }
  const errors = evaluateEditions(results)
  if (errors.length > 0) {
    console.error(`\n✗ ${errors.join('\n✗ ')}`)
    console.error('\nEdition bundle verification FAILED')
    process.exit(1)
  }
  console.log('\nEdition bundle verification passed')
}
