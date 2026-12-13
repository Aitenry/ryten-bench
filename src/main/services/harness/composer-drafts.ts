/**
 * Composer drafts, persisted by the **main process** (one small JSON file under userData).
 *
 * Why not localStorage (2026-12-13 GUI test): Chromium/LocalStorage commits through LevelDB in
 * batches. A forced kill (taskkill /F, crash, power loss) can lose writes that the renderer already
 * read back as present, so a draft typed just before a crash disappeared on restart. A main-process
 * `writeFileSync` + `rename` is durable as soon as the call returns.
 *
 * Keys are validated here because the renderer supplies them: `blank` (a new session with no topic)
 * or `topic:<id>` for an existing conversation.
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import logger from 'electron-log'

export const COMPOSER_DRAFTS_FILE = 'composer-drafts.json'
export const MAX_DRAFT_TEXT_CHARS = 200_000
export const MAX_DRAFT_ENTRIES = 100

interface DraftEntry {
  text: string
  updatedAt: number
}

interface DraftFile {
  version: 1
  drafts: Record<string, DraftEntry>
}

let cache: Record<string, DraftEntry> | null = null

export function composerDraftsPath(): string {
  return join(app.getPath('userData'), COMPOSER_DRAFTS_FILE)
}

function filePath(): string {
  return composerDraftsPath()
}

/** Validate a renderer-supplied key: only `blank` / `topic:<positive int>` are accepted. */
export function isValidDraftKey(key: unknown): key is string {
  if (typeof key !== 'string') return false
  if (key === 'blank') return true
  const match = /^topic:(\d+)$/.exec(key)
  return Boolean(match) && Number(match![1]) > 0
}

function load(): Record<string, DraftEntry> {
  if (cache) return cache
  cache = {}
  try {
    const raw = readFileSync(filePath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<DraftFile> | null
    if (parsed?.version === 1 && parsed.drafts && typeof parsed.drafts === 'object') {
      for (const [key, value] of Object.entries(parsed.drafts)) {
        if (!isValidDraftKey(key)) continue
        if (!value || typeof value.text !== 'string' || !value.text.trim()) continue
        if (value.text.length > MAX_DRAFT_TEXT_CHARS) continue
        cache[key] = { text: value.text, updatedAt: Number(value.updatedAt) || Date.now() }
      }
    }
  } catch (err) {
    if (existsSync(filePath())) {
      logger.warn('[ComposerDrafts] Failed to read drafts, starting empty:', err)
      try {
        renameSync(filePath(), `${filePath()}.corrupt-${Date.now()}`)
      } catch {
        // ignore
      }
    }
    cache = {}
  }
  return cache
}

function persist(): void {
  const drafts = load()
  const entries = Object.entries(drafts)
  if (entries.length > MAX_DRAFT_ENTRIES) {
    entries
      .sort((a, b) => a[1].updatedAt - b[1].updatedAt)
      .slice(0, entries.length - MAX_DRAFT_ENTRIES)
      .forEach(([key]) => {
        delete drafts[key]
      })
  }
  try {
    const file = filePath()
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.tmp`
    writeFileSync(temporary, JSON.stringify({ version: 1, drafts } satisfies DraftFile), 'utf8')
    renameSync(temporary, file)
  } catch (err) {
    logger.warn('[ComposerDrafts] Failed to persist drafts:', err)
  }
}

/** Draft text for a validated key ('' when none). */
export function getComposerDraft(key: string): string {
  if (!isValidDraftKey(key)) return ''
  return load()[key]?.text ?? ''
}

/** Store (or, for blank text, remove) one draft. Synchronous atomic write. */
export function setComposerDraft(key: string, text: unknown): void {
  if (!isValidDraftKey(key) || typeof text !== 'string') return
  const drafts = load()
  if (!text.trim()) {
    if (!(key in drafts)) return
    delete drafts[key]
    persist()
    return
  }
  drafts[key] = {
    text: text.length > MAX_DRAFT_TEXT_CHARS ? text.slice(0, MAX_DRAFT_TEXT_CHARS) : text,
    updatedAt: Date.now()
  }
  persist()
}

/** Remove one draft (called right after a successful send). */
export function clearComposerDraft(key: string): void {
  if (!isValidDraftKey(key)) return
  const drafts = load()
  if (!(key in drafts)) return
  delete drafts[key]
  persist()
}

/** Test hook: reset the in-memory cache. */
export function resetComposerDraftCacheForTests(): void {
  cache = null
}
