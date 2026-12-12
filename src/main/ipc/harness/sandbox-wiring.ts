/**
 * Sandbox service wiring for the harness IPC domain.
 *
 * Extracted from `registerHarnessIpc` as the first P2 seam: the wiring only injects the real
 * paths of the bundled sandbox assets (Windows restricted-token runner, Linux Landlock launcher)
 * and logs the resolved backend. It has no dependency on the harness IPC handlers, so keeping it
 * in a separate module makes the registrar smaller and lets the sandbox setup be reasoned about
 * (and tested) on its own.
 */
import { app } from 'electron'
import { join } from 'path'
import logger from 'electron-log'
import { ensureExecutable, resolveSandboxAsset, sandboxService } from '../../sandbox/service'

/**
 * Configure the sandbox service with the paths of the bundled assets.
 *
 * Two candidates are supported by `resolveSandboxAsset`: `resources/sandbox` in the repository
 * during development, and `process.resourcesPath/sandbox` in a packaged build (electron-builder
 * `extraResources`; scripts cannot be spawned directly from the asar).
 */
export function configureHarnessSandbox(): void {
  const sandboxRoots = { devRoot: app.getAppPath(), resourcesPath: process.resourcesPath }
  const archDir =
    process.arch === 'x64'
      ? 'linux-x64'
      : process.arch === 'arm64'
        ? 'linux-arm64'
        : `linux-${process.arch}`
  const landlockLauncher =
    process.platform === 'linux'
      ? resolveSandboxAsset(join(archDir, 'ryten-landlock-launcher'), sandboxRoots)
      : undefined
  if (landlockLauncher) ensureExecutable(landlockLauncher)
  sandboxService.configure({
    nodePath: process.execPath,
    appRoot: app.getAppPath(),
    windowsRunnerPath:
      process.platform === 'win32'
        ? resolveSandboxAsset('win32-sandbox-runner.cjs', sandboxRoots)
        : undefined,
    landlockLauncherPath: landlockLauncher
  })
  const status = sandboxService.status()
  logger.info(
    `[Sandbox] Wiring complete backend=${status.backend ?? 'unavailable'} enforcement=${status.enforcement ?? '-'} ${status.reason ?? ''}`
  )
}
