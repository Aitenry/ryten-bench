/**
 * Launcher for `pnpm dev` / `pnpm start`.
 *
 * IDEs (VS Code, Cursor and anything that hosts an Electron-based terminal) export
 * `ELECTRON_RUN_AS_NODE=1` into their integrated terminals. A child `electron` process then starts
 * as a plain Node process, so `electron.app` is undefined and the main bundle crashes before the
 * first window with "Cannot read properties of undefined (reading 'isPackaged')".
 *
 * The flag is meant for the IDE's own extension host and must not leak into the app under
 * development, so this launcher removes it before spawning electron-vite. Using an explicit
 * launcher keeps the fix identical on every platform and for both dev and preview.
 */
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const mode = process.argv[2] === 'start' ? 'start' : 'dev'

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env,
      stdio: 'inherit',
      ...options
    })
    child.on('error', reject)
    child.on('exit', (code, signal) => {
      if (signal) {
        reject(new Error(`${command} exited via signal ${signal}`))
        return
      }
      if (code === 0) resolve()
      else reject(new Error(`${command} exited with code ${code}`))
    })
  })
}

const cli = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')

try {
  if (mode === 'dev') {
    // Build the sandbox runner from source before starting the dev server (same as before).
    await run(process.execPath, [join(root, 'native', 'build-sandbox.mjs')])
    await run(process.execPath, [cli, 'dev'])
  } else {
    await run(process.execPath, [cli, 'preview'])
  }
} catch (error) {
  console.error(`[dev] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
