import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import eslintConfigPrettier from '@electron-toolkit/eslint-config-prettier'
import eslintPluginReact from 'eslint-plugin-react'
import eslintPluginReactHooks from 'eslint-plugin-react-hooks'
import eslintPluginReactRefresh from 'eslint-plugin-react-refresh'

export default defineConfig(
  // `.dsh-vision-toolkit` is the temporary output directory of the vision toolchain (already in .gitignore);
  // the node scripts inside are not project source, so linting them only produces unrelated errors.
  // `data/` is the runtime storage root the app creates under the install directory (memory / plugin source / skills), not project source:
  // plugin source and skill docs would be repeatedly flagged by prettier/eslint as project files, so they must be excluded.
  // `src/main/workshop/template-files/**` holds the **text assets** of draft templates (keeping the .ts/.tsx/.mjs/.md extensions);
  // they contain `${vars.*}` placeholders and are not parseable project source: linting / tsc would only report syntax errors.
  {
    ignores: [
      '**/node_modules',
      '**/dist',
      '**/dist-*',
      '**/out',
      '**/.tmp',
      '**/.tmp-*',
      '**/.dsh-vision-toolkit',
      'data/**',
      'src/main/workshop/template-files/**'
    ]
  },
  tseslint.configs.recommended,
  eslintPluginReact.configs.flat.recommended,
  eslintPluginReact.configs.flat['jsx-runtime'],
  {
    settings: {
      react: {
        version: 'detect'
      }
    }
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': eslintPluginReactHooks,
      'react-refresh': eslintPluginReactRefresh
    },
    rules: {
      ...eslintPluginReactHooks.configs.recommended.rules,
      ...eslintPluginReactRefresh.configs.vite.rules,
      'react-refresh/only-export-components': [
        'error',
        {
          allowConstantExport: true,
          // Provider/Context files also exporting hooks is an established pattern in this project (same as AudioContext):
          // these hooks are the context's main public API, and splitting them into files would only turn the context object into a third export.
          allowExportNames: [
            'useAudioState',
            'useAudioProgress',
            'useAudio',
            'usePluginHost',
            'usePlugins',
            'usePluginRoutes',
            'usePluginBadges',
            'usePluginSettingsSections',
            'usePluginProviders',
            // Design-system provider: the token hook, the `theme` facade and the root-class
            // installer are the provider's public API and must live next to it.
            'useToken',
            'theme',
            'installUiRootClass',
            'getDesignTokens',
            'buildAntdTheme'
          ]
        }
      ],
      'react/prop-types': 'off'
    }
  },
  {
    // Edition seam modules (selected by the `@cloud` / `@cloud-ui` aliases) are swapped whole at
    // build time and are never hot-reloaded, so the component-only export rule does not apply: the
    // seam contract requires plain values (routes, i18n bundles, tool builders) next to the
    // components, and the pristine seam is deliberately a set of no-ops.
    files: ['src/main/cloud/**/*.ts', 'src/renderer/src/cloud/**/*.tsx'],
    rules: {
      'react-refresh/only-export-components': 'off',
      '@typescript-eslint/no-empty-function': 'off'
    }
  },
  {
    // Plain JS scripts run directly by node: scripts/ holds build helpers, tests/manual/ holds
    // offline verification scripts (verify-*.mjs / sim-render-cost.mjs etc., that directory is not tracked), examples/ holds
    // external plugin examples (built by the plugin authors themselves, not part of the app's TS build). They deliberately omit
    // TS type annotations and intentionally leave implementations empty (jsdom stubs' observe/disconnect etc.). Applying TS rules
    // would only make `pnpm lint` fail year-round and lose its signal value (verify-text-window.mjs etc. already did).
    // Only relax the JS extensions: *.ts verification sources under tests/manual/ are still checked with TS rules.
    files: ['scripts/**/*.{js,mjs,cjs}', 'tests/manual/**/*.{js,mjs,cjs}', 'examples/**/*.{js,mjs,cjs}'],
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      // Simulation scripts render React components inline in the script, so prop-types are unnecessary
      'react/prop-types': 'off'
    }
  },
  {
    // Single UI boundary: renderer app code imports the project design system, never ant-design
    // directly. Only three places may keep importing the real packages:
    // - `src/renderer/src/ui/**`      the design-system implementation (adaptors + token engine);
    // - `src/renderer/src/plugin-host/**` the host bridge that hands plugins the real antd instance;
    // - workshop template files        generated plugin code (also excluded from linting entirely).
    // `@ant-design/icons` stays allowed: the glyphs are unstyled SVG that inherit currentColor.
    //
    // Why lint instead of a review rule: this boundary is what keeps a future redesign possible
    // (one place to change) and prevents "just import antd here" from creeping back in.
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/renderer/src/ui/**',
      'src/renderer/src/plugin-host/**',
      'src/main/workshop/template-files/**'
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'antd',
              message:
                'Import UI components from @renderer/ui instead of antd. Only src/renderer/src/ui/** (design-system implementation) and src/renderer/src/plugin-host/** (plugin bridge) may import antd.'
            }
          ],
          patterns: [
            {
              group: ['antd/*'],
              message:
                'Import UI components from @renderer/ui instead of antd subpaths. Only the design-system layer may import antd internals.'
            }
          ]
        }
      ]
    }
  },
  eslintConfigPrettier
)
