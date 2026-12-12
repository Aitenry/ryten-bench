import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { loadEditionConfig } from './src/shared/edition/node'

/**
 * The edition is resolved once from `rytenbench.config.json` and injected as a literal into every
 * bundle. Keeping it a build-time constant is what lets the bundler drop the unused edition's
 * module graph (see `src/shared/edition/runtime.ts`).
 */
const edition = loadEditionConfig({ rootDir: process.cwd() })
for (const warning of edition.warnings) {
  console.warn(`[edition] ${warning}`)
}
console.log(`[edition] building "${edition.edition}" from ${edition.sourcePath ?? 'defaults'}`)
const editionDefine = {
  __RBT_EDITION__: JSON.stringify(edition.edition),
  // The connected build's default account endpoint (null when `cloud.baseUrl` is unset). Injected
  // as a literal so the runtime does not have to read the build config file.
  __RBT_CLOUD_BASE_URL__: JSON.stringify(edition.cloud.baseUrl)
}

/**
 * Edition seams: exactly one implementation per process is bundled. The connected and pristine
 * modules export the same contract (one `contract.ts` per process under `src/`), and both are
 * type-checked, so the two editions cannot drift apart silently.
 */
const cloudMainSeam = resolve('src/main/cloud/' + edition.edition)
const cloudPreloadSeam = resolve('src/preload/cloud/' + edition.edition)
const cloudUiSeam = resolve('src/renderer/src/cloud/' + edition.edition)

/**
 * Backup seam: the connected edition carries the encrypted store, the dataset adapters and the
 * maintenance job; a pristine build resolves to a stub, so none of those modules enters its bundle.
 */
const backupSeam = resolve('src/main/backup/' + edition.edition)

/**
 * Preload backup seam: the connected build exposes the `data-platform:backup:*` invoke wrappers,
 * a pristine build contributes nothing (so the method names stay out of its preload bundle).
 */
const backupPreloadSeam = resolve('src/preload/backup/' + edition.edition)

/**
 * System data panel: the connected edition keeps the four data views (overview / backups / sync /
 * vault), while a pristine build renders the vault alone. Selecting the file here keeps the
 * connected-only backup and sync views out of the pristine renderer graph entirely.
 */
const systemDataPanel = resolve(
  'src/renderer/src/components/system/settings/' +
    (edition.edition === 'pristine' ? 'PristineSystemDataSettings.tsx' : 'SystemDataSettings.tsx')
)

export default defineConfig({
  main: {
    define: editionDefine,
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@cloud': cloudMainSeam,
        '@backup': backupSeam,
        '@cloud-tools': resolve('src/main/cloud/tools-' + edition.edition)
      }
    },
    build: {
      // electron-vite v6: use build.externalizeDeps instead of the deprecated externalizeDepsPlugin
      externalizeDeps: true,
      // Electron's built-in unpatched fs module is not in node_modules; keep it as a runtime require.
      rolldownOptions: {
        external: ['original-fs']
      }
    }
  },
  preload: {
    define: editionDefine,
    resolve: {
      alias: {
        '@cloud-preload': cloudPreloadSeam,
        '@backup-preload': backupPreloadSeam
      }
    },
    build: {
      externalizeDeps: true
    }
  },
  renderer: {
    define: editionDefine,
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared'),
        '@cloud-ui': cloudUiSeam,
        '@system-data-settings': systemDataPanel
      }
    },
    plugins: [tailwindcss(), react()],
    server: {
      fs: {
        // Allow reading files under the repo root, avoiding regressions when the parent workspace changes
        allow: [resolve('.')]
      }
    },
    build: {
      rollupOptions: {
        input: {
          // Define multiple entry points
          main: resolve(__dirname, 'src/renderer/resource/index.html'),
          // Desktop pet: a separate transparent window (drawn procedurally, no sprite assets)
          pet: resolve(__dirname, 'src/renderer/resource/pet.html')
        }
      }
    }
  }
})
