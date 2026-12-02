import { zhCNCommon } from './common'
import { zhCNSettings } from './settings'
import { zhCNModelSettings } from './modelSettings'
import { zhCNSystemInfo } from './systemInfo'
import { zhCNShell } from './shell'
import { zhCNMarkdown } from './markdown'
import { harnessZhCN } from './harness'
import { notesZhCN } from './notes'
import { zhCNData } from './data'
import { zhCNPlugins } from './plugins'

/**
 * Simplified Chinese is the **source language**: entry structure and copy are defined here.
 * Other locale files must be declared as `typeof zhCN`; a missing or extra key is a compile error.
 *
 * harness / notes are no longer plugins; their entries are now bundled statically with system
 * features (no longer registered by plugin install).
 *
 * Login / account / plugin-hub / sync strings are edition-specific and live in `lattice.ts`, which
 * is only registered by the connected renderer seam (`cloud/connected.tsx` → `cloudI18n`).
 */
export const zhCN = {
  common: zhCNCommon,
  settings: zhCNSettings,
  modelSettings: zhCNModelSettings,
  systemInfo: zhCNSystemInfo,
  shell: zhCNShell,
  markdown: zhCNMarkdown,
  data: zhCNData,
  plugins: zhCNPlugins,
  ...harnessZhCN,
  ...notesZhCN
}
